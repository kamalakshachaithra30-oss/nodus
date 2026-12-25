import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import * as Haptics from "expo-haptics";
import {
  Bookmark,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Copy,
  Forward,
  Info,
  MoreVertical,
  Paperclip,
  Pencil,
  Phone,
  Pin,
  RefreshCw,
  Reply,
  Search,
  Send,
  Smile,
  Trash2,
  Video,
  WifiOff,
  X,
} from "lucide-react-native";
import { compareMessagesChronologically } from "@nodus/protocol";
import type { MessageRecord } from "@nodus/shared-types";
import { GradientScreen } from "@/components/GradientScreen";
import { SwipeableMessageBubble } from "@/components/SwipeableMessageBubble";
import { TransportPill } from "@/components/TransportPill";
import { TypingDotsBubble } from "@/components/TypingDotsBubble";
import { useAuth } from "@/context/AuthContext";
import { useMobileCalls } from "@/context/CallContext";
import { useChat } from "@/context/ChatContext";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";
import { buildTimelineRows, type ChatTimelineRow } from "@/lib/chat-timeline";
import { copyToClipboard } from "@/lib/clipboard";
import { loadDraft, saveDraft } from "@/lib/db/sqlite";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "🙏"];
const QUICK_EMOJIS = [
  "😀", "😂", "😍", "🥰", "😎", "🤔", "😢", "🙏",
  "👍", "👎", "❤️", "🔥", "🎉", "👏", "✨", "💯",
  "🤝", "😊", "🙌", "🥳", "😅", "🤩", "🫶", "🚀",
];

