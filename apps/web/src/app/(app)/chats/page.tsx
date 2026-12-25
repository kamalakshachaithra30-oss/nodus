"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import { AnimatePresence } from "framer-motion";
import {
  ArrowLeft,
  BellOff,
  Bookmark,
  Check,
  CheckCheck,
  Copy,
  Info,
  Loader2,
  MessageSquare,
  MessageSquarePlus,
  Phone,
  Pin,
  Search,
  Trash2,
  Video,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { generateUuidV7, selectAdaptiveMessageRoute } from "@nodus/protocol";
import {
  SOCKET_EVENTS,
  type ConversationSummary,
  type MessageReactionSummary,
  type MessageRecord,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { useCalls } from "@/components/calls/call-provider";
import { ConversationDetailsPanel } from "@/components/chat/conversation-details-panel";
import { MessageBubble } from "@/components/chat/message-bubble";
import { MessageComposer } from "@/components/chat/message-composer";
import { TypingIndicatorBubble } from "@/components/chat/typing-indicator";
import {
  ForwardModal,
  NewChatModal,
  ReportModal,
} from "@/components/chat/modals";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Avatar } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { EmptyState, Skeleton, TransportPill } from "@/components/ui/status";
import { apiRequest } from "@/lib/api-client";
import { getOrCreateDeviceId } from "@/lib/device";
import { useNearby } from "@/lib/nearby/nearby-provider";
import { getOfflineDb } from "@/lib/offline/db";
import { useOffline } from "@/lib/offline/offline-provider";
import {
  cacheConversations,
  loadCachedMessages,
  searchLocalCache,
  upsertServerMessage,
} from "@/lib/offline/sync-engine";
import { useSocket } from "@/lib/socket/socket-provider";
import { cn } from "@/lib/utils";

type InboxFilter = "all" | "unread" | "archived";

function formatDateLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return "Today";
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return "Yesterday";
  return new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    year: d.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(d);
}

