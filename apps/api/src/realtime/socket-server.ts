import type { Server as HttpServer } from "node:http";
import { Server, type Socket } from "socket.io";
import { createAdapter } from "@socket.io/redis-adapter";
import type { Redis } from "ioredis";
import { CacheKeys, invalidateConversationForUsers, RedisCache } from "../lib/cache.js";
import type { PushNotifier } from "../lib/push-notifications.js";
import { z } from "zod";
import {
  CALL_SOCKET_EVENTS,
  CallSignalSchema,
  EditMessageSchema,
  NEARBY_SOCKET_EVENTS,
  SendMessageSchema,
  SOCKET_EVENTS,
  WebRtcSignalSchema,
} from "@nodus/shared-types";
import { getAllowedOrigins, type AppEnv } from "../config/env.js";
import type { Logger } from "../config/logger.js";
import type { AuthContext, TokenVerifier } from "../middleware/auth.js";
import type { CallsStore } from "../repositories/calls-store.js";
import type { MessagingStore } from "../repositories/messaging-store.js";
import type { NearbyStore } from "../repositories/nearby-store.js";
import type { NodusStore } from "../repositories/store.js";

const JoinLeaveSchema = z.object({
  conversationId: z.string().uuid(),
});

const SocketSendSchema = SendMessageSchema.extend({
  conversationId: z.string().uuid(),
});

const SocketEditSchema = EditMessageSchema.extend({
  messageId: z.string().uuid(),
});

const SocketDeleteSchema = z.object({
  messageId: z.string().uuid(),
  scope: z.enum(["me", "everyone"]).default("me"),
});

const SocketDeliveredSchema = z.object({
  messageId: z.string().uuid(),
  transport: z.enum(["cloud", "webrtc_p2p", "nearby_native", "mesh_relay"]).default("cloud"),
});

const SocketReadSchema = z.object({
  conversationId: z.string().uuid(),
  lastReadMessageId: z.string().uuid().optional(),
});

const TypingSchema = z.object({
  conversationId: z.string().uuid(),
});

export interface PresenceTracker {
  isOnline(userId: string): boolean;
  getOnlineUserIds(): string[];
  addDevice(userId: string, socketId: string): boolean;
  removeDevice(userId: string, socketId: string): boolean;
}

export function createInProcessPresenceTracker(): PresenceTracker {
  const userSockets = new Map<string, Set<string>>();
  return {
    isOnline: (userId) => (userSockets.get(userId)?.size ?? 0) > 0,
    getOnlineUserIds: () => [...userSockets.keys()],
    addDevice(userId, socketId) {
      let set = userSockets.get(userId);
      const wasOffline = !set || set.size === 0;
      if (!set) {
        set = new Set();
        userSockets.set(userId, set);
      }
      set.add(socketId);
      return wasOffline;
    },
    removeDevice(userId, socketId) {
      const set = userSockets.get(userId);
      if (!set) return false;
      set.delete(socketId);
      if (set.size === 0) {
        userSockets.delete(userId);
        return true;
      }
      return false;
    },
  };
}

export interface RealtimeHub {
  io: Server;
  presence: PresenceTracker;
  emitToUsers(userIds: string[], event: string, payload: unknown): void;
  close(): Promise<void>;
}