function formatLastSeen(iso?: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const diffSec = Math.floor((Date.now() - date.getTime()) / 1000);
  if (diffSec < 60) return "Last seen just now";
  if (diffSec < 3600) return `Last seen ${Math.floor(diffSec / 60)}m ago`;
  if (diffSec < 86_400) {
    return `Last seen today at ${date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
  }
  return `Last seen ${date.toLocaleDateString([], { month: "short", day: "numeric" })}`;
}

export default function ChatDetailScreen() {
  const { id, title } = useLocalSearchParams<{ id: string; title?: string }>();
  const router = useRouter();
  const { user } = useAuth();
  const {
    conversations,
    typingByConversation,
    getCachedMessagesSync,
    getLocalConversationMessages,
    loadOlderConversationMessages,
    syncConversationMessages,
    searchConversationMessagesRemote,
    sendMessage,
    retryMessage,
    removeLocalMessage,
    reactToMessage,
    editRemoteMessage,
    togglePinMessage,
    toggleBookmarkMessage,
    forwardMessage,
    deleteRemoteMessage,
    updateConversationPrefs,
    refreshDrafts,
    emitTyping,
    markConversationRead,
    joinConversation,
    leaveConversation,
    subscribeToConversation,
    socketConnected,
    pendingOutboxCount,
    syncNow,
  } = useChat();
  const { startCall } = useMobileCalls();
  const { discoveredPeers } = useNearby();
  const { tokens } = useTheme();

  const [messages, setMessages] = useState<MessageRecord[]>(() =>
    id ? getCachedMessagesSync(id).sort(compareMessagesChronologically) : []
  );
  const initialScrolledRef = useRef(false);
  const prevTypingRef = useRef(false);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  // Search with highlighting & Prev/Next navigation
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [activeMatchIdx, setActiveMatchIdx] = useState(0);
  const [searchingRemote, setSearchingRemote] = useState(false);

  // Composer & interactions
  const [replyTo, setReplyTo] = useState<MessageRecord | null>(null);
  const [editingMsg, setEditingMsg] = useState<MessageRecord | null>(null);
  const [selectedMsg, setSelectedMsg] = useState<MessageRecord | null>(null);
  const [infoMsg, setInfoMsg] = useState<MessageRecord | null>(null);
  const [forwardMsg, setForwardMsg] = useState<MessageRecord | null>(null);
  const [forwardTargets, setForwardTargets] = useState<string[]>([]);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);

  // Multi-select mode
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const selectionMode = selectedIds.size > 0;

  // Pagination & scroll-to-latest
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [hasOlder, setHasOlder] = useState(true);
  const [showScrollDown, setShowScrollDown] = useState(false);
  const [newWhileAway, setNewWhileAway] = useState(0);
  const [highlightedMsgId, setHighlightedMsgId] = useState<string | null>(null);

  // One-shot unread divider snapshot captured when opening the conversation
  const [unreadSnapshot, setUnreadSnapshot] = useState<{
    firstMsgId: string | null;
    count: number;
  }>({ firstMsgId: null, count: 0 });
  const unreadCapturedRef = useRef(false);

  const listRef = useRef<FlatList<ChatTimelineRow>>(null);
  const isNearBottomRef = useRef(true);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingActiveRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const highlightTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(null), 2000);
  }, []);

  const flashHighlight = useCallback((msgId: string) => {
    setHighlightedMsgId(msgId);
    if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
    highlightTimerRef.current = setTimeout(() => setHighlightedMsgId(null), 1600);
  }, []);

  const connectedNearby = discoveredPeers.some((p) => p.connectionState === "connected");
  const activeConv = useMemo(
    () => conversations.find((c) => c.id === id) ?? null,
    [conversations, id]
  );
  const isGroup = activeConv?.type === "group" || activeConv?.type === "channel";
  const peerUserId = activeConv?.peer?.id ?? null;
  const displayName = title ?? activeConv?.peer?.displayName ?? activeConv?.title ?? "Conversation";
  const isTyping = Boolean(id && typingByConversation[id]);
  const isPeerOnline = Boolean(activeConv?.peer?.isOnline);
  const statusSubtitle = isTyping
    ? "typing..."
    : isPeerOnline
      ? "Online"
      : formatLastSeen(activeConv?.peer?.lastSeenAt) ??
        (activeConv?.peer?.username ? `@${activeConv.peer.username}` : null);

  // Latest pinned message in timeline
  const pinnedMessage = useMemo(() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i];
      if (m?.isPinned && !m.deletedForAllAt) return m;
    }
    return null;
  }, [messages]);

  const timelineRows = useMemo(
    () =>
      buildTimelineRows(messages, {
        firstUnreadMessageId: unreadSnapshot.firstMsgId,
        unreadCount: unreadSnapshot.count,
      }),
    [messages, unreadSnapshot]
  );

  // In-chat search match indices within `timelineRows`
  const searchMatchIndices = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!searchOpen || !q) return [] as Array<{ rowIndex: number; messageId: string }>;
    const hits: Array<{ rowIndex: number; messageId: string }> = [];
    timelineRows.forEach((row, rowIndex) => {
      if (row.kind === "message" && !row.message.deletedForAllAt) {
        if ((row.message.body ?? "").toLowerCase().includes(q)) {
          hits.push({ rowIndex, messageId: row.message.id });
        }
      }
    });
    return hits;
  }, [searchOpen, searchQuery, timelineRows]);

  const activeSearchMessageId = searchMatchIndices[activeMatchIdx]?.messageId ?? null;

  const scrollToRowIndex = useCallback(
    (index: number) => {
      if (index < 0 || index >= timelineRows.length) return;
      try {
        listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.4 });
      } catch {
        // Fallback when list item isn't measured yet
      }
    },
    [timelineRows.length]
  );

  const jumpToMessageId = useCallback(
    (targetId: string) => {
      const idx = timelineRows.findIndex(
        (r) => r.kind === "message" && (r.message.id === targetId || r.message.clientMsgId === targetId)
      );
      if (idx === -1) {
        showToast("Original message is older — tap 'Load older messages'");
        return;
      }
      scrollToRowIndex(idx);
      flashHighlight(targetId);
    },
    [timelineRows, scrollToRowIndex, flashHighlight, showToast]
  );

  // Reset active match when query changes
  useEffect(() => {
    if (searchMatchIndices.length > 0) {
      const lastIdx = searchMatchIndices.length - 1;
      setActiveMatchIdx(lastIdx);
      scrollToRowIndex(searchMatchIndices[lastIdx]!.rowIndex);
    } else {
      setActiveMatchIdx(0);
    }
  }, [searchQuery, searchOpen]); // eslint-disable-line react-hooks/exhaustive-deps

  const stepSearchMatch = (delta: -1 | 1) => {
    if (searchMatchIndices.length === 0) return;
    const len = searchMatchIndices.length;
    const next = (activeMatchIdx + delta + len) % len;
    setActiveMatchIdx(next);
    scrollToRowIndex(searchMatchIndices[next]!.rowIndex);
  };

  const handleServerSearch = async () => {
    if (!id || !searchQuery.trim() || searchingRemote) return;
    setSearchingRemote(true);
    try {
      const remote = await searchConversationMessagesRemote(id, searchQuery.trim());
      if (remote.length === 0) {
        showToast("No additional matches on server");
        return;
      }
      setMessages((prev) => {
        const map = new Map(prev.map((m) => [m.clientMsgId, m]));
        for (const r of remote) map.set(r.clientMsgId, r);
        return [...map.values()].sort(compareMessagesChronologically);
      });
      showToast(`Loaded ${remote.length} match(es)`);
    } finally {
      setSearchingRemote(false);
    }
  };

  const mergeMessage = useCallback((incoming: MessageRecord) => {
    setMessages((prev) => {
      const idx = prev.findIndex(
        (m) => m.clientMsgId === incoming.clientMsgId || m.id === incoming.id
      );
      let next: MessageRecord[];
      if (idx >= 0) {
        next = [...prev];
        next[idx] = incoming;
      } else {
        next = [...prev, incoming];
      }
      return next.sort(compareMessagesChronologically);
    });
  }, []);

  const reload = useCallback(async () => {
    if (!id) return;
    const cached = await getLocalConversationMessages(id);
    if (cached.length > 0) {
      setMessages(cached.sort(compareMessagesChronologically));
      if (!unreadCapturedRef.current && (activeConv?.unreadCount ?? 0) > 0 && user?.id) {
        unreadCapturedRef.current = true;
        const incoming = cached.filter((m) => m.senderId !== user.id);
        const target = incoming[Math.max(0, incoming.length - (activeConv?.unreadCount ?? 0))];
        if (target) {
          setUnreadSnapshot({ firstMsgId: target.id, count: activeConv?.unreadCount ?? 1 });
        }
      }
    }
    const fresh = await syncConversationMessages(id);
    setMessages(fresh.sort(compareMessagesChronologically));
  }, [id, getLocalConversationMessages, syncConversationMessages, activeConv?.unreadCount, user?.id]);

  useEffect(() => {
    initialScrolledRef.current = false;
  }, [id]);

  // Keep the waving three-dot typing bubble visible if the user is already near the bottom
  // (never hijack scroll when scrolled up reading older messages).
  useEffect(() => {
    const justStarted = isTyping && !prevTypingRef.current;
    prevTypingRef.current = isTyping;
    if (justStarted && isNearBottomRef.current && !searchOpen) {
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 40);
    }
  }, [isTyping, searchOpen]);

  useEffect(() => {
    if (!id) return;
    void reload();
    joinConversation(id);
    markConversationRead(id);

    const unsubscribe = subscribeToConversation(id, (ev) => {
      if (ev.type === "message_upsert") {
        let isBrandNew = false;
        setMessages((prev) => {
          const exists = prev.some(
            (m) => m.clientMsgId === ev.message.clientMsgId || m.id === ev.message.id
          );
          if (!exists) isBrandNew = true;
          const idx = prev.findIndex(
            (m) => m.clientMsgId === ev.message.clientMsgId || m.id === ev.message.id
          );
          const next = idx >= 0 ? [...prev] : [...prev, ev.message];
          if (idx >= 0) next[idx] = ev.message;
          return next.sort(compareMessagesChronologically);
        });
        if (ev.message.senderId !== user?.id) {
          markConversationRead(id, ev.message.id);
        }
        if (isNearBottomRef.current) {
          setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 40);
        } else if (isBrandNew && ev.message.senderId !== user?.id) {
          setNewWhileAway((n) => n + 1);
        }
      } else if (ev.type === "message_deleted") {
        if (ev.scope === "me") {
          setMessages((prev) =>
            prev.filter((m) => m.id !== ev.messageId && m.clientMsgId !== ev.messageId)
          );
        } else {
          const now = new Date().toISOString();
          setMessages((prev) =>
            prev.map((m) =>
              m.id === ev.messageId
                ? { ...m, body: null, deletedForAllAt: now, isPinned: false }
                : m
            )
          );
        }
      } else if (ev.type === "message_reaction") {
        setMessages((prev) =>
          prev.map((m) => (m.id === ev.messageId ? { ...m, reactions: ev.reactions } : m))
        );
      } else if (ev.type === "message_pinned") {
        setMessages((prev) =>
          prev.map((m) => (m.id === ev.messageId ? { ...m, isPinned: ev.isPinned } : m))
        );
      } else if (ev.type === "receipt_update") {
        const idSet = new Set(ev.messageIds);
        setMessages((prev) =>
          prev.map((m) => {
            if (!idSet.has(m.id) && !idSet.has(m.clientMsgId)) return m;
            if (ev.state === "read") return { ...m, deliveryStatus: "read" };
            if (m.deliveryStatus === "read") return m;
            return { ...m, deliveryStatus: "delivered" };
          })
        );
      }
    });

    if (user) {
      void loadDraft(user.id, id).then((d) => {
        if (d) setText(d);
      });
    }

    return () => {
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
      if (highlightTimerRef.current) clearTimeout(highlightTimerRef.current);
      if (typingActiveRef.current) emitTyping(id, false);
      unsubscribe();
      leaveConversation(id);
    };
  }, [
    id,
    user,
    reload,
    joinConversation,
    leaveConversation,
    emitTyping,
    markConversationRead,
    subscribeToConversation,
  ]);

  const handleLoadOlder = useCallback(async () => {
    if (!id || loadingOlder || messages.length === 0) return;
    setLoadingOlder(true);
    try {
      const oldest = messages[0];
      if (!oldest) return;
      const older = await loadOlderConversationMessages(id, oldest.clientCreatedAt);
      if (older.length === 0) {
        setHasOlder(false);
        return;
      }
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.clientMsgId));
        const merged = [...older.filter((m) => !seen.has(m.clientMsgId)), ...prev];
        return merged.sort(compareMessagesChronologically);
      });
    } finally {
      setLoadingOlder(false);
    }
  }, [id, loadingOlder, messages, loadOlderConversationMessages]);

  const handleChangeText = (value: string) => {
    setText(value);
    if (user && id) void saveDraft(user.id, id, value);
    if (!id) return;
    if (value.trim().length > 0 && !typingActiveRef.current) {
      typingActiveRef.current = true;
      emitTyping(id, true);
    }
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    typingStopTimerRef.current = setTimeout(() => {
      if (typingActiveRef.current) {
        typingActiveRef.current = false;
        emitTyping(id, false);
      }
    }, 2500);
  };

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed || !id || sending) return;
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    if (typingActiveRef.current) {
      typingActiveRef.current = false;
      emitTyping(id, false);
    }
    if (editingMsg) {
      const target = editingMsg;
      setSending(true);
      setEditingMsg(null);
      setText("");
      try {
        await editRemoteMessage(id, target.id, trimmed);
      } catch (err) {
        setText(trimmed);
        setEditingMsg(target);
        Alert.alert("Edit failed", err instanceof Error ? err.message : "Could not edit message.");
      } finally {
        setSending(false);
      }
      return;
    }
    const activeReplyId = replyTo?.id ?? null;
    setSending(true);
    setText("");
    setReplyTo(null);
    setEmojiOpen(false);
    if (user) {
      void saveDraft(user.id, id, "").then(() => refreshDrafts());
    }
    try {
      const created = await sendMessage(id, trimmed, activeReplyId);
      mergeMessage(created);
      setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 40);
    } catch (err) {
      setText(trimmed);
      if (user) void saveDraft(user.id, id, trimmed);
      Alert.alert(
        "Could not send message",
        err instanceof Error ? err.message : "An unexpected error prevented sending this message."
      );
    } finally {
      setSending(false);
    }
  };

  const handleCall = (kind: "audio" | "video") => {
    if (!id || !peerUserId) {
      Alert.alert("Unavailable", "Direct call participant could not be resolved.");
      return;
    }
    void startCall({
      conversationId: id,
      peerUserId,
      peerName: displayName,
      mediaKind: kind,
    });
  };

  const toggleSelect = useCallback((msg: MessageRecord) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(msg.id)) next.delete(msg.id);
      else next.add(msg.id);
      return next;
    });
  }, []);

  const handleBubblePress = useCallback(
    (msg: MessageRecord) => {
      if (selectionMode) {
        toggleSelect(msg);
        return;
      }
      if (
        msg.senderId === user?.id &&
        (msg.deliveryStatus === "failed" || msg.deliveryStatus === "waiting_connection")
      ) {
        setSelectedMsg(msg);
      }
    },
    [selectionMode, toggleSelect, user?.id]
  );

  const handleBubbleLongPress = useCallback(
    (msg: MessageRecord) => {
      if (selectionMode) {
        toggleSelect(msg);
        return;
      }
      setSelectedMsg(msg);
    },
    [selectionMode, toggleSelect]
  );

  const handleSwipeReply = useCallback((msg: MessageRecord) => {
    setEditingMsg(null);
    setReplyTo(msg);
  }, []);

  const handleCopyText = useCallback(
    async (txt: string) => {
      const mode = await copyToClipboard(txt);
      if (mode === "clipboard") {
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success).catch(() => {});
        showToast("Copied to clipboard");
      } else if (mode === "shared") {
        showToast("Opened share sheet");
      }
    },
    [showToast]
  );

  const handleCopySelected = async () => {
    const selectedTexts = messages
      .filter((m) => selectedIds.has(m.id) && !m.deletedForAllAt && m.body)
      .map((m) => m.body!)
      .join("\n");
    if (!selectedTexts) return;
    await handleCopyText(selectedTexts);
    setSelectedIds(new Set());
  };

  const handleDeleteSelectedForMe = () => {
    const ids = [...selectedIds];
    Alert.alert(
      `Delete ${ids.length} message(s) for you?`,
      "They will only be removed from your device.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete for me",
          style: "destructive",
          onPress: () => {
            if (id) {
              for (const mid of ids) {
                void deleteRemoteMessage(id, mid, "me");
              }
            }
            setSelectedIds(new Set());
          },
        },
      ]
    );
  };

  const handleConfirmDelete = (target: MessageRecord, scope: "me" | "everyone") => {
    Alert.alert(
      scope === "everyone" ? "Delete for everyone?" : "Delete for you?",
      scope === "everyone"
        ? "This message will be replaced with a deletion placeholder for all participants."
        : "This message will only be removed from your device.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            if (id) void deleteRemoteMessage(id, target.id, scope);
          },
        },
      ]
    );
  };

  const handleReactionPress = useCallback(
    (msgId: string, emoji: string) => {
      if (id) void reactToMessage(id, msgId, emoji);
    },
    [id, reactToMessage]
  );

  const selectedIsOwn = Boolean(selectedMsg && selectedMsg.senderId === user?.id);

  const renderTimelineItem = useCallback(
    ({ item }: { item: ChatTimelineRow }) => {
      if (item.kind === "date") {
        return (
          <View style={styles.datePillWrap}>
            <View
              style={[
                styles.datePill,
                { backgroundColor: tokens.glassStrong, borderColor: tokens.glassBorder },
              ]}
            >
              <Text style={[styles.datePillText, { color: tokens.textSecondary }]}>
                {item.label}
              </Text>
            </View>
          </View>
        );
      }
      if (item.kind === "unread_divider") {
        return (
          <View style={styles.unreadDividerWrap}>
            <View style={[styles.unreadDividerLine, { backgroundColor: tokens.accent.main }]} />
            <Text style={[styles.unreadDividerText, { color: tokens.accent.main }]}>
              {item.count === 1 ? "1 unread message" : `${item.count} unread messages`}
            </Text>
            <View style={[styles.unreadDividerLine, { backgroundColor: tokens.accent.main }]} />
          </View>
        );
      }
      const msg = item.message;
      return (
        <SwipeableMessageBubble
          message={msg}
          isOwn={msg.senderId === user?.id}
          isGroup={isGroup}
          senderLabel={
            isGroup && msg.senderId !== user?.id
              ? msg.replyPreview?.senderName ?? "Member"
              : null
          }
          isGroupedWithPrev={item.isGroupedWithPrev}
          isGroupedWithNext={item.isGroupedWithNext}
          isHighlighted={highlightedMsgId === msg.id || highlightedMsgId === msg.clientMsgId}
          isSelected={selectedIds.has(msg.id)}
          selectionMode={selectionMode}
          searchQuery={searchOpen ? searchQuery : ""}
          isActiveSearchMatch={activeSearchMessageId === msg.id}
          tokens={tokens}
          onSwipeReply={handleSwipeReply}
          onPress={handleBubblePress}
          onLongPress={handleBubbleLongPress}
          onPressReplyPreview={jumpToMessageId}
          onPressReaction={handleReactionPress}
        />
      );
    },
    [
      tokens,
      user?.id,
      isGroup,
      highlightedMsgId,
      selectedIds,
      selectionMode,
      searchOpen,
      searchQuery,
      activeSearchMessageId,
      handleSwipeReply,
      handleBubblePress,
      handleBubbleLongPress,
      jumpToMessageId,
      handleReactionPress,
    ]
  );

  return (
    <GradientScreen>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
        {/* Header or Multi-Select Toolbar */}
        {selectionMode ? (
          <View
            style={[
              styles.header,
              { borderBottomColor: tokens.glassBorder, backgroundColor: tokens.glassStrong },
            ]}
          >
            <Pressable onPress={() => setSelectedIds(new Set())} style={styles.iconBtn}>
              <X size={20} color={tokens.textPrimary} />
            </Pressable>
            <Text style={[styles.headerTitle, { color: tokens.textPrimary, flex: 1 }]}>
              {selectedIds.size} selected
            </Text>
            <Pressable onPress={() => void handleCopySelected()} style={styles.iconBtn} hitSlop={6}>
              <Copy size={18} color={tokens.accent.main} />
            </Pressable>
            <Pressable onPress={handleDeleteSelectedForMe} style={styles.iconBtn} hitSlop={6}>
              <Trash2 size={18} color={tokens.danger} />
            </Pressable>
          </View>
        ) : (
          <View
            style={[
              styles.header,
              { borderBottomColor: tokens.glassBorder, backgroundColor: tokens.glassStrong },
            ]}
          >
            <Pressable onPress={() => router.back()} style={styles.iconBtn}>
              <ChevronLeft size={22} color={tokens.textPrimary} />
            </Pressable>
            <View style={styles.headerMeta}>
              <Text style={[styles.headerTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                {displayName}
              </Text>
              {statusSubtitle && (
                <View style={styles.headerStatusRow}>
                  {isPeerOnline && !isTyping && <View style={styles.headerOnlineDot} />}
                  <Text
                    style={[
                      styles.headerStatus,
                      {
                        color: isTyping
                          ? tokens.accent.main
                          : isPeerOnline
                            ? "#22c55e"
                            : tokens.textMuted,
                      },
                    ]}
                    numberOfLines={1}
                  >
                    {statusSubtitle}
                  </Text>
                </View>
              )}
            </View>
            {peerUserId && (
              <>
                <Pressable onPress={() => handleCall("audio")} style={styles.iconBtn} hitSlop={6}>
                  <Phone size={18} color={tokens.accent.main} />
                </Pressable>
                <Pressable onPress={() => handleCall("video")} style={styles.iconBtn} hitSlop={6}>
                  <Video size={19} color={tokens.accent.main} />
                </Pressable>
              </>
            )}
            <Pressable
              onPress={() => {
                setSearchOpen((v) => !v);
                setSearchQuery("");
                setActiveMatchIdx(0);
              }}
              style={styles.iconBtn}
              hitSlop={6}
            >
              {searchOpen ? (
                <X size={18} color={tokens.textPrimary} />
              ) : (
                <Search size={18} color={tokens.textSecondary} />
              )}
            </Pressable>
            <TransportPill
              mode={connectedNearby ? "nearby" : socketConnected ? "cloud" : "offline"}
              label={connectedNearby ? "Nearby" : socketConnected ? "Cloud" : "Offline"}
            />
            <Pressable onPress={() => setChatMenuOpen(true)} style={styles.iconBtn} hitSlop={6}>
              <MoreVertical size={18} color={tokens.textSecondary} />
            </Pressable>
          </View>
        )}

        {/* In-chat Search Bar with Prev/Next & Server History Search */}
        {searchOpen && (
          <View
            style={[
              styles.searchBar,
              { borderBottomColor: tokens.glassBorder, backgroundColor: tokens.glassStrong },
            ]}
          >
            <Search size={15} color={tokens.textMuted} />
            <TextInput
              placeholder="Search in conversation..."
              placeholderTextColor={tokens.textMuted}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoFocus
              returnKeyType="search"
              onSubmitEditing={() => void handleServerSearch()}
              style={[styles.searchInput, { color: tokens.textPrimary }]}
            />
            {searchQuery.trim().length > 0 && (
              <>
                <Text style={[styles.matchCount, { color: tokens.textMuted }]}>
                  {searchMatchIndices.length > 0
                    ? `${activeMatchIdx + 1}/${searchMatchIndices.length}`
                    : "0/0"}
                </Text>
                <Pressable onPress={() => stepSearchMatch(-1)} hitSlop={6} style={styles.iconBtn}>
                  <ChevronUp size={16} color={tokens.textPrimary} />
                </Pressable>
                <Pressable onPress={() => stepSearchMatch(1)} hitSlop={6} style={styles.iconBtn}>
                  <ChevronDown size={16} color={tokens.textPrimary} />
                </Pressable>
                <Pressable onPress={() => void handleServerSearch()} hitSlop={6}>
                  <Text style={[styles.serverSearchBtn, { color: tokens.accent.main }]}>
                    {searchingRemote ? "..." : "Server"}
                  </Text>
                </Pressable>
              </>
            )}
          </View>
        )}

        {/* Pinned Message Banner */}
        {pinnedMessage && !searchOpen && (
          <View
            style={[
              styles.pinnedBanner,
              { borderBottomColor: tokens.glassBorder, backgroundColor: tokens.glassStrong },
            ]}
          >
            <Pin size={14} color={tokens.accent.main} />
            <Pressable
              style={{ flex: 1 }}
              onPress={() => jumpToMessageId(pinnedMessage.id)}
            >
              <Text style={[styles.pinnedLabel, { color: tokens.accent.main }]}>
                Pinned message
              </Text>
              <Text style={[styles.pinnedPreview, { color: tokens.textSecondary }]} numberOfLines={1}>
                {pinnedMessage.body ?? "Message"}
              </Text>
            </Pressable>
            <Pressable
              onPress={() => {
                if (id) void togglePinMessage(id, pinnedMessage.id, false).catch(() => {});
              }}
              hitSlop={8}
            >
              <X size={15} color={tokens.textMuted} />
            </Pressable>
          </View>
        )}

        {/* Offline / Pending Outbox Sync Banner */}
        {(!socketConnected || pendingOutboxCount > 0) && (
          <Pressable
            onPress={() => void syncNow()}
            style={[
              styles.syncBanner,
              { backgroundColor: "rgba(245,158,11,0.16)", borderBottomColor: tokens.glassBorder },
            ]}
          >
            {socketConnected ? (
              <RefreshCw size={13} color="#fbbf24" />
            ) : (
              <WifiOff size={13} color="#fbbf24" />
            )}
            <Text style={styles.syncBannerText}>
              {!socketConnected
                ? `Offline mode · Messages saved locally${pendingOutboxCount > 0 ? ` (${pendingOutboxCount} queued)` : ""}`
                : `${pendingOutboxCount} pending message(s) — tap to sync now`}
            </Text>
          </Pressable>
        )}

        {/* Virtualized Timeline */}
        <View style={styles.flex}>
          <FlatList
            ref={listRef}
            data={timelineRows}
            keyExtractor={(item) => item.key}
            renderItem={renderTimelineItem}
            contentContainerStyle={[styles.list, styles.listGrow]}
            initialNumToRender={20}
            maxToRenderPerBatch={15}
            windowSize={11}
            removeClippedSubviews={Platform.OS === "android"}
            maintainVisibleContentPosition={{ minIndexForVisible: 0 }}
            onContentSizeChange={() => {
              if (!initialScrolledRef.current && timelineRows.length > 0 && !searchOpen) {
                initialScrolledRef.current = true;
                listRef.current?.scrollToEnd({ animated: false });
              }
            }}
            onScrollToIndexFailed={({ index }) => {
              listRef.current?.scrollToOffset({ offset: Math.max(0, index * 64), animated: true });
            }}
            onScroll={(e) => {
              const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
              const nearBottom =
                layoutMeasurement.height + contentOffset.y >= contentSize.height - 96;
              isNearBottomRef.current = nearBottom;
              setShowScrollDown(!nearBottom && timelineRows.length > 10);
              if (nearBottom) setNewWhileAway(0);
            }}
            scrollEventThrottle={100}
            ListHeaderComponent={
              !searchOpen && hasOlder && messages.length >= 50 ? (
                <Pressable
                  onPress={() => void handleLoadOlder()}
                  disabled={loadingOlder}
                  style={[
                    styles.loadOlderBtn,
                    { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder },
                  ]}
                >
                  <Text style={[styles.loadOlderText, { color: tokens.accent.main }]}>
                    {loadingOlder ? "Loading..." : "Load older messages"}
                  </Text>
                </Pressable>
              ) : null
            }
            ListFooterComponent={isTyping && !searchOpen ? <TypingDotsBubble /> : null}
          />

          {toastMsg && (
            <View style={styles.toastPill}>
              <Text style={styles.toastText}>{toastMsg}</Text>
            </View>
          )}

          {showScrollDown && !searchOpen && (
            <Pressable
              onPress={() => {
                setNewWhileAway(0);
                listRef.current?.scrollToEnd({ animated: true });
              }}
              style={[
                styles.scrollFab,
                { backgroundColor: tokens.glassStrong, borderColor: tokens.glassBorder },
              ]}
              hitSlop={8}
            >
              {newWhileAway > 0 && (
                <View style={[styles.scrollBadge, { backgroundColor: tokens.accent.main }]}>
                  <Text style={styles.scrollBadgeText}>
                    {newWhileAway > 99 ? "99+" : newWhileAway}
                  </Text>
                </View>
              )}
              <ChevronDown size={18} color={tokens.textPrimary} />
            </Pressable>
          )}
        </View>

        {/* Quick Emoji Tray */}
        {emojiOpen && (
          <View
            style={[
              styles.emojiTray,
              { backgroundColor: tokens.glassStrong, borderTopColor: tokens.glassBorder },
            ]}
          >
            {QUICK_EMOJIS.map((em) => (
              <Pressable
                key={em}
                onPress={() => handleChangeText(`${text}${em}`)}
                style={styles.emojiCell}
              >
                <Text style={{ fontSize: 22 }}>{em}</Text>
              </Pressable>
            ))}
          </View>
        )}

        {/* Reply / Edit Preview Bar */}
        {(replyTo || editingMsg) && (
          <View
            style={[
              styles.replyBar,
              { backgroundColor: tokens.glassStrong, borderTopColor: tokens.glassBorder },
            ]}
          >
            <View style={[styles.replyBarAccent, { backgroundColor: tokens.accent.main }]} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.replyAuthor, { color: tokens.accent.main }]}>
                {editingMsg
                  ? "Editing message"
                  : `Replying to ${replyTo!.senderId === user?.id ? "yourself" : displayName}`}
              </Text>
              <Text style={[styles.replyText, { color: tokens.textSecondary }]} numberOfLines={1}>
                {(editingMsg?.body ?? replyTo?.body) ?? "Message"}
              </Text>
            </View>
            <Pressable
              onPress={() => {
                setReplyTo(null);
                setEditingMsg(null);
              }}
              style={styles.iconBtn}
            >
              <X size={16} color={tokens.textMuted} />
            </Pressable>
          </View>
        )}

        {/* Composer */}
        <View
          style={[
            styles.composer,
            { borderTopColor: tokens.glassBorder, backgroundColor: tokens.glassStrong },
          ]}
        >
          <Pressable
            onPress={() => setEmojiOpen((v) => !v)}
            style={styles.composerIconBtn}
            hitSlop={6}
            accessibilityLabel="Toggle emoji tray"
          >
            <Smile size={20} color={emojiOpen ? tokens.accent.main : tokens.textSecondary} />
          </Pressable>
          <TextInput
            placeholder="Message (works offline & nearby)..."
            placeholderTextColor={tokens.textMuted}
            value={text}
            onChangeText={handleChangeText}
            multiline
            style={[
              styles.input,
              {
                color: tokens.textPrimary,
                backgroundColor: tokens.inputBg,
                borderColor: tokens.glassBorder,
              },
            ]}
          />
          <Pressable
            onPress={() =>
              Alert.alert(
                "Attachments",
                "File/media picker upload is scheduled in a later phase — text, emoji, replies, and offline queue are live."
              )
            }
            style={styles.composerIconBtn}
            hitSlop={6}
            accessibilityLabel="Attachments"
          >
            <Paperclip size={19} color={tokens.textSecondary} />
          </Pressable>
          <Pressable
            onPress={() => void handleSend()}
            disabled={!text.trim() || sending}
            style={[
              styles.sendBtn,
              { backgroundColor: tokens.accent.main, opacity: text.trim() ? 1 : 0.45 },
            ]}
          >
            <Send size={18} color="#fff" />
          </Pressable>
        </View>
      </KeyboardAvoidingView>

      {/* Message Actions Modal */}
      <Modal
        visible={Boolean(selectedMsg)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedMsg(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setSelectedMsg(null)}>
          <View
            style={[
              styles.actionSheet,
              {
                backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff",
                borderColor: tokens.glassBorder,
              },
            ]}
          >
            {selectedMsg && !selectedMsg.deletedForAllAt && (
              <View style={styles.quickReactBar}>
                {QUICK_REACTIONS.map((emoji) => (
                  <Pressable
                    key={emoji}
                    onPress={() => {
                      if (id) void reactToMessage(id, selectedMsg.id, emoji);
                      setSelectedMsg(null);
                    }}
                    style={[styles.quickReactBtn, { backgroundColor: tokens.inputBg }]}
                  >
                    <Text style={{ fontSize: 22 }}>{emoji}</Text>
                  </Pressable>
                ))}
              </View>
            )}

            {selectedMsg && !selectedMsg.deletedForAllAt && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  setEditingMsg(null);
                  setReplyTo(selectedMsg);
                  setSelectedMsg(null);
                }}
              >
                <Reply size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>Reply</Text>
              </Pressable>
            )}

            {selectedMsg?.body && !selectedMsg.deletedForAllAt && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  const body = selectedMsg.body ?? "";
                  setSelectedMsg(null);
                  void handleCopyText(body);
                }}
              >
                <Copy size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>Copy</Text>
              </Pressable>
            )}

            {selectedMsg && !selectedMsg.deletedForAllAt && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  const target = selectedMsg;
                  setSelectedMsg(null);
                  setForwardTargets([]);
                  setForwardMsg(target);
                }}
              >
                <Forward size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>Forward</Text>
              </Pressable>
            )}

            {selectedMsg && selectedIsOwn && !selectedMsg.deletedForAllAt && selectedMsg.body && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  setReplyTo(null);
                  setEditingMsg(selectedMsg);
                  setText(selectedMsg.body ?? "");
                  setSelectedMsg(null);
                }}
              >
                <Pencil size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>Edit</Text>
              </Pressable>
            )}

            {selectedMsg && !selectedMsg.deletedForAllAt && id && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  const target = selectedMsg;
                  setSelectedMsg(null);
                  void togglePinMessage(id, target.id, !target.isPinned)
                    .then(() => showToast(target.isPinned ? "Message unpinned" : "Message pinned"))
                    .catch(() => Alert.alert("Permission denied", "Could not change pin state."));
                }}
              >
                <Pin size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                  {selectedMsg.isPinned ? "Unpin message" : "Pin message"}
                </Text>
              </Pressable>
            )}

            {selectedMsg && !selectedMsg.deletedForAllAt && id && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  const target = selectedMsg;
                  setSelectedMsg(null);
                  void toggleBookmarkMessage(id, target.id, !target.isBookmarked)
                    .then(() => showToast(target.isBookmarked ? "Bookmark removed" : "Saved to bookmarks"))
                    .catch(() => {});
                }}
              >
                <Bookmark size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                  {selectedMsg.isBookmarked ? "Remove bookmark" : "Bookmark"}
                </Text>
              </Pressable>
            )}

            {selectedMsg && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  const target = selectedMsg;
                  setSelectedMsg(null);
                  setSelectedIds(new Set([target.id]));
                }}
              >
                <CheckSquare size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>Select</Text>
              </Pressable>
            )}

            {selectedMsg && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  const target = selectedMsg;
                  setSelectedMsg(null);
                  setInfoMsg(target);
                }}
              >
                <Info size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>Message info</Text>
              </Pressable>
            )}

            {selectedMsg &&
              selectedIsOwn &&
              (selectedMsg.deliveryStatus === "failed" ||
                selectedMsg.deliveryStatus === "waiting_connection") && (
                <Pressable
                  style={styles.sheetRow}
                  onPress={() => {
                    void retryMessage(selectedMsg.clientMsgId);
                    setSelectedMsg(null);
                  }}
                >
                  <RefreshCw size={18} color={tokens.accent.main} />
                  <Text style={[styles.sheetText, { color: tokens.accent.main }]}>Retry sending</Text>
                </Pressable>
              )}

            {selectedMsg && id && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  const target = selectedMsg;
                  setSelectedMsg(null);
                  if (
                    target.deliveryStatus === "failed" ||
                    target.deliveryStatus === "waiting_connection"
                  ) {
                    void removeLocalMessage(target.clientMsgId).then(() =>
                      setMessages((prev) =>
                        prev.filter((m) => m.clientMsgId !== target.clientMsgId)
                      )
                    );
                  } else {
                    handleConfirmDelete(target, "me");
                  }
                }}
              >
                <Trash2 size={18} color={tokens.textSecondary} />
                <Text style={[styles.sheetText, { color: tokens.textSecondary }]}>Delete for me</Text>
              </Pressable>
            )}

            {selectedMsg && selectedIsOwn && !selectedMsg.deletedForAllAt && id && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  const target = selectedMsg;
                  setSelectedMsg(null);
                  handleConfirmDelete(target, "everyone");
                }}
              >
                <Trash2 size={18} color={tokens.danger} />
                <Text style={[styles.sheetText, { color: tokens.danger }]}>Delete for everyone</Text>
              </Pressable>
            )}
          </View>
        </Pressable>
      </Modal>

      {/* Forward Message Modal */}
      <Modal
        visible={Boolean(forwardMsg)}
        transparent
        animationType="slide"
        onRequestClose={() => setForwardMsg(null)}
      >
        <View style={styles.modalBackdrop}>
          <View
            style={[
              styles.actionSheet,
              {
                backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff",
                borderColor: tokens.glassBorder,
                maxHeight: "75%",
              },
            ]}
          >
            <View style={styles.modalHeaderRow}>
              <Text style={[styles.sheetTitle, { color: tokens.textPrimary }]}>Forward to...</Text>
              <Pressable onPress={() => setForwardMsg(null)}>
                <X size={20} color={tokens.textMuted} />
              </Pressable>
            </View>
            <FlatList
              data={conversations.filter((c) => c.id !== id)}
              keyExtractor={(c) => c.id}
              renderItem={({ item }) => {
                const picked = forwardTargets.includes(item.id);
                return (
                  <Pressable
                    onPress={() =>
                      setForwardTargets((prev) =>
                        picked ? prev.filter((x) => x !== item.id) : [...prev, item.id]
                      )
                    }
                    style={styles.sheetRow}
                  >
                    <View
                      style={[
                        styles.fwdCheck,
                        {
                          backgroundColor: picked ? tokens.accent.main : "transparent",
                          borderColor: picked ? tokens.accent.main : tokens.textMuted,
                        },
                      ]}
                    />
                    <Text style={[styles.sheetText, { color: tokens.textPrimary, flex: 1 }]} numberOfLines={1}>
                      {item.peer?.displayName ?? item.title ?? "Conversation"}
                    </Text>
                  </Pressable>
                );
              }}
            />
            <Pressable
              disabled={forwardTargets.length === 0}
              onPress={() => {
                if (!forwardMsg) return;
                const msgId = forwardMsg.id;
                const targets = [...forwardTargets];
                setForwardMsg(null);
                setForwardTargets([]);
                void forwardMessage(msgId, targets)
                  .then(() => showToast(`Forwarded to ${targets.length} chat(s)`))
                  .catch(() => Alert.alert("Forward failed", "Connect to internet to forward messages."));
              }}
              style={[
                styles.fwdBtn,
                { backgroundColor: tokens.accent.main, opacity: forwardTargets.length ? 1 : 0.45 },
              ]}
            >
              <Text style={styles.fwdBtnText}>Forward ({forwardTargets.length})</Text>
            </Pressable>
          </View>
        </View>
      </Modal>

      {/* Message Info Modal */}
      <Modal
        visible={Boolean(infoMsg)}
        transparent
        animationType="fade"
        onRequestClose={() => setInfoMsg(null)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setInfoMsg(null)}>
          <View
            style={[
              styles.actionSheet,
              {
                backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff",
                borderColor: tokens.glassBorder,
              },
            ]}
          >
            <Text style={[styles.sheetTitle, { color: tokens.textPrimary }]}>Message Info</Text>
            {infoMsg && (
              <View style={{ gap: 6, paddingHorizontal: 8 }}>
                <Text style={[styles.infoLine, { color: tokens.textSecondary }]}>
                  Status: {infoMsg.deliveryStatus}
                </Text>
                <Text style={[styles.infoLine, { color: tokens.textSecondary }]}>
                  Transport: {infoMsg.originTransport}
                </Text>
                <Text style={[styles.infoLine, { color: tokens.textSecondary }]}>
                  Sent: {new Date(infoMsg.clientCreatedAt).toLocaleString()}
                </Text>
                {infoMsg.editedAt && (
                  <Text style={[styles.infoLine, { color: tokens.textSecondary }]}>
                    Edited: {new Date(infoMsg.editedAt).toLocaleString()}
                  </Text>
                )}
                <Text style={[styles.infoMono, { color: tokens.textMuted }]}>
                  ID: {infoMsg.id}
                </Text>
              </View>
            )}
          </View>
        </Pressable>
      </Modal>

      {/* Conversation Options Modal */}
      <Modal
        visible={chatMenuOpen}
        transparent
        animationType="fade"
        onRequestClose={() => setChatMenuOpen(false)}
      >
        <Pressable style={styles.modalBackdrop} onPress={() => setChatMenuOpen(false)}>
          <View
            style={[
              styles.actionSheet,
              {
                backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff",
                borderColor: tokens.glassBorder,
              },
            ]}
          >
            <Pressable
              style={styles.sheetRow}
              onPress={() => {
                setChatMenuOpen(false);
                if (!id) return;
                void updateConversationPrefs(id, { isPinned: !activeConv?.isPinned }).catch(() => {});
              }}
            >
              <Pin size={18} color={tokens.textPrimary} />
              <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                {activeConv?.isPinned ? "Unpin chat" : "Pin chat"}
              </Text>
            </Pressable>
            <Pressable
              style={styles.sheetRow}
              onPress={() => {
                setChatMenuOpen(false);
                if (!id) return;
                const isMuted = Boolean(
                  activeConv?.mutedUntil && new Date(activeConv.mutedUntil).getTime() > Date.now()
                );
                const mutedUntil = isMuted
                  ? null
                  : new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
                void updateConversationPrefs(id, { mutedUntil }).catch(() => {});
              }}
            >
              <WifiOff size={18} color={tokens.textPrimary} />
              <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                {activeConv?.mutedUntil && new Date(activeConv.mutedUntil).getTime() > Date.now()
                  ? "Unmute notifications"
                  : "Mute for 8 hours"}
              </Text>
            </Pressable>
            <Pressable
              style={styles.sheetRow}
              onPress={() => {
                setChatMenuOpen(false);
                router.push("/bookmarks");
              }}
            >
              <Bookmark size={18} color={tokens.accent.main} />
              <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>Saved Messages</Text>
            </Pressable>
            <Pressable
              style={styles.sheetRow}
              onPress={() => {
                setChatMenuOpen(false);
                if (!id) return;
                void updateConversationPrefs(id, { isArchived: !activeConv?.isArchived })
                  .then(() => router.back())
                  .catch(() => {});
              }}
            >
              <Trash2 size={18} color={tokens.warning} />
              <Text style={[styles.sheetText, { color: tokens.warning }]}>
                {activeConv?.isArchived ? "Unarchive chat" : "Archive chat"}
              </Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 10,
    borderBottomWidth: 1,
  },
  iconBtn: { padding: 5 },
  headerMeta: { flex: 1, gap: 1 },
  headerTitle: { fontSize: 16, fontWeight: "700" },
  headerStatusRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  headerOnlineDot: { width: 7, height: 7, borderRadius: 3.5, backgroundColor: "#22c55e" },
  headerStatus: { fontSize: 11, fontWeight: "600" },
  searchBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderBottomWidth: 1,
  },
  searchInput: { flex: 1, fontSize: 14, paddingVertical: 4 },
  matchCount: { fontSize: 11, fontWeight: "700" },
  serverSearchBtn: { fontSize: 12, fontWeight: "700", paddingHorizontal: 4 },
  pinnedBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  pinnedLabel: { fontSize: 11, fontWeight: "800" },
  pinnedPreview: { fontSize: 12 },
  syncBanner: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderBottomWidth: 1,
  },
  syncBannerText: { color: "#fde68a", fontSize: 11, fontWeight: "600" },
  list: { paddingVertical: 12, gap: 1 },
  listGrow: { flexGrow: 1, justifyContent: "flex-end" },
  datePillWrap: { alignItems: "center", marginVertical: 10 },
  datePill: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 4 },
  datePillText: { fontSize: 11, fontWeight: "700" },
  unreadDividerWrap: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    marginVertical: 10,
    paddingHorizontal: 14,
  },
  unreadDividerLine: { flex: 1, height: StyleSheet.hairlineWidth, opacity: 0.6 },
  unreadDividerText: { fontSize: 11, fontWeight: "800" },
  loadOlderBtn: {
    alignSelf: "center",
    borderRadius: 999,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 6,
    marginBottom: 8,
  },
  loadOlderText: { fontSize: 12, fontWeight: "700" },
  toastPill: {
    position: "absolute",
    alignSelf: "center",
    bottom: 16,
    borderRadius: 999,
    backgroundColor: "rgba(15,23,42,0.92)",
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  toastText: { color: "#f8fafc", fontSize: 12, fontWeight: "700" },
  scrollFab: {
    position: "absolute",
    right: 14,
    bottom: 14,
    width: 40,
    height: 40,
    borderRadius: 20,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  scrollBadge: {
    position: "absolute",
    top: -6,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 4,
  },
  scrollBadgeText: { color: "#fff", fontSize: 10, fontWeight: "800" },
  emojiTray: {
    flexDirection: "row",
    flexWrap: "wrap",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
  emojiCell: { width: "12.5%", alignItems: "center", paddingVertical: 5 },
  replyBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
  replyBarAccent: { width: 3, height: 32, borderRadius: 2 },
  replyAuthor: { fontSize: 11, fontWeight: "700" },
  replyText: { fontSize: 12 },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 6,
    paddingHorizontal: 8,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
  composerIconBtn: { width: 34, height: 40, alignItems: "center", justifyContent: "center" },
  input: {
    flex: 1,
    maxHeight: 116,
    borderRadius: 20,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 9,
    fontSize: 15,
  },
  sendBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
    padding: 16,
  },
  actionSheet: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 14,
    gap: 4,
  },
  modalHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 8,
    paddingBottom: 6,
  },
  sheetTitle: { fontSize: 16, fontWeight: "800" },
  quickReactBar: {
    flexDirection: "row",
    justifyContent: "space-around",
    paddingBottom: 8,
  },
  quickReactBtn: {
    width: 44,
    height: 44,
    borderRadius: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  sheetRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 11,
    paddingHorizontal: 8,
  },
  sheetText: { fontSize: 15, fontWeight: "600" },
  fwdCheck: { width: 18, height: 18, borderRadius: 9, borderWidth: 2 },
  fwdBtn: { borderRadius: 12, paddingVertical: 12, alignItems: "center", marginTop: 8 },
  fwdBtnText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  infoLine: { fontSize: 13 },
  infoMono: { fontSize: 11, fontFamily: "monospace", marginTop: 4 },
});
