import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AppState } from "react-native";
import { io, type Socket } from "socket.io-client";
import { generateUuidV7, selectBestTransport } from "@nodus/protocol";
import {
  SOCKET_EVENTS,
  type ConversationSummary,
  type MessageReactionSummary,
  type MessageRecord,
} from "@nodus/shared-types";
import { mobileApiRequest } from "@/lib/api-client";
import { MOBILE_CONFIG } from "@/lib/config";
import {
  clearConversationUnread,
  clearDisposableCache,
  deleteLocalMessage,
  enqueueOutboxMessage,
  getFailedOutboxCount,
  getMobileStorageStats,
  getPendingOutboxCount,
  loadConversations,
  loadMessages,
  removeOutboxItem,
  retryAllFailedOutbox,
  retryOutboxItem,
  updateConversationPeerPresence,
  updateMessageStatus,
  upsertConversations,
  upsertMessage,
  type MobileStorageStats,
} from "@/lib/db/sqlite";
import { showIncomingMessageNotification } from "@/lib/notifications";
import { flushMobileOutbox, pullDeltaMessages } from "@/lib/sync-engine";
import { useAuth } from "./AuthContext";
import { useNearby } from "./NearbyContext";

export type ConversationEvent =
  | { type: "message_upsert"; message: MessageRecord }
  | { type: "message_deleted"; messageId: string; scope: "me" | "everyone" }
  | { type: "message_reaction"; messageId: string; reactions: MessageReactionSummary[] }
  | {
      type: "receipt_update";
      messageIds: string[];
      state: "delivered" | "read";
    };

type ConversationListener = (event: ConversationEvent) => void;

interface ChatContextValue {
  conversations: ConversationSummary[];
  typingByConversation: Record<string, boolean>;
  socket: Socket | null;
  socketConnected: boolean;
  pendingOutboxCount: number;
  failedOutboxCount: number;
  syncing: boolean;
  refreshInbox: () => Promise<void>;
  getConversationMessages: (conversationId: string) => Promise<MessageRecord[]>;
  sendMessage: (
    conversationId: string,
    body: string,
    replyToId?: string | null
  ) => Promise<MessageRecord>;
  retryMessage: (clientMsgId: string) => Promise<void>;
  retryAllFailed: () => Promise<void>;
  removeLocalMessage: (clientMsgId: string) => Promise<void>;
  markConversationRead: (conversationId: string, lastReadMessageId?: string) => void;
  joinConversation: (conversationId: string) => void;
  leaveConversation: (conversationId: string) => void;
  syncNow: () => Promise<void>;
  getStorageStats: () => Promise<MobileStorageStats | null>;
  clearCacheOnly: () => Promise<void>;
  subscribeToConversation: (conversationId: string, listener: ConversationListener) => () => void;
}

