import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";
import { io, type Socket } from "socket.io-client";
import { generateUuidV7, selectBestTransport } from "@nodus/protocol";
import type { ConversationSummary, MessageRecord } from "@nodus/shared-types";
import { mobileApiRequest } from "@/lib/api-client";
import { MOBILE_CONFIG } from "@/lib/config";
import {
  enqueueOutboxMessage,
  getPendingOutboxCount,
  loadConversations,
  loadMessages,
  upsertConversations,
  upsertMessage,
} from "@/lib/db/sqlite";
import { flushMobileOutbox, pullDeltaMessages } from "@/lib/sync-engine";
import { useAuth } from "./AuthContext";
import { useNearby } from "./NearbyContext";

interface ChatContextValue {
  conversations: ConversationSummary[];
  socketConnected: boolean;
  pendingOutboxCount: number;
  syncing: boolean;
  refreshInbox: () => Promise<void>;
  getConversationMessages: (conversationId: string) => Promise<MessageRecord[]>;
  sendMessage: (conversationId: string, body: string, replyToId?: string | null) => Promise<MessageRecord>;
  syncNow: () => Promise<void>;
}

const ChatContext = createContext<ChatContextValue | null>(null);

export function ChatProvider({ children }: { children: React.ReactNode }) {
  const { user, session, deviceId } = useAuth();
  const { discoveredPeers, sendDirectMessage } = useNearby();
  const socketRef = useRef<Socket | null>(null);

  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [socketConnected, setSocketConnected] = useState(false);
  const [pendingOutboxCount, setPendingOutboxCount] = useState(0);
  const [syncing, setSyncing] = useState(false);

  const refreshPendingCount = useCallback(async () => {
    if (!user) return;
    setPendingOutboxCount(await getPendingOutboxCount(user.id));
  }, [user]);

  const refreshInbox = useCallback(async () => {
    if (!user) return;
    const cached = await loadConversations(user.id);
    if (cached.length > 0) setConversations(cached);
    if (!session) return;
    try {
      const data = await mobileApiRequest<{ conversations: ConversationSummary[] }>(
        "/api/v1/conversations?filter=all",
        { token: session.access_token, deviceId }
      );
      setConversations(data.conversations);
      await upsertConversations(user.id, data.conversations);
    } catch {
      // Offline — continue showing cached SQLite conversations
    }
  }, [user, session, deviceId]);

  const syncNow = useCallback(async () => {
    if (!user || !session || !deviceId) return;
    setSyncing(true);
    try {
      await flushMobileOutbox(user.id, session.access_token, deviceId);
      await pullDeltaMessages(user.id, session.access_token, deviceId);
      await refreshInbox();
      await refreshPendingCount();
    } catch {
      // Offline — outbox safely preserved
    } finally {
      setSyncing(false);
    }
  }, [user, session, deviceId, refreshInbox, refreshPendingCount]);

  useEffect(() => {
    if (!user || !session || !deviceId) return;

    void refreshInbox();
    void refreshPendingCount();
    void syncNow();

    const socket = io(MOBILE_CONFIG.apiUrl, {
      transports: ["polling", "websocket"],
      auth: { token: session.access_token, deviceId },
      reconnection: true,
    });
    socketRef.current = socket;

    socket.on("connect", () => {
      setSocketConnected(true);
      void syncNow();
    });
    socket.on("disconnect", () => setSocketConnected(false));

    socket.on("message:new", async (payload: { message: MessageRecord }) => {
      await upsertMessage(user.id, payload.message);
      if (payload.message.senderId !== user.id) {
        socket.emit("message:delivered", { messageId: payload.message.id, transport: "cloud" });
      }
      void refreshInbox();
    });

    const appSub = AppState.addEventListener("change", (state) => {
      if (state === "active") void syncNow();
    });

    return () => {
      appSub.remove();
      socket.disconnect();
      socketRef.current = null;
    };
  }, [user, session, deviceId, refreshInbox, refreshPendingCount, syncNow]);

  const getConversationMessages = useCallback(
    async (conversationId: string): Promise<MessageRecord[]> => {
      if (!user) return [];
      const local = await loadMessages(user.id, conversationId, 120);
      if (!session) return local;
      try {
        const data = await mobileApiRequest<{ messages: MessageRecord[] }>(
          `/api/v1/conversations/${conversationId}/messages?limit=60`,
          { token: session.access_token, deviceId }
        );
        for (const msg of data.messages) {
          await upsertMessage(user.id, msg);
        }
        return loadMessages(user.id, conversationId, 120);
      } catch {
        return local;
      }
    },
    [user, session, deviceId]
  );

  const sendMessage = useCallback(
    async (conversationId: string, body: string, replyToId?: string | null): Promise<MessageRecord> => {
      if (!user) throw new Error("Sign in required.");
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
            available: Boolean(session),
            connected: socketConnected,
          },
        ],
      });

      const originTransport =
        chosenRoute === "nearby_native" ? "nearby_native" : "cloud";

      const localMsg: MessageRecord = {
        id: clientMsgId,
        clientMsgId,
        conversationId,
        senderId: user.id,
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

      // 1. Always persist locally first (same clientMsgId across every route!)
      await upsertMessage(user.id, localMsg);
      await enqueueOutboxMessage({
        ownerUserId: user.id,
        clientMsgId,
        conversationId,
        body,
        replyToId: replyToId ?? null,
        originTransport,
        clientCreatedAt: nowIso,
      });
      await refreshPendingCount();

      // 2. Deliver immediately over direct native nearby link if connected
      if (chosenRoute === "nearby_native" && connectedNearby) {
        await sendDirectMessage(connectedNearby.endpointId, localMsg);
      }

      // 3. Synchronize with cloud whenever reachable
      if (session && deviceId) {
        void flushMobileOutbox(user.id, session.access_token, deviceId).then(() =>
          refreshPendingCount()
        );
      }

      return localMsg;
    },
    [user, session, deviceId, discoveredPeers, socketConnected, sendDirectMessage, refreshPendingCount]
  );

  const value = useMemo<ChatContextValue>(
    () => ({
      conversations,
      socketConnected,
      pendingOutboxCount,
      syncing,
      refreshInbox,
      getConversationMessages,
      sendMessage,
      syncNow,
    }),
    [conversations, socketConnected, pendingOutboxCount, syncing, refreshInbox, getConversationMessages, sendMessage, syncNow]
  );

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>;
}

export function useChat() {
  const ctx = useContext(ChatContext);
  if (!ctx) throw new Error("useChat must be used inside ChatProvider.");
  return ctx;
}