export function attachSocketServer(deps: {
  httpServer: HttpServer;
  env: AppEnv;
  logger: Logger;
  store: NodusStore;
  messagingStore: MessagingStore;
  nearbyStore?: NearbyStore;
  callsStore?: CallsStore;
  redis: Redis | null;
  tokenVerifier: TokenVerifier;
  pushNotifier?: PushNotifier;
}): RealtimeHub {
  const { httpServer, env, logger, store, messagingStore, nearbyStore, callsStore, redis, tokenVerifier, pushNotifier } = deps;
  const allowedOrigins = getAllowedOrigins(env.WEB_ORIGIN);
  const presence = createInProcessPresenceTracker();
  const msgRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const signalRateBuckets = new Map<string, { count: number; resetAt: number }>();
  const cache = new RedisCache(redis);

  const io = new Server(httpServer, {
    path: "/socket.io",
    cors: {
      origin: (origin, cb) => {
        if (!origin || allowedOrigins.includes(origin)) {
          cb(null, true);
          return;
        }
        cb(new Error("Origin not allowed"));
      },
      credentials: true,
    },
    maxHttpBufferSize: 256 * 1024,
    pingInterval: 25_000,
    pingTimeout: 20_000,
  });

  // Optional Redis adapter for horizontal multi-instance scaling
  let pubSubClients: [Redis, Redis] | null = null;
  if (redis && redis.status === "ready") {
    try {
      const pub = redis.duplicate();
      const sub = redis.duplicate();
      // Always attach error listeners so transient Upstash TLS drops never crash Node.js
      pub.on("error", (err) => logger.warn({ err }, "Socket.IO Redis pub client error"));
      sub.on("error", (err) => logger.warn({ err }, "Socket.IO Redis sub client error"));
      io.adapter(createAdapter(pub, sub));
      pubSubClients = [pub, sub];
      logger.info("Socket.IO Redis adapter attached");
    } catch (err) {
      logger.warn({ err }, "Could not attach Socket.IO Redis adapter; running single-node");
    }
  }

  function checkSocketSendRate(userId: string): boolean {
    const now = Date.now();
    const bucket = msgRateBuckets.get(userId);
    if (!bucket || bucket.resetAt <= now) {
      msgRateBuckets.set(userId, { count: 1, resetAt: now + 60_000 });
      return true;
    }
    bucket.count += 1;
    return bucket.count <= 60;
  }

  function emitToUsers(userIds: string[], event: string, payload: unknown) {
    const unique = [...new Set(userIds)];
    for (const uid of unique) {
      io.to(`user:${uid}`).emit(event, payload);
    }
  }

  // Authenticate every socket handshake via JWT + revocation check
  io.use(async (socket, next) => {
    try {
      const token =
        typeof socket.handshake.auth?.token === "string"
          ? socket.handshake.auth.token
          : null;
      if (!token) {
        next(new Error("UNAUTHORIZED"));
        return;
      }
      const verified = await tokenVerifier.verify(token);
      if (verified.sessionId && store.isConfigured()) {
        const revoked = await store.isAuthSessionRevoked(verified.sessionId);
        if (revoked) {
          next(new Error("SESSION_REVOKED"));
          return;
        }
      }
      const deviceId =
        typeof socket.handshake.auth?.deviceId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          socket.handshake.auth.deviceId
        )
          ? socket.handshake.auth.deviceId
          : undefined;

      socket.data.auth = { ...verified, deviceId } satisfies AuthContext;
      next();
    } catch {
      next(new Error("UNAUTHORIZED"));
    }
  });

  const broadcastPresence = async (userId: string, status: "online" | "offline") => {
    try {
      let visibility: "everyone" | "contacts" | "nobody" = "contacts";
      if (store.isConfigured()) {
        const settings = await store.getSettings(userId).catch(() => null);
        if (settings) visibility = settings.lastSeenVisibility;
      }
      if (visibility === "nobody") return;

      const peerIds = await messagingStore.listAcceptedPeerIds(userId).catch(() => []);
      if (peerIds.length > 0) {
        emitToUsers(peerIds, SOCKET_EVENTS.PRESENCE_UPDATE, {
          userId,
          status,
          lastSeenAt: new Date().toISOString(),
        });
      }
    } catch {
      // Non-fatal presence broadcast error
    }
  };

  io.on("connection", (socket: Socket) => {
    const auth = socket.data.auth as AuthContext;
    const userId = auth.userId;

    void socket.join(`user:${userId}`);
    const becameOnline = presence.addDevice(userId, socket.id);
    if (redis && redis.status === "ready") {
      void redis.sadd(`presence:user:${userId}`, socket.id);
      void redis.expire(`presence:user:${userId}`, 90);
    }
    if (becameOnline) {
      void broadcastPresence(userId, "online");
    }

    socket.on(
      SOCKET_EVENTS.CONVERSATION_JOIN,
      async (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const parsed = JoinLeaveSchema.safeParse(raw);
        if (!parsed.success) {
          ack?.({ ok: false, error: "Invalid conversationId." });
          return;
        }
        try {
          const isMember = await messagingStore.isConversationMember(
            parsed.data.conversationId,
            userId
          );
          if (!isMember) {
            ack?.({ ok: false, error: "FORBIDDEN" });
            return;
          }
          await socket.join(`conv:${parsed.data.conversationId}`);
          ack?.({ ok: true });
        } catch {
          ack?.({ ok: false, error: "INTERNAL_ERROR" });
        }
      }
    );

    socket.on(SOCKET_EVENTS.CONVERSATION_LEAVE, async (raw: unknown) => {
      const parsed = JoinLeaveSchema.safeParse(raw);
      if (parsed.success) {
        await socket.leave(`conv:${parsed.data.conversationId}`);
      }
    });

    socket.on(
      SOCKET_EVENTS.MESSAGE_SEND,
      async (
        raw: unknown,
        ack?: (res: {
          ok: boolean;
          message?: unknown;
          duplicate?: boolean;
          error?: { code: string; message: string };
        }) => void
      ) => {
        if (!checkSocketSendRate(userId)) {
          ack?.({
            ok: false,
            error: { code: "RATE_LIMITED", message: "Too many messages. Slow down briefly." },
          });
          return;
        }
        const parsed = SocketSendSchema.safeParse(raw);
        if (!parsed.success) {
          ack?.({
            ok: false,
            error: {
              code: "VALIDATION_ERROR",
              message: parsed.error.issues[0]?.message ?? "Invalid message payload.",
            },
          });
          return;
        }

        try {
          const { conversationId, ...msgInput } = parsed.data;
          const result = await messagingStore.sendMessage(
            conversationId,
            userId,
            auth.deviceId ?? null,
            msgInput
          );

          // Deliver to ALL devices of ALL members via private user:<id> rooms
          // so multi-device sync & inbox updates work even without joining conv room.
          if (!result.duplicate) {
            await invalidateConversationForUsers(cache, conversationId, result.memberUserIds, {
              includeMessages: true,
              includeSearch: true,
            });
            emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_NEW, {
              message: result.message,
            });
            emitToUsers(result.memberUserIds, SOCKET_EVENTS.CONVERSATION_UPDATED, {
              conversationId,
              lastMessage: result.message,
            });
            const pushRecipients = result.memberUserIds.filter((uid) => uid !== userId);
            if (pushNotifier && pushRecipients.length > 0) {
              void Promise.all([
                pushNotifier.getSenderDisplayName(userId),
                pushNotifier.getConversationPushMeta(conversationId),
              ]).then(([senderName, meta]) => {
                const title = meta.isGroup ? (meta.title || "Group message") : senderName;
                const rawBody = result.message.body?.trim() || "New message";
                const body = meta.isGroup ? `${senderName}: ${rawBody}` : rawBody;
                return pushNotifier.notifyUsers(pushRecipients, {
                  title,
                  body,
                  channelId: meta.isGroup ? "nodus_groups" : "nodus_messages",
                  conversationId,
                  isGroup: meta.isGroup,
                  tag: `msg:${result.message.id}`,
                  threadId: conversationId,
                  data: {
                    type: "message",
                    messageId: result.message.id,
                    clientMsgId: result.message.clientMsgId,
                    conversationId,
                    isGroup: meta.isGroup ? "1" : "0",
                    senderName,
                    title,
                  },
                });
              });
            }
          }

          ack?.({
            ok: true,
            message: result.message,
            duplicate: result.duplicate,
          });
        } catch (err) {
          const e = err as { code?: string; message?: string };
          ack?.({
            ok: false,
            error: {
              code: e.code ?? "INTERNAL_ERROR",
              message: e.message ?? "Could not send message.",
            },
          });
        }
      }
    );

    socket.on(SOCKET_EVENTS.MESSAGE_EDIT, async (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const parsed = SocketEditSchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: "Invalid edit payload." });
        return;
      }
      try {
        const res = await messagingStore.editMessage(parsed.data.messageId, userId, parsed.data.body);
        await invalidateConversationForUsers(
          cache,
          res.message.conversationId,
          res.memberUserIds,
          { includeMessages: true, includePinned: true, includeSearch: true }
        );
        emitToUsers(res.memberUserIds, SOCKET_EVENTS.MESSAGE_UPDATED, { message: res.message });
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : "Edit failed." });
      }
    });

    socket.on(SOCKET_EVENTS.MESSAGE_DELETE, async (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
      const parsed = SocketDeleteSchema.safeParse(raw);
      if (!parsed.success) {
        ack?.({ ok: false, error: "Invalid delete payload." });
        return;
      }
      try {
        const res = await messagingStore.deleteMessage(parsed.data.messageId, userId, parsed.data.scope);
        await Promise.all([
          invalidateConversationForUsers(cache, res.conversationId, res.memberUserIds, {
            includeMessages: true,
            includePinned: true,
            includeSearch: true,
          }),
          ...res.memberUserIds.map((uid) => cache.del(CacheKeys.bookmarks(uid))),
        ]);
        emitToUsers(res.memberUserIds, SOCKET_EVENTS.MESSAGE_DELETED, {
          conversationId: res.conversationId,
          messageId: res.messageId,
          scope: res.scope,
        });
        ack?.({ ok: true });
      } catch (err) {
        ack?.({ ok: false, error: err instanceof Error ? err.message : "Delete failed." });
      }
    });

    // CRITICAL: Only a RECIPIENT device calling message:delivered marks delivered!
    socket.on(SOCKET_EVENTS.MESSAGE_DELIVERED, async (raw: unknown) => {
      const parsed = SocketDeliveredSchema.safeParse(raw);
      if (!parsed.success) return;
      try {
        const receipt = await messagingStore.recordDelivered(
          parsed.data.messageId,
          userId,
          auth.deviceId ?? null,
          parsed.data.transport
        );
        if (receipt) {
          await invalidateConversationForUsers(
            cache,
            receipt.conversationId,
            receipt.notifyUserIds,
            { includeMessages: true }
          );
          emitToUsers(receipt.notifyUserIds, SOCKET_EVENTS.RECEIPT_UPDATE, {
            conversationId: receipt.conversationId,
            messageIds: [receipt.messageId],
            userId: receipt.userId,
            state: "delivered",
            transport: receipt.transport,
          });
        }
      } catch {
        // Ignore transient ack error
      }
    });

    socket.on(SOCKET_EVENTS.MESSAGE_READ, async (raw: unknown) => {
      const parsed = SocketReadSchema.safeParse(raw);
      if (!parsed.success) return;
      try {
        const res = await messagingStore.markConversationRead(
          parsed.data.conversationId,
          userId,
          auth.deviceId ?? null,
          parsed.data.lastReadMessageId
        );
        await invalidateConversationForUsers(
          cache,
          parsed.data.conversationId,
          [userId, ...res.notifyUserIds],
          { includeMessages: res.updatedMessageIds.length > 0 }
        );
        // Always sync cleared unread count across the reader's own devices even when
        // read receipts are disabled by privacy settings (never sends blue ticks to sender!).
        emitToUsers([userId], SOCKET_EVENTS.CONVERSATION_UPDATED, {
          conversationId: parsed.data.conversationId,
        });
        if (!res.suppressedByPrivacy && res.updatedMessageIds.length > 0) {
          emitToUsers(res.notifyUserIds, SOCKET_EVENTS.RECEIPT_UPDATE, {
            conversationId: parsed.data.conversationId,
            messageIds: res.updatedMessageIds,
            userId,
            state: "read",
            transport: "cloud",
          });
        }
      } catch {
        // Ignore invalid read ack
      }
    });

    const handleTyping = async (raw: unknown, isTyping: boolean) => {
      const parsed = TypingSchema.safeParse(raw);
      if (!parsed.success) return;
      try {
        if (store.isConfigured()) {
          const settings = await store.getSettings(userId).catch(() => null);
          if (settings && !settings.typingIndicatorsEnabled) return;
        }
        const memberIds = await messagingStore.listConversationMemberIds(
          parsed.data.conversationId
        );
        if (!memberIds.includes(userId)) return;
        const recipients = memberIds.filter((id) => id !== userId);
        emitToUsers(recipients, SOCKET_EVENTS.TYPING_UPDATE, {
          conversationId: parsed.data.conversationId,
          userId,
          isTyping,
        });
      } catch {
        // Ignore typing error
      }
    };

    socket.on(SOCKET_EVENTS.TYPING_START, (raw: unknown) => void handleTyping(raw, true));
    socket.on(SOCKET_EVENTS.TYPING_STOP, (raw: unknown) => void handleTyping(raw, false));

    socket.on(SOCKET_EVENTS.PRESENCE_HEARTBEAT, () => {
      if (redis && redis.status === "ready") {
        void redis.sadd(`presence:user:${userId}`, socket.id);
        void redis.expire(`presence:user:${userId}`, 90);
      }
    });

    // Phase 4: Authenticated WebRTC signaling relay (SDP/ICE only — NEVER chat!)
    socket.on(
      NEARBY_SOCKET_EVENTS.SIGNAL,
      async (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const now = Date.now();
        const sb = signalRateBuckets.get(userId);
        if (!sb || sb.resetAt <= now) {
          signalRateBuckets.set(userId, { count: 1, resetAt: now + 60_000 });
        } else {
          sb.count += 1;
          if (sb.count > 120) {
            ack?.({ ok: false, error: "RATE_LIMITED" });
            return;
          }
        }

        const parsed = WebRtcSignalSchema.safeParse(raw);
        if (!parsed.success) {
          ack?.({ ok: false, error: "VALIDATION_ERROR" });
          return;
        }

        const { targetUserId, targetDeviceId, sessionId, pairingId, signal } = parsed.data;
        try {
          // Block check prevents unwanted signaling
          const blocks = await messagingStore.isBlockedBetween(userId, targetUserId);
          if (blocks.aBlockedB || blocks.bBlockedA) {
            ack?.({ ok: false, error: "FORBIDDEN" });
            return;
          }

          // Require EITHER trusted paired device OR active unexpired pairing invitation
          if (nearbyStore) {
            const trusted = await nearbyStore.isTrustedPeerPair(userId, targetUserId);
            const activePairing = trusted
              ? true
              : await nearbyStore.hasActivePairingBetween(userId, targetUserId, pairingId);
            if (!activePairing) {
              ack?.({ ok: false, error: "UNAUTHORIZED_PEER" });
              return;
            }
          }

          emitToUsers([targetUserId], NEARBY_SOCKET_EVENTS.SIGNAL, {
            fromUserId: userId,
            fromDeviceId: auth.deviceId ?? null,
            targetDeviceId: targetDeviceId ?? null,
            sessionId,
            pairingId: pairingId ?? null,
            signal,
          });
          ack?.({ ok: true });
        } catch {
          ack?.({ ok: false, error: "INTERNAL_ERROR" });
        }
      }
    );

    // Phase 8: Authenticated Call Signaling (SDP/ICE/media_update/screen_share)
    socket.on(
      CALL_SOCKET_EVENTS.SIGNAL,
      async (raw: unknown, ack?: (res: { ok: boolean; error?: string }) => void) => {
        const now = Date.now();
        const sb = signalRateBuckets.get(`call:${userId}`);
        if (!sb || sb.resetAt <= now) {
          signalRateBuckets.set(`call:${userId}`, { count: 1, resetAt: now + 60_000 });
        } else {
          sb.count += 1;
          if (sb.count > 240) {
            ack?.({ ok: false, error: "RATE_LIMITED" });
            return;
          }
        }

        const parsed = CallSignalSchema.safeParse(raw);
        if (!parsed.success) {
          ack?.({ ok: false, error: "VALIDATION_ERROR" });
          return;
        }
        const { callId, targetUserId, signal } = parsed.data;
        try {
          if (callsStore) {
            const isSenderIn = await callsStore.isCallParticipant(callId, userId);
            const isTargetIn = await callsStore.isCallParticipant(callId, targetUserId);
            if (!isSenderIn || !isTargetIn) {
              ack?.({ ok: false, error: "FORBIDDEN" });
              return;
            }
          }
          emitToUsers([targetUserId], CALL_SOCKET_EVENTS.SIGNAL, {
            callId,
            fromUserId: userId,
            signal,
          });
          ack?.({ ok: true });
        } catch {
          ack?.({ ok: false, error: "INTERNAL_ERROR" });
        }
      }
    );

    socket.on("disconnect", () => {
      const becameOffline = presence.removeDevice(userId, socket.id);
      if (redis && redis.status === "ready") {
        void redis.srem(`presence:user:${userId}`, socket.id);
      }
      if (becameOffline) {
        void broadcastPresence(userId, "offline");
      }
    });
  });

  return {
    io,
    presence,
    emitToUsers,
    async close() {
      await io.close();
      if (pubSubClients) {
        pubSubClients[0].disconnect();
        pubSubClients[1].disconnect();
      }
    },
  };
}