const ChatContext = createContext<ChatContextValue | null>(null);

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const { user, session, deviceId } = useAuth();
  const { discoveredPeers, sendDirectMessage } = useNearby();
  const socketRef = useRef<Socket | null>(null);
  const listenersRef = useRef<Map<string, Set<ConversationListener>>>(new Map());
  const conversationsRef = useRef<ConversationSummary[]>([]);
  const activeConversationIdRef = useRef<string | null>(null);
  const notifiedMsgIdsRef = useRef<Set<string>>(new Set());
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const userId = user?.id ?? null;
  const token = session?.access_token ?? null;
  const hasToken = Boolean(token);
  const tokenRef = useRef<string | null>(token);
  tokenRef.current = token;

  const [socket, setSocket] = useState<Socket | null>(null);
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [typingByConversation, setTypingByConversation] = useState<Record<string, boolean>>({});
  const [socketConnected, setSocketConnected] = useState(false);
  const [pendingOutboxCount, setPendingOutboxCount] = useState(0);
  const [failedOutboxCount, setFailedOutboxCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  conversationsRef.current = conversations;

  const emitConversationEvent = useCallback((conversationId: string, event: ConversationEvent) => {
    const set = listenersRef.current.get(conversationId);
    if (!set) return;
    for (const cb of set) {
      try {
        cb(event);
      } catch {
        // Isolate subscriber errors
      }
    }
  }, []);

  const subscribeToConversation = useCallback(
    (conversationId: string, listener: ConversationListener) => {
      let set = listenersRef.current.get(conversationId);
      if (!set) {
        set = new Set();
        listenersRef.current.set(conversationId, set);
      }
      set.add(listener);
      return () => {
        set?.delete(listener);
        if (set && set.size === 0) listenersRef.current.delete(conversationId);
      };
    },
    []
  );

  const refreshPendingCount = useCallback(async () => {
    if (!userId) {
      setPendingOutboxCount(0);
      setFailedOutboxCount(0);
      return;
    }
    const [pending, failed] = await Promise.all([
      getPendingOutboxCount(userId),
      getFailedOutboxCount(userId),
    ]);
    setPendingOutboxCount(pending);
    setFailedOutboxCount(failed);
  }, [userId]);

  const refreshInbox = useCallback(async () => {
    if (!userId) return;
    const cached = await loadConversations(userId);
    const activeOpenId = activeConversationIdRef.current;
    if (cached.length > 0) {
      setConversations(
        activeOpenId
          ? cached.map((c) =>
              c.id === activeOpenId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
            )
          : cached
      );
    }
    const activeToken = tokenRef.current;
    if (!activeToken) return;
    try {
      const data = await mobileApiRequest<{ conversations: ConversationSummary[] }>(
        "/api/v1/conversations?filter=all",
        { token: activeToken, deviceId }
      );
      const currentOpenId = activeConversationIdRef.current;
      const normalized = currentOpenId
        ? data.conversations.map((c) =>
            c.id === currentOpenId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
          )
        : data.conversations;
      setConversations(normalized);
      await upsertConversations(userId, normalized);
    } catch {
      // Offline — continue showing cached SQLite conversations
    }
  }, [userId, deviceId]);

  const syncNow = useCallback(async () => {
    const activeToken = tokenRef.current;
    if (!userId || !activeToken || !deviceId) return;
    setSyncing(true);
    try {
      const flushRes = await flushMobileOutbox(userId, activeToken, deviceId);
      for (const msg of flushRes.updatedMessages) {
        emitConversationEvent(msg.conversationId, { type: "message_upsert", message: msg });
      }
      const delta = await pullDeltaMessages(userId, activeToken, deviceId);
      for (const msg of delta) {
        emitConversationEvent(msg.conversationId, { type: "message_upsert", message: msg });
      }
      await refreshInbox();
      await refreshPendingCount();
    } catch {
      // Offline — outbox safely preserved in SQLite
    } finally {
      setSyncing(false);
    }
  }, [userId, deviceId, refreshInbox, refreshPendingCount, emitConversationEvent]);

  // Key socket lifecycle on userId + hasToken + deviceId (NOT raw JWT string)
  // so token refreshes never tear down active calls or drop in-flight message ACKs.
  useEffect(() => {
    if (!userId || !hasToken || !deviceId) {
      socketRef.current?.disconnect();
      socketRef.current = null;
      setSocket(null);
      setSocketConnected(false);
      return;
    }

    void refreshInbox();
    void refreshPendingCount();
    void syncNow();

    const instance = io(MOBILE_CONFIG.apiUrl, {
      path: "/socket.io",
      transports: ["polling", "websocket"],
      reconnection: true,
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 15_000,
      auth: (cb) => {
        cb({ token: tokenRef.current, deviceId });
      },
    });
    socketRef.current = instance;
    setSocket(instance);

    instance.on("connect", () => {
      setSocketConnected(true);
      void syncNow();
    });
    instance.on("disconnect", () => setSocketConnected(false));

    instance.on(SOCKET_EVENTS.MESSAGE_NEW, async (payload: { message: MessageRecord }) => {
      const msg = payload?.message;
      if (!msg) return;
      await upsertMessage(userId, msg);
      if (msg.senderId === userId) {
        await removeOutboxItem(userId, msg.clientMsgId);
        await refreshPendingCount();
      } else {
        instance.emit(SOCKET_EVENTS.MESSAGE_DELIVERED, {
          messageId: msg.id,
          transport: "cloud",
        });

        const viewingThisChat =
          activeConversationIdRef.current === msg.conversationId &&
          AppState.currentState === "active";

        if (viewingThisChat) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === msg.conversationId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
            )
          );
          void clearConversationUnread(userId, msg.conversationId);
        } else if (!notifiedMsgIdsRef.current.has(msg.id)) {
          notifiedMsgIdsRef.current.add(msg.id);
          if (notifiedMsgIdsRef.current.size > 200) {
            const first = notifiedMsgIdsRef.current.values().next().value;
            if (first) notifiedMsgIdsRef.current.delete(first);
          }
          const conv = conversationsRef.current.find((c) => c.id === msg.conversationId);
          const mutedUntilMs = conv?.mutedUntil ? new Date(conv.mutedUntil).getTime() : 0;
          if (!mutedUntilMs || mutedUntilMs <= Date.now()) {
            const senderName =
              conv?.peer?.displayName ?? conv?.title ?? "New message";
            const preview = msg.deletedForAllAt
              ? "Message deleted"
              : msg.body?.trim() || "New message";
            void showIncomingMessageNotification({
              conversationId: msg.conversationId,
              senderName,
              body: preview,
            });
          }
        }
      }
      emitConversationEvent(msg.conversationId, { type: "message_upsert", message: msg });
      void refreshInbox();
    });

    instance.on(SOCKET_EVENTS.MESSAGE_UPDATED, async (payload: { message: MessageRecord }) => {
      const msg = payload?.message;
      if (!msg) return;
      await upsertMessage(userId, msg);
      emitConversationEvent(msg.conversationId, { type: "message_upsert", message: msg });
    });

    instance.on(
      SOCKET_EVENTS.MESSAGE_DELETED,
      async (payload: { conversationId: string; messageId: string; scope: "me" | "everyone" }) => {
        if (payload.scope === "me") {
          await deleteLocalMessage(userId, payload.messageId);
        }
        emitConversationEvent(payload.conversationId, {
          type: "message_deleted",
          messageId: payload.messageId,
          scope: payload.scope,
        });
      }
    );

    instance.on(
      SOCKET_EVENTS.MESSAGE_REACTION,
      (payload: {
        conversationId: string;
        messageId: string;
        reactions: MessageReactionSummary[];
      }) => {
        emitConversationEvent(payload.conversationId, {
          type: "message_reaction",
          messageId: payload.messageId,
          reactions: payload.reactions,
        });
      }
    );

    instance.on(
      SOCKET_EVENTS.RECEIPT_UPDATE,
      async (payload: {
        conversationId: string;
        messageIds: string[];
        userId?: string;
        state: "delivered" | "read";
      }) => {
        if (payload.state === "read" && payload.userId === userId) {
          setConversations((prev) =>
            prev.map((c) =>
              c.id === payload.conversationId
                ? { ...c, unreadCount: 0, isMarkedUnread: false }
                : c
            )
          );
          void clearConversationUnread(userId, payload.conversationId);
        }
        for (const mId of payload.messageIds) {
          const updated = await updateMessageStatus(userId, mId, payload.state);
          if (updated) {
            emitConversationEvent(payload.conversationId, {
              type: "message_upsert",
              message: updated,
            });
          }
        }
        emitConversationEvent(payload.conversationId, {
          type: "receipt_update",
          messageIds: payload.messageIds,
          state: payload.state,
        });
      }
    );

    instance.on(
      SOCKET_EVENTS.PRESENCE_UPDATE,
      (payload: { userId: string; status: "online" | "offline"; lastSeenAt?: string }) => {
        if (!payload?.userId) return;
        const isOnline = payload.status === "online";
        const lastSeenAt = payload.lastSeenAt ?? new Date().toISOString();
        setConversations((prev) =>
          prev.map((c) =>
            c.peer?.id === payload.userId
              ? { ...c, peer: { ...c.peer, isOnline, lastSeenAt } }
              : c
          )
        );
        void updateConversationPeerPresence(userId, payload.userId, isOnline, lastSeenAt);
      }
    );

    instance.on(
      SOCKET_EVENTS.TYPING_UPDATE,
      (payload: { conversationId: string; userId: string; isTyping: boolean }) => {
        if (!payload?.conversationId || payload.userId === userId) return;
        const existingTimer = typingTimersRef.current.get(payload.conversationId);
        if (existingTimer) {
          clearTimeout(existingTimer);
          typingTimersRef.current.delete(payload.conversationId);
        }
        setTypingByConversation((prev) => ({
          ...prev,
          [payload.conversationId]: Boolean(payload.isTyping),
        }));
        if (payload.isTyping) {
          const timer = setTimeout(() => {
            typingTimersRef.current.delete(payload.conversationId);
            setTypingByConversation((prev) => ({
              ...prev,
              [payload.conversationId]: false,
            }));
          }, 6000);
          typingTimersRef.current.set(payload.conversationId, timer);
        }
      }
    );

    instance.on(SOCKET_EVENTS.CONVERSATION_UPDATED, () => {
      void refreshInbox();
    });

    const heartbeat = setInterval(() => {
      if (instance.connected) {
        instance.emit(SOCKET_EVENTS.PRESENCE_HEARTBEAT, {});
      }
    }, 25_000);

    const appSub = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncNow();
    });

    return () => {
      clearInterval(heartbeat);
      for (const timer of typingTimersRef.current.values()) clearTimeout(timer);
      typingTimersRef.current.clear();
      appSub.remove();
      instance.disconnect();
      socketRef.current = null;
      setSocket(null);
    };
  }, [userId, hasToken, deviceId, refreshInbox, refreshPendingCount, syncNow, emitConversationEvent]);

  // Automatic foreground retry every 10s while unsent messages are queued
  useEffect(() => {
    if (!userId || !hasToken || !deviceId || pendingOutboxCount === 0) return;
    const timer = setInterval(() => {
      void syncNow();
    }, 10_000);
    return () => clearInterval(timer);
  }, [userId, hasToken, deviceId, pendingOutboxCount, syncNow]);

  const getConversationMessages = useCallback(
    async (conversationId: string): Promise<MessageRecord[]> => {
      if (!userId) return [];
      const local = await loadMessages(userId, conversationId, 150);
      const activeToken = tokenRef.current;
      if (!activeToken) return local;
      try {
        const data = await mobileApiRequest<{ messages: MessageRecord[] }>(
          `/api/v1/conversations/${conversationId}/messages?limit=60`,
          { token: activeToken, deviceId }
        );
        for (const msg of data.messages) {
          await upsertMessage(userId, msg);
        }
        return loadMessages(userId, conversationId, 150);
      } catch {
        return local;
      }
    },
    [userId, deviceId]
  );

  const sendMessage = useCallback(
    async (
      conversationId: string,
      body: string,
      replyToId?: string | null
    ): Promise<MessageRecord> => {
      if (!userId) throw new Error("Sign in required.");
      const clientMsgId = generateUuidV7();
      const nowIso = new Date().toISOString();

      const connectedNearby = discoveredPeers.find((p) => p.connectionState === "connected");
      const chosenRoute = selectBestTransport({
        payloadBytes: body.length * 2,
        allowMeshRelay: false,
        transports: [
          {
            kind: "nearby_native",
            available: Boolean(connectedNearby),
            connected: Boolean(connectedNearby),
            estimatedRttMs: 25,
          },
          {
            kind: "cloud",
            available: Boolean(tokenRef.current),
            connected: socketConnected,
          },
        ],
      });

      const originTransport = chosenRoute === "nearby_native" ? "nearby_native" : "cloud";

      const localMsg: MessageRecord = {
        id: clientMsgId,
        clientMsgId,
        conversationId,
        senderId: userId,
        senderDeviceId: deviceId,
        messageType: "text",
        body,
        isEncrypted: false,
        originTransport,
        replyToId: replyToId ?? null,
        replyPreview: null,
        forwardedFromId: null,
        isPinned: false,
        isBookmarked: false,
        editedAt: null,
        deletedForAllAt: null,
        clientCreatedAt: nowIso,
        createdAt: nowIso,
        reactions: [],
        deliveryStatus: chosenRoute === "offline_queue" ? "waiting_connection" : "saving_local",
      };

      // 1. Always persist durably to SQLite + outbox FIRST (same clientMsgId across all routes!)
      await upsertMessage(userId, localMsg);
      await enqueueOutboxMessage({
        ownerUserId: userId,
        clientMsgId,
        conversationId,
        body,
        replyToId: replyToId ?? null,
        originTransport,
        clientCreatedAt: nowIso,
      });
      await refreshPendingCount();
      emitConversationEvent(conversationId, { type: "message_upsert", message: localMsg });

      // 2. Deliver immediately over direct native nearby link if connected
      if (chosenRoute === "nearby_native" && connectedNearby) {
        const sent = await sendDirectMessage(connectedNearby.endpointId, localMsg);
        if (sent) {
          const updated = await updateMessageStatus(userId, clientMsgId, "sending_direct");
          if (updated) {
            emitConversationEvent(conversationId, { type: "message_upsert", message: updated });
          }
        }
      }

      const activeToken = tokenRef.current;
      if (!activeToken || !deviceId) {
        const queued = await updateMessageStatus(userId, clientMsgId, "waiting_connection");
        if (queued) {
          emitConversationEvent(conversationId, { type: "message_upsert", message: queued });
          return queued;
        }
        return localMsg;
      }

      // 3. Fast path: emit over Socket.IO with 10s ACK timeout -> REST outbox fallback
      const liveSocket = socketRef.current;
      if (liveSocket?.connected) {
        const syncingMsg = await updateMessageStatus(userId, clientMsgId, "syncing", null);
        if (syncingMsg) {
          emitConversationEvent(conversationId, { type: "message_upsert", message: syncingMsg });
        }

        let settled = false;
        const ackTimer = setTimeout(() => {
          if (settled) return;
          settled = true;
          void syncNow();
        }, 10_000);

        liveSocket.emit(
          SOCKET_EVENTS.MESSAGE_SEND,
          {
            conversationId,
            clientMsgId,
            messageType: "text",
            body,
            originTransport: "cloud",
            replyToId: replyToId ?? null,
            clientCreatedAt: nowIso,
          },
          async (ack: {
            ok: boolean;
            message?: MessageRecord;
            error?: { code?: string; message?: string };
          }) => {
            if (settled) return;
            settled = true;
            clearTimeout(ackTimer);
            if (ack?.ok && ack.message) {
              await upsertMessage(userId, ack.message);
              await removeOutboxItem(userId, clientMsgId);
              await refreshPendingCount();
              emitConversationEvent(conversationId, {
                type: "message_upsert",
                message: ack.message,
              });
              void refreshInbox();
            } else if (
              ack?.error?.code === "FORBIDDEN" ||
              ack?.error?.code === "VALIDATION_ERROR"
            ) {
              const reason = ack.error.message ?? "Message rejected by server.";
              await markFailedImmediate(userId, clientMsgId, reason);
              const failed = await updateMessageStatus(userId, clientMsgId, "failed", reason);
              if (failed) {
                emitConversationEvent(conversationId, { type: "message_upsert", message: failed });
              }
              await refreshPendingCount();
            } else {
              // Transient issue — keep in SQLite outbox & retry over REST /messages/sync
              const wait = await updateMessageStatus(userId, clientMsgId, "waiting_connection");
              if (wait) {
                emitConversationEvent(conversationId, { type: "message_upsert", message: wait });
              }
              void syncNow();
            }
          }
        );

        return syncingMsg ?? localMsg;
      }

      // 4. Fallback: flush via idempotent REST batch `/api/v1/messages/sync`
      void syncNow();
      return localMsg;
    },
    [
      userId,
      deviceId,
      discoveredPeers,
      socketConnected,
      sendDirectMessage,
      refreshPendingCount,
      emitConversationEvent,
      refreshInbox,
      syncNow,
    ]
  );

  const retryMessage = useCallback(
    async (clientMsgId: string) => {
      if (!userId) return;
      await retryOutboxItem(userId, clientMsgId);
      await refreshPendingCount();
      await syncNow();
    },
    [userId, refreshPendingCount, syncNow]
  );

  const retryAllFailed = useCallback(async () => {
    if (!userId) return;
    await retryAllFailedOutbox(userId);
    await refreshPendingCount();
    await syncNow();
  }, [userId, refreshPendingCount, syncNow]);

  const removeLocalMessage = useCallback(
    async (clientMsgId: string) => {
      if (!userId) return;
      await deleteLocalMessage(userId, clientMsgId);
      await refreshPendingCount();
    },
    [userId, refreshPendingCount]
  );

  const markConversationRead = useCallback(
    (conversationId: string, lastReadMessageId?: string) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.id === conversationId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
        )
      );
      if (userId) {
        void clearConversationUnread(userId, conversationId);
      }
      if (socketRef.current?.connected) {
        socketRef.current.emit(SOCKET_EVENTS.MESSAGE_READ, {
          conversationId,
          lastReadMessageId,
        });
      } else if (tokenRef.current) {
        void mobileApiRequest(`/api/v1/conversations/${conversationId}/read`, {
          method: "POST",
          token: tokenRef.current,
          deviceId,
          body: { lastReadMessageId },
        }).catch(() => {});
      }
    },
    [deviceId, userId]
  );

  const joinConversation = useCallback((conversationId: string) => {
    activeConversationIdRef.current = conversationId;
    socketRef.current?.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId });
  }, []);

  const leaveConversation = useCallback((conversationId: string) => {
    if (activeConversationIdRef.current === conversationId) {
      activeConversationIdRef.current = null;
    }
    socketRef.current?.emit(SOCKET_EVENTS.CONVERSATION_LEAVE, { conversationId });
  }, []);

  const getStorageStats = useCallback(async () => {
    if (!userId) return null;
    return getMobileStorageStats(userId);
  }, [userId]);

  const clearCacheOnly = useCallback(async () => {
    if (!userId) return;
    await clearDisposableCache(userId);
    await refreshPendingCount();
    await refreshInbox();
  }, [userId, refreshPendingCount, refreshInbox]);

  const value = useMemo<ChatContextValue>(
    () => ({
      conversations,
      typingByConversation,
      socket,
      socketConnected,
      pendingOutboxCount,
      failedOutboxCount,
      syncing,
      refreshInbox,
      getConversationMessages,
      sendMessage,
      retryMessage,
      retryAllFailed,
      removeLocalMessage,
      markConversationRead,
      joinConversation,
      leaveConversation,
      syncNow,
      getStorageStats,
      clearCacheOnly,
      subscribeToConversation,
    }),
    [
      conversations,
      typingByConversation,
      socket,
      socketConnected,
      pendingOutboxCount,
      failedOutboxCount,
      syncing,
      refreshInbox,
      getConversationMessages,
      sendMessage,
      retryMessage,
      retryAllFailed,
      removeLocalMessage,
      markConversationRead,
      joinConversation,
      leaveConversation,
      syncNow,
      getStorageStats,
      clearCacheOnly,
      subscribeToConversation,
    ]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

async function markFailedImmediate(ownerUserId: string, clientMsgId: string, reason: string) {
  const { markOutboxRetry } = await import("@/lib/db/sqlite");
  await markOutboxRetry(ownerUserId, clientMsgId, 1, Date.now(), reason, true);
}

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChat must be used inside ChatProvider.");
  return ctx;
}
