import { Router } from "express";
import { z } from "zod";
import {
  BookmarkMessageSchema,
  DeleteMessageQuerySchema,
  EditMessageSchema,
  ForwardMessageSchema,
  MessageSearchQuerySchema,
  SOCKET_EVENTS,
  SyncDeltaQuerySchema,
  SyncMessagesBatchSchema,
  ToggleReactionSchema,
} from "@nodus/shared-types";
import {
  CACHE_TTL,
  CacheKeys,
  invalidateConversationForUsers,
  RedisCache,
} from "../../lib/cache.js";
import type { PushNotifier } from "../../lib/push-notifications.js";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { MessagingStore } from "../../repositories/messaging-store.js";
import type { RealtimeHub } from "../../realtime/socket-server.js";

const IdParams = z.object({ id: z.string().uuid() });
const BatchDeliveredSchema = z.object({
  messageIds: z.array(z.string().uuid()).min(1).max(200),
  transport: z.enum(["cloud", "webrtc_p2p", "nearby_native", "mesh_relay"]).default("cloud"),
});

export function createMessagesRouter(
  messagingStore: MessagingStore,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>,
  getRealtime: () => RealtimeHub | null,
  cache: RedisCache = new RedisCache(null),
  pushNotifier?: PushNotifier
) {
  const router = Router();

  router.get(
    "/search",
    authenticate,
    validate({ query: MessageSearchQuerySchema }),
    async (req, res, next) => {
      try {
        const q = String(req.query.q);
        const conversationId = req.query.conversationId as string | undefined;
        const limit = Number(req.query.limit ?? 25);
        const messages = await cache.getOrSet(
          CacheKeys.messageSearch(req.auth!.userId, conversationId, q, limit),
          CACHE_TTL.messageSearch,
          () => messagingStore.searchMessages(req.auth!.userId, q, conversationId, limit)
        );
        sendSuccess(res, { messages });
      } catch (err) {
        next(err);
      }
    }
  );

  router.get("/bookmarks", authenticate, async (req, res, next) => {
    try {
      const messages = await cache.getOrSet(
        CacheKeys.bookmarks(req.auth!.userId),
        CACHE_TTL.bookmarks,
        () => messagingStore.listBookmarks(req.auth!.userId)
      );
      sendSuccess(res, { messages });
    } catch (err) {
      next(err);
    }
  });

  // Phase 1: Idempotent batch delivery acknowledgement endpoint for offline reconnect,
  // background sync, and push-received device confirmations.
  router.post(
    "/delivered",
    authenticate,
    validate({ body: BatchDeliveredSchema }),
    async (req, res, next) => {
      try {
        const hub = getRealtime();
        const uniqueIds = [...new Set<string>(req.body.messageIds)];
        const transport = req.body.transport as "cloud" | "webrtc_p2p" | "nearby_native" | "mesh_relay";
        const recordedIds: string[] = [];
        const byConversation = new Map<string, { messageIds: string[]; notifyUserIds: Set<string> }>();

        for (const msgId of uniqueIds) {
          const receipt = await messagingStore.recordDelivered(
            msgId,
            req.auth!.userId,
            req.auth!.deviceId ?? null,
            transport
          );
          if (!receipt) continue;
          recordedIds.push(receipt.messageId);
          let entry = byConversation.get(receipt.conversationId);
          if (!entry) {
            entry = { messageIds: [], notifyUserIds: new Set() };
            byConversation.set(receipt.conversationId, entry);
          }
          entry.messageIds.push(receipt.messageId);
          for (const uid of receipt.notifyUserIds) entry.notifyUserIds.add(uid);
        }

        for (const [conversationId, entry] of byConversation.entries()) {
          const notifyUserIds = [...entry.notifyUserIds];
          await invalidateConversationForUsers(cache, conversationId, notifyUserIds, {
            includeMessages: true,
          });
          hub?.emitToUsers(notifyUserIds, SOCKET_EVENTS.RECEIPT_UPDATE, {
            conversationId,
            messageIds: entry.messageIds,
            userId: req.auth!.userId,
            state: "delivered",
            transport,
          });
        }

        sendSuccess(res, { acknowledgedIds: recordedIds, count: recordedIds.length });
      } catch (err) {
        next(err);
      }
    }
  );

  // Phase 3: Offline outbox batch upload (idempotent per clientMsgId)
  router.post(
    "/sync",
    authenticate,
    validate({ body: SyncMessagesBatchSchema }),
    async (req, res, next) => {
      try {
        const { results, notifyQueue } = await messagingStore.syncBatchMessages(
          req.auth!.userId,
          req.auth!.deviceId ?? null,
          req.body.messages
        );
        const hub = getRealtime();
        if (notifyQueue.length > 0) {
          await Promise.all(
            notifyQueue.map((item) =>
              invalidateConversationForUsers(
                cache,
                item.message.conversationId,
                item.memberUserIds,
                { includeMessages: true, includeSearch: true }
              )
            )
          );
        }
        for (const item of notifyQueue) {
          hub?.emitToUsers(item.memberUserIds, SOCKET_EVENTS.MESSAGE_NEW, {
            message: item.message,
          });
          hub?.emitToUsers(item.memberUserIds, SOCKET_EVENTS.CONVERSATION_UPDATED, {
            conversationId: item.message.conversationId,
            lastMessage: item.message,
          });
          const pushRecipients = item.memberUserIds.filter((uid) => uid !== req.auth!.userId);
          if (pushNotifier && pushRecipients.length > 0) {
            const convId = item.message.conversationId;
            void Promise.all([
              pushNotifier.getSenderDisplayName(req.auth!.userId),
              pushNotifier.getConversationPushMeta(convId),
            ]).then(([senderName, meta]) => {
              const title = meta.isGroup ? (meta.title || "Group message") : senderName;
              const rawBody = item.message.body?.trim() || "New message";
              const body = meta.isGroup ? `${senderName}: ${rawBody}` : rawBody;
              return pushNotifier.notifyUsers(pushRecipients, {
                title,
                body,
                channelId: meta.isGroup ? "nodus_groups" : "nodus_messages",
                conversationId: convId,
                isGroup: meta.isGroup,
                tag: `msg:${item.message.id}`,
                threadId: convId,
                data: {
                  type: "message",
                  messageId: item.message.id,
                  clientMsgId: item.message.clientMsgId,
                  conversationId: convId,
                  isGroup: meta.isGroup ? "1" : "0",
                  senderName,
                  title,
                },
              });
            });
          }
        }
        sendSuccess(res, {
          results,
          serverTime: new Date().toISOString(),
        });
      } catch (err) {
        next(err);
      }
    }
  );

  // Phase 3: Incremental delta pull for offline recovery & multi-device sync
  router.get(
    "/sync",
    authenticate,
    validate({ query: SyncDeltaQuerySchema }),
    async (req, res, next) => {
      try {
        const delta = await messagingStore.pullSyncDelta(req.auth!.userId, {
          since: req.query.since as string | undefined,
          sinceSeq: Number(req.query.sinceSeq ?? 0),
          conversationId: req.query.conversationId as string | undefined,
          limit: Number(req.query.limit ?? 100),
        });
        sendSuccess(res, delta, 200, { hasMore: delta.hasMore });
      } catch (err) {
        next(err);
      }
    }
  );

  router.patch(
    "/:id",
    authenticate,
    validate({ params: IdParams, body: EditMessageSchema }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.editMessage(
          String(req.params.id),
          req.auth!.userId,
          req.body.body
        );
        await invalidateConversationForUsers(
          cache,
          result.message.conversationId,
          result.memberUserIds,
          { includeMessages: true, includePinned: true, includeSearch: true }
        );
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_UPDATED, {
          message: result.message,
        });
        sendSuccess(res, { message: result.message });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:id",
    authenticate,
    validate({ params: IdParams, query: DeleteMessageQuerySchema }),
    async (req, res, next) => {
      try {
        const scope = (req.query.scope as "me" | "everyone") ?? "me";
        const result = await messagingStore.deleteMessage(
          String(req.params.id),
          req.auth!.userId,
          scope
        );
        await Promise.all([
          invalidateConversationForUsers(cache, result.conversationId, result.memberUserIds, {
            includeMessages: true,
            includePinned: true,
            includeSearch: true,
          }),
          ...result.memberUserIds.map((uid) => cache.del(CacheKeys.bookmarks(uid))),
        ]);
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_DELETED, {
          conversationId: result.conversationId,
          messageId: result.messageId,
          scope: result.scope,
        });
        sendSuccess(res, { deleted: true, scope: result.scope });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/forward",
    authenticate,
    validate({ params: IdParams, body: ForwardMessageSchema }),
    async (req, res, next) => {
      try {
        const results = await messagingStore.forwardMessage(
          String(req.params.id),
          req.auth!.userId,
          req.auth!.deviceId ?? null,
          req.body.targetConversationIds
        );
        const hub = getRealtime();
        for (const r of results) {
          if (!r.duplicate) {
            await invalidateConversationForUsers(
              cache,
              r.message.conversationId,
              r.memberUserIds,
              { includeMessages: true, includeSearch: true }
            );
            hub?.emitToUsers(r.memberUserIds, SOCKET_EVENTS.MESSAGE_NEW, {
              message: r.message,
            });
          }
        }
        sendSuccess(res, { messages: results.map((r) => r.message) }, 201);
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/reactions",
    authenticate,
    validate({ params: IdParams, body: ToggleReactionSchema }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.toggleReaction(
          String(req.params.id),
          req.auth!.userId,
          req.body.emoji
        );
        await invalidateConversationForUsers(cache, result.conversationId, [], {
          includeMessages: true,
        });
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_REACTION, {
          conversationId: result.conversationId,
          messageId: result.messageId,
          reactions: result.reactions,
        });
        sendSuccess(res, { reactions: result.reactions });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/pin",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.setPinState(
          String(req.params.id),
          req.auth!.userId,
          true
        );
        await invalidateConversationForUsers(cache, result.conversationId, [], {
          includeMessages: true,
          includePinned: true,
        });
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_PINNED, {
          conversationId: result.conversationId,
          messageId: result.messageId,
          isPinned: true,
        });
        sendSuccess(res, { isPinned: true });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:id/pin",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const result = await messagingStore.setPinState(
          String(req.params.id),
          req.auth!.userId,
          false
        );
        await invalidateConversationForUsers(cache, result.conversationId, [], {
          includeMessages: true,
          includePinned: true,
        });
        getRealtime()?.emitToUsers(result.memberUserIds, SOCKET_EVENTS.MESSAGE_PINNED, {
          conversationId: result.conversationId,
          messageId: result.messageId,
          isPinned: false,
        });
        sendSuccess(res, { isPinned: false });
      } catch (err) {
        next(err);
      }
    }
  );

  router.post(
    "/:id/bookmark",
    authenticate,
    validate({ params: IdParams, body: BookmarkMessageSchema }),
    async (req, res, next) => {
      try {
        const bookmarked = await messagingStore.setBookmark(
          req.auth!.userId,
          String(req.params.id),
          true,
          req.body.note,
          req.body.tags
        );
        await cache.del(CacheKeys.bookmarks(req.auth!.userId));
        sendSuccess(res, { bookmarked });
      } catch (err) {
        next(err);
      }
    }
  );

  router.delete(
    "/:id/bookmark",
    authenticate,
    validate({ params: IdParams }),
    async (req, res, next) => {
      try {
        const bookmarked = await messagingStore.setBookmark(
          req.auth!.userId,
          String(req.params.id),
          false
        );
        await cache.del(CacheKeys.bookmarks(req.auth!.userId));
        sendSuccess(res, { bookmarked });
      } catch (err) {
        next(err);
      }
    }
  );

  return router;
}