function ChatsContent() {
  const searchParams = useSearchParams();
  const initialConvId = searchParams.get("c");

  const { configured, user, session } = useAuth();
  const { startCall } = useCalls();
  const { socket, status: socketStatus } = useSocket();
  const {
    connectionState,
    browserOnline,
    queueMessage,
    flushNow,
    refreshCounts,
    reportApiFailure,
  } = useOffline();
  const { isDirectReady, sendDirectIfReady } = useNearby();
  const token = session?.access_token ?? null;
  const userId = user?.id ?? null;

  const [filter, setFilter] = useState<InboxFilter>("all");
  const [inboxQuery, setInboxQuery] = useState("");
  const [conversations, setConversations] = useState<ConversationSummary[]>([]);
  const [loadingInbox, setLoadingInbox] = useState(false);

  const [activeId, setActiveId] = useState<string | null>(initialConvId);
  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const [pinnedMessages, setPinnedMessages] = useState<MessageRecord[]>([]);
  const [peerTyping, setPeerTyping] = useState<Record<string, boolean>>({});
  const [infoOpen, setInfoOpen] = useState(true);
  const [newChatOpen, setNewChatOpen] = useState(false);

  const [replyTo, setReplyTo] = useState<MessageRecord | null>(null);
  const [editingMessage, setEditingMessage] = useState<MessageRecord | null>(null);
  const [forwardingMessage, setForwardingMessage] = useState<MessageRecord | null>(null);
  const [reportTarget, setReportTarget] = useState<{
    targetType: "user" | "message";
    targetId: string;
    label: string;
  } | null>(null);

  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [convSearch, setConvSearch] = useState("");
  const [convSearchResults, setConvSearchResults] = useState<MessageRecord[]>([]);
  const [initialUnreadCount, setInitialUnreadCount] = useState(0);

  const timelineEndRef = useRef<HTMLDivElement>(null);
  const typingTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());

  const activeConversation = useMemo(
    () => conversations.find((c) => c.id === activeId) ?? null,
    [conversations, activeId]
  );

  const loadConversations = useCallback(async () => {
    if (!userId) return;
    const db = getOfflineDb();

    // 1. Hydrate immediately from account-scoped IndexedDB (works fully offline!)
    if (db) {
      const cached = await db.conversations
        .where("ownerUserId")
        .equals(userId)
        .filter((c) =>
          filter === "archived"
            ? c.isArchived
            : filter === "unread"
              ? !c.isArchived && (c.unreadCount > 0 || c.isMarkedUnread)
              : !c.isArchived
        )
        .toArray();
      if (cached.length > 0) {
        cached.sort(
          (a, b) =>
            Number(b.isPinned) - Number(a.isPinned) ||
            new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()
        );
        setConversations(cached);
      }
    }

    if (!token || !browserOnline) return;

    setLoadingInbox(true);
    try {
      const data = await apiRequest<{ conversations: ConversationSummary[] }>(
        `/api/v1/conversations?filter=${filter}`,
        { token }
      );
      setConversations(data.conversations);
      if (db) {
        void cacheConversations(db, userId, data.conversations);
      }
    } catch (err) {
      reportApiFailure();
      if (conversations.length === 0) {
        toast.info(
          err instanceof Error
            ? `Showing cached inbox (${err.message})`
            : "Offline — showing cached conversations."
        );
      }
    } finally {
      setLoadingInbox(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token, userId, filter, browserOnline, reportApiFailure]);

  useEffect(() => {
    void loadConversations();
  }, [loadConversations]);

  const loadMessages = useCallback(
    async (convId: string) => {
      if (!userId) return;
      const db = getOfflineDb();

      // 1. Immediately display cached + pending local-only messages from IndexedDB
      if (db) {
        const cached = await loadCachedMessages(db, userId, convId);
        if (cached.length > 0) {
          setMessages(cached);
          window.setTimeout(
            () => timelineEndRef.current?.scrollIntoView({ behavior: "auto" }),
            30
          );
        }
      }

      if (!token || !browserOnline) {
        setLoadingMessages(false);
        return;
      }

      setLoadingMessages(true);
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 20_000);
      try {
        const res = await fetch(
          `${(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "")}/api/v1/conversations/${convId}/messages?limit=40`,
          {
            headers: {
              Authorization: `Bearer ${token}`,
              "X-Device-Id": getOrCreateDeviceId(),
            },
            signal: controller.signal,
          }
        );
        const json = (await res.json()) as {
          ok: boolean;
          data?: { messages: MessageRecord[] };
          meta?: { cursor?: string | null; hasMore?: boolean };
        };
        if (json.ok && json.data) {
          if (db) {
            for (const m of json.data.messages) {
              await upsertServerMessage(db, userId, m);
            }
            const merged = await loadCachedMessages(db, userId, convId);
            setMessages(merged);
          } else {
            setMessages(json.data.messages);
          }
          setNextCursor(json.meta?.cursor ?? null);
          setHasMore(Boolean(json.meta?.hasMore));
          window.setTimeout(
            () => timelineEndRef.current?.scrollIntoView({ behavior: "auto" }),
            40
          );
        }

        const pinned = await apiRequest<{ messages: MessageRecord[] }>(
          `/api/v1/conversations/${convId}/pinned`,
          { token }
        ).catch(() => ({ messages: [] }));
        setPinnedMessages(pinned.messages);
      } catch {
        reportApiFailure();
        toast.info("Showing messages cached on this device.");
      } finally {
        window.clearTimeout(timeoutId);
        setLoadingMessages(false);
      }
    },
    [token, userId, browserOnline, reportApiFailure]
  );

  // When opening a conversation: fetch history, join room, mark read
  useEffect(() => {
    setReplyTo(null);
    setEditingMessage(null);
    setSelectedIds([]);
    setConvSearch("");
    setConvSearchResults([]);

    if (!activeId || !userId) {
      setMessages([]);
      setPinnedMessages([]);
      return;
    }

    const existing = conversations.find((c) => c.id === activeId);
    setInitialUnreadCount(existing?.unreadCount ?? 0);

    // Always load cached IndexedDB messages even when offline or before token hydrates!
    void loadMessages(activeId);

    if (!token) {
      return;
    }

    // Mark conversation read on server & emit Socket read event
    if (socket?.connected) {
      socket.emit(SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: activeId });
      socket.emit(SOCKET_EVENTS.MESSAGE_READ, { conversationId: activeId });
    } else if (browserOnline) {
      void apiRequest(`/api/v1/conversations/${activeId}/read`, {
        method: "POST",
        token,
        body: {},
      }).catch(() => undefined);
    }

    setConversations((prev) =>
      prev.map((c) =>
        c.id === activeId ? { ...c, unreadCount: 0, isMarkedUnread: false } : c
      )
    );

    return () => {
      if (socket?.connected) {
        socket.emit(SOCKET_EVENTS.CONVERSATION_LEAVE, { conversationId: activeId });
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, token, userId]);

  // Real-time Socket.IO event listeners (deduplicated by clientMsgId / id)
  useEffect(() => {
    if (!socket || !userId) return;

    const onMessageNew = ({ message }: { message: MessageRecord }) => {
      const db = getOfflineDb();
      if (db && userId) {
        void upsertServerMessage(db, userId, message).then(() => refreshCounts());
      }
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === message.conversationId);
        if (!exists) {
          void loadConversations();
          return prev;
        }
        return prev
          .map((c) =>
            c.id === message.conversationId
              ? {
                  ...c,
                  lastMessageAt: message.clientCreatedAt,
                  lastMessage: {
                    id: message.id,
                    senderId: message.senderId,
                    body: message.body,
                    messageType: message.messageType,
                    deletedForAllAt: message.deletedForAllAt,
                    createdAt: message.createdAt,
                    deliveryStatus: message.deliveryStatus,
                  },
                  unreadCount:
                    message.conversationId === activeId || message.senderId === userId
                      ? c.unreadCount
                      : c.unreadCount + 1,
                }
              : c
          )
          .sort(
            (a, b) =>
              Number(b.isPinned) - Number(a.isPinned) ||
              new Date(b.lastMessageAt).getTime() - new Date(a.lastMessageAt).getTime()
          );
      });

      if (message.conversationId === activeId) {
        setMessages((prev) => {
          const idx = prev.findIndex(
            (m) => m.id === message.id || m.clientMsgId === message.clientMsgId
          );
          if (idx >= 0) {
            const copy = [...prev];
            copy[idx] = message;
            return copy;
          }
          return [...prev, message];
        });
        window.setTimeout(
          () => timelineEndRef.current?.scrollIntoView({ behavior: "smooth" }),
          40
        );
        if (message.senderId !== userId) {
          socket.emit(SOCKET_EVENTS.MESSAGE_READ, {
            conversationId: activeId,
            lastReadMessageId: message.id,
          });
        }
      }
    };

    const onMessageUpdated = ({ message }: { message: MessageRecord }) => {
      if (message.conversationId === activeId) {
        setMessages((prev) => prev.map((m) => (m.id === message.id ? message : m)));
      }
    };

    const onMessageDeleted = (payload: {
      conversationId: string;
      messageId: string;
      scope: "me" | "everyone";
    }) => {
      if (payload.conversationId !== activeId) return;
      if (payload.scope === "me") {
        setMessages((prev) => prev.filter((m) => m.id !== payload.messageId));
      } else {
        const now = new Date().toISOString();
        setMessages((prev) =>
          prev.map((m) =>
            m.id === payload.messageId
              ? { ...m, body: null, deletedForAllAt: now, isPinned: false }
              : m
          )
        );
      }
    };

    const onReaction = (payload: {
      conversationId: string;
      messageId: string;
      reactions: MessageReactionSummary[];
    }) => {
      if (payload.conversationId !== activeId) return;
      const hydrated = payload.reactions.map((r) => ({
        ...r,
        reactedByMe: r.userIds.includes(userId),
      }));
      setMessages((prev) =>
        prev.map((m) =>
          m.id === payload.messageId ? { ...m, reactions: hydrated } : m
        )
      );
    };

    const onPinned = (payload: {
      conversationId: string;
      messageId: string;
      isPinned: boolean;
    }) => {
      if (payload.conversationId !== activeId) return;
      setMessages((prev) => {
        const updated = prev.map((m) =>
          m.id === payload.messageId ? { ...m, isPinned: payload.isPinned } : m
        );
        setPinnedMessages(updated.filter((m) => m.isPinned && !m.deletedForAllAt));
        return updated;
      });
    };

    const onReceipt = (payload: {
      conversationId: string;
      messageIds: string[];
      userId: string;
      state: "delivered" | "read";
    }) => {
      if (payload.userId === userId) return;
      const idSet = new Set(payload.messageIds);
      if (payload.conversationId === activeId) {
        setMessages((prev) =>
          prev.map((m) => {
            if (!idSet.has(m.id) || m.senderId !== userId) return m;
            if (payload.state === "read" || m.deliveryStatus !== "read") {
              return { ...m, deliveryStatus: payload.state };
            }
            return m;
          })
        );
      }
      setConversations((prev) =>
        prev.map((c) => {
          if (c.id !== payload.conversationId || !c.lastMessage) return c;
          if (!idSet.has(c.lastMessage.id)) return c;
          return {
            ...c,
            lastMessage: {
              ...c.lastMessage,
              deliveryStatus:
                payload.state === "read" || c.lastMessage.deliveryStatus !== "read"
                  ? payload.state
                  : c.lastMessage.deliveryStatus,
            },
          };
        })
      );
    };

    const typingTimers = typingTimersRef.current;

    const onTyping = (payload: {
      conversationId: string;
      userId: string;
      isTyping: boolean;
    }) => {
      if (payload.userId === userId) return;
      const existingTimer = typingTimers.get(payload.conversationId);
      if (existingTimer) {
        clearTimeout(existingTimer);
        typingTimers.delete(payload.conversationId);
      }
      setPeerTyping((prev) => ({
        ...prev,
        [payload.conversationId]: payload.isTyping,
      }));
      if (payload.isTyping) {
        const timeout = setTimeout(() => {
          setPeerTyping((prev) => ({
            ...prev,
            [payload.conversationId]: false,
          }));
          typingTimers.delete(payload.conversationId);
        }, 6000);
        typingTimers.set(payload.conversationId, timeout);
      }
    };

    const onPresence = (payload: {
      userId: string;
      status: "online" | "offline";
      lastSeenAt: string;
    }) => {
      setConversations((prev) =>
        prev.map((c) =>
          c.peer && c.peer.id === payload.userId
            ? {
                ...c,
                peer: {
                  ...c.peer,
                  isOnline: payload.status === "online",
                  lastSeenAt: payload.lastSeenAt,
                },
              }
            : c
        )
      );
    };

    socket.on(SOCKET_EVENTS.MESSAGE_NEW, onMessageNew);
    socket.on(SOCKET_EVENTS.MESSAGE_UPDATED, onMessageUpdated);
    socket.on(SOCKET_EVENTS.MESSAGE_DELETED, onMessageDeleted);
    socket.on(SOCKET_EVENTS.MESSAGE_REACTION, onReaction);
    socket.on(SOCKET_EVENTS.MESSAGE_PINNED, onPinned);
    socket.on(SOCKET_EVENTS.RECEIPT_UPDATE, onReceipt);
    socket.on(SOCKET_EVENTS.TYPING_UPDATE, onTyping);
    socket.on(SOCKET_EVENTS.PRESENCE_UPDATE, onPresence);

    return () => {
      socket.off(SOCKET_EVENTS.MESSAGE_NEW, onMessageNew);
      socket.off(SOCKET_EVENTS.MESSAGE_UPDATED, onMessageUpdated);
      socket.off(SOCKET_EVENTS.MESSAGE_DELETED, onMessageDeleted);
      socket.off(SOCKET_EVENTS.MESSAGE_REACTION, onReaction);
      socket.off(SOCKET_EVENTS.MESSAGE_PINNED, onPinned);
      socket.off(SOCKET_EVENTS.RECEIPT_UPDATE, onReceipt);
      socket.off(SOCKET_EVENTS.TYPING_UPDATE, onTyping);
      socket.off(SOCKET_EVENTS.PRESENCE_UPDATE, onPresence);
      for (const timer of typingTimers.values()) {
        clearTimeout(timer);
      }
      typingTimers.clear();
    };
  }, [socket, userId, activeId, loadConversations, refreshCounts]);

  // Listen for direct WebRTC messages & ACKs persisted into the SAME conversation
  useEffect(() => {
    if (!userId) return;
    const onDirectMsg = async (e: Event) => {
      const detail = (e as CustomEvent<{ conversationId: string }>).detail;
      if (detail?.conversationId === activeId) {
        const db = getOfflineDb();
        if (db) {
          const merged = await loadCachedMessages(db, userId, activeId);
          setMessages(merged);
        }
      }
    };
    const onDirectAck = (e: Event) => {
      const ack = (e as CustomEvent<{ conversationId: string; clientMsgId: string }>).detail;
      if (ack?.conversationId === activeId) {
        setMessages((prev) =>
          prev.map((m) =>
            m.clientMsgId === ack.clientMsgId &&
            m.deliveryStatus !== "read" &&
            m.deliveryStatus !== "delivered"
              ? { ...m, deliveryStatus: "accepted_nearby" }
              : m
          )
        );
      }
    };
    window.addEventListener("nodus:direct-message", onDirectMsg);
    window.addEventListener("nodus:direct-ack", onDirectAck);
    return () => {
      window.removeEventListener("nodus:direct-message", onDirectMsg);
      window.removeEventListener("nodus:direct-ack", onDirectAck);
    };
  }, [userId, activeId]);

  // In-conversation search (server when online, honest local IndexedDB cache when offline)
  useEffect(() => {
    const q = convSearch.trim();
    if (!q || !activeId || !userId) {
      setConvSearchResults([]);
      return;
    }
    const timer = window.setTimeout(async () => {
      if (!browserOnline || !token) {
        const db = getOfflineDb();
        if (db) {
          const local = await searchLocalCache(db, userId, q);
          setConvSearchResults(
            local.messages.filter((m) => m.conversationId === activeId)
          );
        }
        return;
      }
      try {
        const res = await apiRequest<{ messages: MessageRecord[] }>(
          `/api/v1/messages/search?q=${encodeURIComponent(q)}&conversationId=${activeId}`,
          { token }
        );
        setConvSearchResults(res.messages);
      } catch {
        const db = getOfflineDb();
        if (db) {
          const local = await searchLocalCache(db, userId, q);
          setConvSearchResults(
            local.messages.filter((m) => m.conversationId === activeId)
          );
        }
      }
    }, 300);
    return () => window.clearTimeout(timer);
  }, [convSearch, activeId, token, userId, browserOnline]);

  const handleStartChat = async (peerUserId: string) => {
    if (!token) return;
    try {
      const data = await apiRequest<{ conversation: ConversationSummary }>(
        "/api/v1/conversations/direct",
        {
          method: "POST",
          token,
          body: { peerUserId },
        }
      );
      setConversations((prev) => {
        const exists = prev.some((c) => c.id === data.conversation.id);
        return exists
          ? prev.map((c) => (c.id === data.conversation.id ? data.conversation : c))
          : [data.conversation, ...prev];
      });
      setActiveId(data.conversation.id);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not open chat.");
    }
  };

  const handleSendMessage = async (text: string, retryClientMsgId?: string) => {
    if (!activeId || !userId) return;
    const clientMsgId = retryClientMsgId ?? generateUuidV7();
    const replyId = replyTo?.id ?? null;
    const replyPreview = replyTo
      ? {
          id: replyTo.id,
          senderId: replyTo.senderId,
          senderName:
            replyTo.senderId === userId
              ? "You"
              : (activeConversation?.peer?.displayName ?? "User"),
          body: replyTo.body,
          isDeleted: Boolean(replyTo.deletedForAllAt),
        }
      : null;
    setReplyTo(null);

    // 1. ALWAYS persist atomically to IndexedDB + Outbox FIRST!
    // Never wait for server response before safely saving locally.
    let savedLocal: MessageRecord;
    try {
      savedLocal = await queueMessage({
        ownerUserId: userId,
        conversationId: activeId,
        senderDeviceId: getOrCreateDeviceId(),
        body: text,
        replyToId: replyId,
        replyPreview,
        clientMsgId,
        isOnlineRouteLikely: browserOnline && Boolean(token),
      });
    } catch (err) {
      toast.error(
        err instanceof Error
          ? `Message was NOT saved locally: ${err.message}`
          : "Message could not be saved safely on this device."
      );
      return;
    }

    setMessages((prev) => {
      const idx = prev.findIndex((m) => m.clientMsgId === clientMsgId);
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = savedLocal;
        return copy;
      }
      return [...prev, savedLocal];
    });
    window.setTimeout(
      () => timelineEndRef.current?.scrollIntoView({ behavior: "smooth" }),
      20
    );

    // 2. Adaptive route selection (Direct WebRTC P2P → Cloud → Offline outbox)
    const peerId = activeConversation?.peer?.id ?? null;
    const directReady = peerId ? isDirectReady(peerId) : false;
    const route = selectAdaptiveMessageRoute({
      isPeerTrusted: directReady,
      isDirectDataChannelOpen: directReady,
      isDirectConnectionHealthy: directReady,
      isCloudConnected: Boolean(socket?.connected),
      isServerReachable: browserOnline && Boolean(token),
      preferDirect: true,
    });

    if (route === "webrtc_p2p" && peerId) {
      const sentDirect = sendDirectIfReady(peerId, activeId, savedLocal);
      if (sentDirect) {
        setMessages((prev) =>
          prev.map((m) =>
            m.clientMsgId === clientMsgId ? { ...m, deliveryStatus: "sending_direct" } : m
          )
        );
        // If cloud is ALSO reachable, keep pending outbox sync running so
        // server history & other user devices stay synchronized with same ID!
        if (browserOnline && token) {
          void flushNow(false);
        }
        return;
      }
    }

    // If offline or unauthenticated, leave safely queued in IndexedDB outbox!
    if (!browserOnline || !token) {
      return;
    }

    // 3. Flush immediately via Socket.IO if connected (with 10s ACK timeout fallback),
    //    otherwise flush via idempotent OutboxSyncEngine REST batch /api/v1/messages/sync.
    if (socket?.connected) {
      setMessages((prev) =>
        prev.map((m) =>
          m.clientMsgId === clientMsgId ? { ...m, deliveryStatus: "syncing" } : m
        )
      );

      let settled = false;
      const ackTimeout = window.setTimeout(() => {
        if (settled) return;
        settled = true;
        // Socket ACK dropped (e.g. cold restart/proxy hiccup) — fall back to REST outbox sync!
        void flushNow(true).then(async () => {
          const db = getOfflineDb();
          if (db) {
            const merged = await loadCachedMessages(db, userId, activeId);
            setMessages(merged);
          }
        });
      }, 10_000);

      socket.emit(
        SOCKET_EVENTS.MESSAGE_SEND,
        {
          conversationId: activeId,
          clientMsgId,
          messageType: "text" as const,
          body: text,
          originTransport: "cloud" as const,
          replyToId: replyId,
          clientCreatedAt: savedLocal.clientCreatedAt,
        },
        async (ack: {
          ok: boolean;
          message?: MessageRecord;
          error?: { code?: string; message: string };
        }) => {
          if (settled) return;
          settled = true;
          window.clearTimeout(ackTimeout);
          const db = getOfflineDb();
          if (ack?.ok && ack.message) {
            if (db) {
              await upsertServerMessage(db, userId, ack.message);
              await refreshCounts();
            }
            setMessages((prev) =>
              prev.map((m) => (m.clientMsgId === clientMsgId ? ack.message! : m))
            );
          } else if (ack?.error?.code === "FORBIDDEN" || ack?.error?.code === "VALIDATION_ERROR") {
            const reason = ack.error.message || "Message rejected by server.";
            if (db) {
              await db.transaction("rw", [db.outbox, db.messages, db.failedSync], async () => {
                await db.outbox.update([userId, clientMsgId], {
                  status: "failed",
                  lastError: reason,
                });
                await db.messages.update([userId, activeId, clientMsgId], {
                  deliveryStatus: "failed",
                  failureReason: reason,
                });
                await db.failedSync.put({
                  ownerUserId: userId,
                  id: clientMsgId,
                  clientMsgId,
                  conversationId: activeId,
                  body: text,
                  errorCode: ack.error?.code ?? "REJECTED",
                  errorMessage: reason,
                  permanent: true,
                  failedAt: new Date().toISOString(),
                });
              });
              await refreshCounts();
            }
            setMessages((prev) =>
              prev.map((m) =>
                m.clientMsgId === clientMsgId
                  ? { ...m, deliveryStatus: "failed", failureReason: reason }
                  : m
              )
            );
            toast.error(reason);
          } else {
            // Transient failure -> keep safely in IndexedDB outbox and retry via REST sync!
            setMessages((prev) =>
              prev.map((m) =>
                m.clientMsgId === clientMsgId
                  ? { ...m, deliveryStatus: "waiting_connection" }
                  : m
              )
            );
            void flushNow(true).then(async () => {
              if (db) {
                const merged = await loadCachedMessages(db, userId, activeId);
                setMessages(merged);
              }
            });
          }
        }
      );
      return;
    }

    // Connected to internet without Socket.IO -> flush via idempotent batch /messages/sync
    await flushNow(true);
    const db = getOfflineDb();
    if (db) {
      const merged = await loadCachedMessages(db, userId, activeId);
      setMessages(merged);
    }
  };

  const handleSaveEdit = async (messageId: string, body: string) => {
    const target = messages.find((m) => m.id === messageId || m.clientMsgId === messageId);
    setEditingMessage(null);
    const db = getOfflineDb();

    // Support editing unsynced local-only messages directly in IndexedDB + outbox
    if (target && (target as MessageRecord & { isLocalOnly?: boolean }).isLocalOnly && db && userId) {
      const nowIso = new Date().toISOString();
      await db.transaction("rw", [db.messages, db.outbox], async () => {
        await db.messages.update([userId, target.conversationId, target.clientMsgId], {
          body,
          editedAt: nowIso,
        });
        await db.outbox.update([userId, target.clientMsgId], { body });
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.clientMsgId === target.clientMsgId ? { ...m, body, editedAt: nowIso } : m
        )
      );
      toast.success("Local message updated.");
      return;
    }

    if (!token) return;
    try {
      const res = await apiRequest<{ message: MessageRecord }>(
        `/api/v1/messages/${messageId}`,
        { method: "PATCH", token, body: { body } }
      );
      if (db && userId) {
        await upsertServerMessage(db, userId, res.message);
      }
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.message : m)));
      toast.success("Message updated.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not edit message.");
    }
  };

  const handleDelete = async (message: MessageRecord, scope: "me" | "everyone") => {
    const db = getOfflineDb();
    const isLocalOnly = Boolean((message as MessageRecord & { isLocalOnly?: boolean }).isLocalOnly);

    // If message was never persisted on the server (offline / failed / unsynced),
    // delete it cleanly from IndexedDB + outbox without hitting the API with 404.
    if (isLocalOnly || !token) {
      if (db && userId) {
        await db.transaction("rw", [db.messages, db.outbox, db.failedSync], async () => {
          await db.messages.delete([userId, message.conversationId, message.clientMsgId]);
          await db.outbox.delete([userId, message.clientMsgId]);
          await db.failedSync.delete([userId, message.clientMsgId]);
        });
        await refreshCounts();
      }
      setMessages((prev) => prev.filter((m) => m.clientMsgId !== message.clientMsgId));
      toast.success("Removed unsent local message.");
      return;
    }

    try {
      await apiRequest(`/api/v1/messages/${message.id}?scope=${scope}`, {
        method: "DELETE",
        token,
      });
      if (scope === "me") {
        if (db && userId) {
          await db.messages.delete([userId, message.conversationId, message.clientMsgId]);
        }
        setMessages((prev) => prev.filter((m) => m.id !== message.id));
      } else {
        const nowIso = new Date().toISOString();
        if (db && userId) {
          await db.messages.update([userId, message.conversationId, message.clientMsgId], {
            body: null,
            deletedForAllAt: nowIso,
            isPinned: false,
          });
        }
        setMessages((prev) =>
          prev.map((m) =>
            m.id === message.id
              ? { ...m, body: null, deletedForAllAt: nowIso, isPinned: false }
              : m
          )
        );
      }
    } catch (err) {
      // If server returns 404 (e.g., stale local copy of an already-purged/unsynced message),
      // clean up IndexedDB copy instead of leaving an undeletable ghost message.
      if (err instanceof Error && "status" in err && (err as { status?: number }).status === 404) {
        if (db && userId) {
          await db.transaction("rw", [db.messages, db.outbox, db.failedSync], async () => {
            await db.messages.delete([userId, message.conversationId, message.clientMsgId]);
            await db.outbox.delete([userId, message.clientMsgId]);
            await db.failedSync.delete([userId, message.clientMsgId]);
          });
          await refreshCounts();
        }
        setMessages((prev) => prev.filter((m) => m.clientMsgId !== message.clientMsgId));
        toast.info("Removed message that no longer exists on the server.");
        return;
      }
      toast.error(err instanceof Error ? err.message : "Could not delete message.");
    }
  };

  const handleLoadOlder = async () => {
    if (!activeId || !nextCursor || !token || loadingOlder) return;
    setLoadingOlder(true);
    try {
      const res = await fetch(
        `${(process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000").replace(/\/$/, "")}/api/v1/conversations/${activeId}/messages?before=${encodeURIComponent(nextCursor)}&limit=40`,
        {
          headers: {
            Authorization: `Bearer ${token}`,
            "X-Device-Id": getOrCreateDeviceId(),
          },
        }
      );
      const json = (await res.json()) as {
        ok: boolean;
        data?: { messages: MessageRecord[] };
        meta?: { cursor?: string | null; hasMore?: boolean };
      };
      if (json.ok && json.data) {
        setMessages((prev) => {
          const seen = new Set(prev.map((m) => m.id));
          const older = json.data!.messages.filter((m) => !seen.has(m.id));
          return [...older, ...prev];
        });
        setNextCursor(json.meta?.cursor ?? null);
        setHasMore(Boolean(json.meta?.hasMore));
      }
    } finally {
      setLoadingOlder(false);
    }
  };

  const handleReact = async (messageId: string, emoji: string) => {
    if (!token) return;
    try {
      const res = await apiRequest<{ reactions: MessageReactionSummary[] }>(
        `/api/v1/messages/${messageId}/reactions`,
        { method: "POST", token, body: { emoji } }
      );
      setMessages((prev) =>
        prev.map((m) => (m.id === messageId ? { ...m, reactions: res.reactions } : m))
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not react.");
    }
  };

  const handleTogglePin = async (message: MessageRecord) => {
    if (!token) return;
    try {
      await apiRequest(`/api/v1/messages/${message.id}/pin`, {
        method: message.isPinned ? "DELETE" : "POST",
        token,
      });
      setMessages((prev) => {
        const updated = prev.map((m) =>
          m.id === message.id ? { ...m, isPinned: !message.isPinned } : m
        );
        setPinnedMessages(updated.filter((m) => m.isPinned && !m.deletedForAllAt));
        return updated;
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update pin.");
    }
  };

  const handleToggleBookmark = async (message: MessageRecord) => {
    if (!token) return;
    try {
      await apiRequest(`/api/v1/messages/${message.id}/bookmark`, {
        method: message.isBookmarked ? "DELETE" : "POST",
        token,
        body: message.isBookmarked ? undefined : {},
      });
      setMessages((prev) =>
        prev.map((m) =>
          m.id === message.id ? { ...m, isBookmarked: !message.isBookmarked } : m
        )
      );
      toast.success(message.isBookmarked ? "Bookmark removed." : "Message bookmarked.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update bookmark.");
    }
  };

  const handleForward = async (targetConversationIds: string[]) => {
    if (!forwardingMessage || !token) return;
    try {
      await apiRequest(`/api/v1/messages/${forwardingMessage.id}/forward`, {
        method: "POST",
        token,
        body: { targetConversationIds },
      });
      toast.success(`Forwarded to ${targetConversationIds.length} chat(s).`);
      setForwardingMessage(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Forward failed.");
    }
  };

  const handleToggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const filteredConversations = useMemo(() => {
    const q = inboxQuery.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => {
      const name = (c.peer?.displayName ?? c.title ?? "").toLowerCase();
      const uname = (c.peer?.username ?? "").toLowerCase();
      const last = (c.lastMessage?.body ?? "").toLowerCase();
      return name.includes(q) || uname.includes(q) || last.includes(q);
    });
  }, [conversations, inboxQuery]);

  const isTypingInActive = activeId ? Boolean(peerTyping[activeId]) : false;
  const blockedInActive = Boolean(
    activeConversation?.peer?.isBlockedByMe || activeConversation?.peer?.hasBlockedMe
  );

  return (
    <div className="space-y-3">
      {!configured && <ConfigurationNotice />}

      <div className="grid gap-3 lg:grid-cols-12 h-[calc(100dvh-9.5rem)] min-h-[480px]">
        {/* Left Inbox Panel (full-screen on mobile when no chat active) */}
        <GlassPanel
          className={cn(
            "flex flex-col overflow-hidden p-3 lg:col-span-4 xl:col-span-3",
            activeId && "hidden lg:flex"
          )}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="font-display text-lg font-bold">Chats</h1>
              <TransportPill
                mode={
                  connectionState === "offline" || connectionState === "server_unavailable"
                    ? "offline"
                    : socketStatus === "connected"
                      ? "cloud"
                      : "nearby"
                }
                label={
                  connectionState === "offline"
                    ? "Offline"
                    : connectionState === "online_syncing"
                      ? "Syncing"
                      : connectionState === "connected_pending"
                        ? "Pending"
                        : socketStatus === "connected"
                          ? "Live"
                          : "Reconnecting"
                }
              />
            </div>
            <Button
              size="icon"
              variant="primary"
              className="h-9 w-9 rounded-xl"
              aria-label="New message"
              onClick={() => setNewChatOpen(true)}
            >
              <MessageSquarePlus className="h-4 w-4" />
            </Button>
          </div>

          <div className="relative mb-2.5">
            <Search
              className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
              style={{ color: "var(--text-muted)" }}
            />
            <Input
              value={inboxQuery}
              onChange={(e) => setInboxQuery(e.target.value)}
              placeholder="Search chats..."
              className="h-9 pl-8 text-xs"
            />
          </div>

          <div className="mb-3 flex gap-1 rounded-xl border border-[var(--glass-border)] p-1" style={{ background: "var(--input-bg)" }}>
            {(["all", "unread", "archived"] as const).map((f) => (
              <button
                key={f}
                type="button"
                onClick={() => setFilter(f)}
                style={
                  filter === f
                    ? {
                        background: "var(--glass-surface-strong)",
                        color: "var(--text-primary)",
                      }
                    : { color: "var(--text-secondary)" }
                }
                className="flex-1 cursor-pointer rounded-lg py-1 text-[11px] font-medium capitalize transition-colors"
              >
                {f}
              </button>
            ))}
          </div>

          <div className="flex-1 overflow-y-auto space-y-1 pr-0.5">
            {loadingInbox ? (
              <div className="space-y-2">
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
                <Skeleton className="h-16 w-full" />
              </div>
            ) : filteredConversations.length === 0 ? (
              <EmptyState
                icon={<MessageSquare className="h-6 w-6" />}
                title={user ? "No conversations yet" : "Sign in to chat"}
                description={
                  user
                    ? "Start a private real-time conversation with any registered user."
                    : "Configure Supabase credentials and sign in to access real-time messaging."
                }
                action={
                  user ? (
                    <Button size="sm" onClick={() => setNewChatOpen(true)}>
                      New message
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              filteredConversations.map((c) => {
                const name = c.peer?.displayName ?? c.title ?? "Conversation";
                const active = c.id === activeId;
                const isMuted =
                  Boolean(c.mutedUntil) &&
                  new Date(c.mutedUntil!).getTime() > Date.now();
                return (
                  <button
                    key={c.id}
                    type="button"
                    onClick={() => setActiveId(c.id)}
                    style={
                      active
                        ? {
                            background:
                              "color-mix(in srgb, var(--accent-500) 16%, var(--glass-surface-hover))",
                            borderColor:
                              "color-mix(in srgb, var(--accent-500) 36%, transparent)",
                          }
                        : { borderColor: "transparent" }
                    }
                    className="flex w-full cursor-pointer items-center gap-3 rounded-xl border p-2.5 text-left transition-colors hover:bg-[var(--glass-surface-hover)]"
                  >
                    <Avatar
                      name={name}
                      src={c.peer?.avatarUrl ?? c.avatarUrl}
                      size="md"
                      presence={c.peer?.isOnline ? "online" : "offline"}
                    />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2">
                        <p className="truncate text-sm font-semibold">{name}</p>
                        <span className="shrink-0 text-[10px]" style={{ color: "var(--text-muted)" }}>
                          {c.lastMessage
                            ? new Intl.DateTimeFormat("en-US", {
                                hour: "numeric",
                                minute: "2-digit",
                              }).format(new Date(c.lastMessage.createdAt))
                            : ""}
                        </span>
                      </div>
                      <div className="mt-0.5 flex items-center justify-between gap-2">
                        <p className="truncate text-xs" style={{ color: "var(--text-secondary)" }}>
                          {peerTyping[c.id] ? (
                            <span style={{ color: "var(--accent-400)" }}>typing...</span>
                          ) : c.draftText ? (
                            <span className="text-amber-400">Draft: {c.draftText}</span>
                          ) : c.lastMessage?.deletedForAllAt ? (
                            <span className="italic">Message deleted</span>
                          ) : (
                            c.lastMessage?.body ?? "Start the conversation"
                          )}
                        </p>
                        <div className="flex shrink-0 items-center gap-1">
                          {c.isPinned && <Pin className="h-3 w-3 text-[var(--text-muted)]" />}
                          {isMuted && <BellOff className="h-3 w-3 text-[var(--text-muted)]" />}
                          {c.lastMessage?.senderId === userId && (
                            c.lastMessage?.deliveryStatus === "read" ? (
                              <CheckCheck className="h-3.5 w-3.5 text-cyan-400" />
                            ) : c.lastMessage?.deliveryStatus === "delivered" ? (
                              <CheckCheck className="h-3.5 w-3.5 opacity-70" />
                            ) : (
                              <Check className="h-3.5 w-3.5 opacity-60" />
                            )
                          )}
                          {(c.unreadCount > 0 || c.isMarkedUnread) && (
                            <span
                              className="flex h-5 min-w-[20px] items-center justify-center rounded-full px-1.5 text-[10px] font-bold text-white"
                              style={{ background: "var(--accent-500)" }}
                            >
                              {c.unreadCount > 0 ? c.unreadCount : "•"}
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                  </button>
                );
              })
            )}
          </div>
        </GlassPanel>

        {/* Center Message Area */}
        <GlassPanel
          variant="strong"
          className={cn(
            "flex flex-col overflow-hidden",
            !activeId && "hidden lg:flex",
            infoOpen && activeId
              ? "lg:col-span-8 xl:col-span-6"
              : "lg:col-span-8 xl:col-span-9"
          )}
        >
          {!activeConversation ? (
            <div className="flex flex-1 items-center justify-center p-6">
              <EmptyState
                icon={<MessageSquare className="h-7 w-7" />}
                title="Select a conversation"
                description="Choose a thread from the left or start a new private conversation. One account, one inbox, every connection."
                action={
                  user ? (
                    <Button size="sm" onClick={() => setNewChatOpen(true)}>
                      <MessageSquarePlus className="h-4 w-4" />
                      Start new chat
                    </Button>
                  ) : undefined
                }
              />
            </div>
          ) : (
            <>
              {/* Conversation Header */}
              <div className="flex h-16 shrink-0 items-center justify-between gap-2 border-b border-[var(--glass-border)] px-3 sm:px-4">
                <div className="flex min-w-0 items-center gap-2.5">
                  <button
                    type="button"
                    onClick={() => setActiveId(null)}
                    aria-label="Back to inbox"
                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl hover:bg-[var(--glass-surface-hover)] lg:hidden"
                  >
                    <ArrowLeft className="h-5 w-5" />
                  </button>
                  <Avatar
                    name={activeConversation.peer?.displayName ?? activeConversation.title ?? "Chat"}
                    src={activeConversation.peer?.avatarUrl}
                    size="sm"
                    presence={activeConversation.peer?.isOnline ? "online" : "offline"}
                  />
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">
                      {activeConversation.peer?.displayName ?? activeConversation.title ?? "Chat"}
                    </p>
                    <p className="truncate text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      {isTypingInActive ? (
                        <span style={{ color: "var(--accent-400)" }}>typing...</span>
                      ) : activeConversation.peer?.isOnline ? (
                        "Online"
                      ) : (
                        `@${activeConversation.peer?.username ?? ""}`
                      )}
                    </p>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                  {activeConversation.peer && !blockedInActive && (
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void startCall({
                            conversationId: activeConversation.id,
                            peerUserId: activeConversation.peer!.id,
                            peerName: activeConversation.peer!.displayName,
                            mediaKind: "audio",
                          })
                        }
                        aria-label="Start voice call"
                        className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl hover:bg-[var(--glass-surface-hover)]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <Phone className="h-4 w-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void startCall({
                            conversationId: activeConversation.id,
                            peerUserId: activeConversation.peer!.id,
                            peerName: activeConversation.peer!.displayName,
                            mediaKind: "video",
                          })
                        }
                        aria-label="Start video call"
                        className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl hover:bg-[var(--glass-surface-hover)]"
                        style={{ color: "var(--text-secondary)" }}
                      >
                        <Video className="h-4 w-4" />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() => setInfoOpen((v) => !v)}
                    aria-label="Toggle conversation info"
                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl hover:bg-[var(--glass-surface-hover)]"
                    style={{ color: infoOpen ? "var(--accent-400)" : "var(--text-secondary)" }}
                  >
                    <Info className="h-4.5 w-4.5" />
                  </button>
                </div>
              </div>

              {/* Multi-Select Bulk Action Bar */}
              {selectedIds.length > 0 && (
                <div
                  className="flex items-center justify-between gap-2 border-b border-[var(--glass-border)] px-4 py-2 text-xs"
                  style={{ background: "color-mix(in srgb, var(--accent-500) 12%, var(--glass-surface))" }}
                >
                  <span className="font-semibold">{selectedIds.length} selected</span>
                  <div className="flex items-center gap-1.5">
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        const txt = messages
                          .filter((m) => selectedIds.includes(m.id) && m.body)
                          .map((m) => m.body)
                          .join("\n");
                        void navigator.clipboard.writeText(txt);
                        toast.success("Copied selected messages.");
                        setSelectedIds([]);
                      }}
                    >
                      <Copy className="h-3.5 w-3.5" /> Copy
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        for (const id of selectedIds) {
                          const msg = messages.find((m) => m.id === id);
                          if (msg) await handleToggleBookmark(msg);
                        }
                        setSelectedIds([]);
                      }}
                    >
                      <Bookmark className="h-3.5 w-3.5" /> Bookmark
                    </Button>
                    <Button
                      size="sm"
                      variant="danger"
                      onClick={async () => {
                        for (const id of selectedIds) {
                          const msg = messages.find((m) => m.id === id);
                          if (msg) await handleDelete(msg, "me");
                        }
                        setSelectedIds([]);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete
                    </Button>
                    <button
                      type="button"
                      onClick={() => setSelectedIds([])}
                      className="cursor-pointer p-1"
                      aria-label="Cancel selection"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                </div>
              )}

              {/* Scrollable Timeline */}
              <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4 space-y-1.5">
                {hasMore && (
                  <div className="flex justify-center pb-2">
                    <Button
                      size="sm"
                      variant="glass"
                      loading={loadingOlder}
                      onClick={() => void handleLoadOlder()}
                    >
                      Load older messages
                    </Button>
                  </div>
                )}

                {loadingMessages ? (
                  <div className="flex h-full items-center justify-center">
                    <Loader2 className="h-6 w-6 animate-spin text-[var(--accent-400)]" />
                  </div>
                ) : messages.length === 0 ? (
                  <div className="flex h-full items-center justify-center">
                    <EmptyState
                      icon={<MessageSquare className="h-6 w-6" />}
                      title="No messages yet"
                      description="Say hello below — messages persist in PostgreSQL and deliver in real time via Socket.IO."
                    />
                  </div>
                ) : (
                  messages.map((msg, idx) => {
                    const prev = messages[idx - 1];
                    const showDate =
                      !prev ||
                      formatDateLabel(prev.clientCreatedAt) !==
                        formatDateLabel(msg.clientCreatedAt);
                    const unreadBoundary =
                      initialUnreadCount > 0 &&
                      idx === Math.max(0, messages.length - initialUnreadCount);

                    return (
                      <React.Fragment key={msg.clientMsgId || msg.id}>
                        {showDate && (
                          <div className="flex justify-center py-2">
                            <span
                              className="rounded-full border border-[var(--glass-border)] px-3 py-0.5 text-[10px] font-medium"
                              style={{
                                background: "var(--input-bg)",
                                color: "var(--text-muted)",
                              }}
                            >
                              {formatDateLabel(msg.clientCreatedAt)}
                            </span>
                          </div>
                        )}
                        {unreadBoundary && (
                          <div className="flex items-center gap-2 py-2">
                            <div className="h-px flex-1 bg-[var(--accent-500)]/40" />
                            <span
                              className="text-[10px] font-semibold uppercase tracking-wider"
                              style={{ color: "var(--accent-400)" }}
                            >
                              Unread messages
                            </span>
                            <div className="h-px flex-1 bg-[var(--accent-500)]/40" />
                          </div>
                        )}
                        <MessageBubble
                          message={msg}
                          isOwn={msg.senderId === userId}
                          selectionMode={selectedIds.length > 0}
                          selected={selectedIds.includes(msg.id)}
                          onToggleSelect={handleToggleSelect}
                          onReply={(m) => {
                            setEditingMessage(null);
                            setReplyTo(m);
                          }}
                          onEdit={(m) => {
                            setReplyTo(null);
                            setEditingMessage(m);
                          }}
                          onDelete={(m, scope) => void handleDelete(m, scope)}
                          onForward={(m) => setForwardingMessage(m)}
                          onCopy={(m) => {
                            if (m.body) {
                              void navigator.clipboard.writeText(m.body);
                              toast.success("Copied to clipboard.");
                            }
                          }}
                          onReact={(id, emoji) => void handleReact(id, emoji)}
                          onTogglePin={(m) => void handleTogglePin(m)}
                          onToggleBookmark={(m) => void handleToggleBookmark(m)}
                          onReport={(m) =>
                            setReportTarget({
                              targetType: "message",
                              targetId: m.id,
                              label: "message",
                            })
                          }
                          onRetry={(m) =>
                            void handleSendMessage(m.body ?? "", m.clientMsgId)
                          }
                        />
                      </React.Fragment>
                    );
                  })
                )}
                <AnimatePresence>
                  {isTypingInActive && (
                    <TypingIndicatorBubble
                      key="typing-indicator"
                      senderName={activeConversation.peer?.displayName}
                    />
                  )}
                </AnimatePresence>
                <div ref={timelineEndRef} />
              </div>

              {/* Message Composer */}
              <MessageComposer
                conversationId={activeConversation.id}
                initialDraft={activeConversation.draftText}
                disabled={blockedInActive}
                disabledReason={
                  activeConversation.peer?.isBlockedByMe
                    ? "You blocked this user. Unblock them to continue messaging."
                    : activeConversation.peer?.hasBlockedMe
                      ? "Messaging is unavailable with this user."
                      : undefined
                }
                replyTo={replyTo}
                editingMessage={editingMessage}
                onCancelReply={() => setReplyTo(null)}
                onCancelEdit={() => setEditingMessage(null)}
                onSend={(text) => void handleSendMessage(text)}
                onSaveEdit={(id, text) => void handleSaveEdit(id, text)}
                onDraftChange={(val) => {
                  setConversations((prev) =>
                    prev.map((c) =>
                      c.id === activeConversation.id
                        ? { ...c, draftText: val || null }
                        : c
                    )
                  );
                }}
                onTypingChange={(typing) => {
                  if (socket?.connected && activeId) {
                    socket.emit(
                      typing ? SOCKET_EVENTS.TYPING_START : SOCKET_EVENTS.TYPING_STOP,
                      { conversationId: activeId }
                    );
                  }
                }}
              />
            </>
          )}
        </GlassPanel>

        {/* Right Details Panel */}
        {infoOpen && activeConversation && (
          <GlassPanel className="hidden xl:flex flex-col overflow-hidden xl:col-span-3">
            <ConversationDetailsPanel
              conversation={activeConversation}
              pinnedMessages={pinnedMessages}
              searchQuery={convSearch}
              searchResults={convSearchResults}
              onSearchChange={setConvSearch}
              onClose={() => setInfoOpen(false)}
              onToggleMute={async () => {
                if (!token) return;
                const isMuted =
                  Boolean(activeConversation.mutedUntil) &&
                  new Date(activeConversation.mutedUntil!).getTime() > Date.now();
                const mutedUntil = isMuted
                  ? null
                  : new Date(Date.now() + 365 * 86400_000).toISOString();
                const res = await apiRequest<{ conversation: ConversationSummary }>(
                  `/api/v1/conversations/${activeConversation.id}/preferences`,
                  { method: "PATCH", token, body: { mutedUntil } }
                );
                setConversations((prev) =>
                  prev.map((c) => (c.id === activeConversation.id ? res.conversation : c))
                );
                toast.success(isMuted ? "Unmuted." : "Muted.");
              }}
              onToggleArchive={async () => {
                if (!token) return;
                await apiRequest(
                  `/api/v1/conversations/${activeConversation.id}/preferences`,
                  {
                    method: "PATCH",
                    token,
                    body: { isArchived: !activeConversation.isArchived },
                  }
                );
                toast.success(
                  activeConversation.isArchived ? "Moved to inbox." : "Archived."
                );
                setActiveId(null);
                void loadConversations();
              }}
              onClearHistory={async () => {
                if (!token) return;
                await apiRequest(`/api/v1/conversations/${activeConversation.id}/clear`, {
                  method: "POST",
                  token,
                });
                setMessages([]);
                toast.success("Chat history cleared for you.");
              }}
              onDeleteConversation={async () => {
                if (!token) return;
                await apiRequest(`/api/v1/conversations/${activeConversation.id}`, {
                  method: "DELETE",
                  token,
                });
                setActiveId(null);
                void loadConversations();
                toast.success("Removed from your inbox.");
              }}
              onToggleBlock={async () => {
                if (!token || !activeConversation.peer) return;
                const peerId = activeConversation.peer.id;
                if (activeConversation.peer.isBlockedByMe) {
                  await apiRequest(`/api/v1/blocks/${peerId}`, {
                    method: "DELETE",
                    token,
                  });
                  toast.success("User unblocked.");
                } else {
                  await apiRequest("/api/v1/blocks", {
                    method: "POST",
                    token,
                    body: { blockedId: peerId },
                  });
                  toast.success("User blocked.");
                }
                void loadConversations();
              }}
              onReportUser={() => {
                if (!activeConversation.peer) return;
                setReportTarget({
                  targetType: "user",
                  targetId: activeConversation.peer.id,
                  label: `@${activeConversation.peer.username}`,
                });
              }}
            />
          </GlassPanel>
        )}
      </div>

      {/* Modals */}
      <NewChatModal
        open={newChatOpen}
        token={token}
        onClose={() => setNewChatOpen(false)}
        onStartChat={(peerId) => void handleStartChat(peerId)}
      />
      <ForwardModal
        message={forwardingMessage}
        conversations={conversations}
        onClose={() => setForwardingMessage(null)}
        onConfirm={(ids) => void handleForward(ids)}
      />
      <ReportModal
        target={reportTarget}
        onClose={() => setReportTarget(null)}
        onSubmit={async (payload) => {
          if (!token) return;
          try {
            await apiRequest("/api/v1/reports", {
              method: "POST",
              token,
              body: payload,
            });
            toast.success("Report submitted for review.");
          } catch (err) {
            toast.error(err instanceof Error ? err.message : "Could not submit report.");
          }
        }}
      />
    </div>
  );
}

export default function ChatsPage() {
  return (
    <React.Suspense fallback={<Skeleton className="h-[75vh] w-full" />}>
      <ChatsContent />
    </React.Suspense>
  );
}
