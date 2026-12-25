import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  ChevronLeft,
  Phone,
  RefreshCw,
  Search,
  Send,
  Video,
  WifiOff,
  X,
} from "lucide-react-native";
import { compareMessagesChronologically } from "@nodus/protocol";
import type { MessageRecord } from "@nodus/shared-types";
import { DeliveryTicks } from "@/components/DeliveryTicks";
import { GradientScreen } from "@/components/GradientScreen";
import { TransportPill } from "@/components/TransportPill";
import { useAuth } from "@/context/AuthContext";
import { useMobileCalls } from "@/context/CallContext";
import { useChat } from "@/context/ChatContext";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";
import { loadDraft, saveDraft, searchLocalMessages } from "@/lib/db/sqlite";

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
    getConversationMessages,
    sendMessage,
    retryMessage,
    removeLocalMessage,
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

  const [messages, setMessages] = useState<MessageRecord[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const listRef = useRef<FlatList<MessageRecord>>(null);

  const connectedNearby = discoveredPeers.some((p) => p.connectionState === "connected");
  const activeConv = useMemo(
    () => conversations.find((c) => c.id === id) ?? null,
    [conversations, id]
  );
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
    const loaded = await getConversationMessages(id);
    setMessages(loaded.sort(compareMessagesChronologically));
  }, [id, getConversationMessages]);

  useEffect(() => {
    if (!id) return;
    void reload();
    joinConversation(id);
    markConversationRead(id);

    const unsubscribe = subscribeToConversation(id, (ev) => {
      if (ev.type === "message_upsert") {
        mergeMessage(ev.message);
        if (ev.message.senderId !== user?.id) {
          markConversationRead(id, ev.message.id);
        }
      } else if (ev.type === "message_deleted") {
        if (ev.scope === "me") {
          setMessages((prev) => prev.filter((m) => m.id !== ev.messageId));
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
          prev.map((m) =>
            m.id === ev.messageId ? { ...m, reactions: ev.reactions } : m
          )
        );
      }
    });

    if (user) {
      void loadDraft(user.id, id).then((d) => {
        if (d) setText(d);
      });
    }

    return () => {
      unsubscribe();
      leaveConversation(id);
    };
  }, [
    id,
    user,
    reload,
    joinConversation,
    leaveConversation,
    markConversationRead,
    subscribeToConversation,
    mergeMessage,
  ]);

  const [searchMatches, setSearchMatches] = useState<MessageRecord[] | null>(null);
  useEffect(() => {
    if (!searchOpen || !searchQuery.trim() || !user || !id) {
      setSearchMatches(null);
      return;
    }
    void searchLocalMessages(user.id, searchQuery, id).then(setSearchMatches);
  }, [searchOpen, searchQuery, user, id]);

  const displayedMessages = searchMatches ?? messages;

  const handleChangeText = (value: string) => {
    setText(value);
    if (user && id) void saveDraft(user.id, id, value);
  };

  const handleSend = async () => {
    const trimmed = text.trim();
    if (!trimmed || !id || sending) return;
    setSending(true);
    setText("");
    if (user) void saveDraft(user.id, id, "");
    try {
      const created = await sendMessage(id, trimmed);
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

  const handleMessageOptions = (item: MessageRecord) => {
    if (item.senderId !== user?.id) return;
    if (item.deliveryStatus !== "failed" && item.deliveryStatus !== "waiting_connection") {
      return;
    }
    Alert.alert(
      item.deliveryStatus === "failed" ? "Message failed" : "Pending message",
      item.failureReason ?? "This message has not been confirmed by the server yet.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Retry Now", onPress: () => void retryMessage(item.clientMsgId) },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void removeLocalMessage(item.clientMsgId).then(() => {
              setMessages((prev) => prev.filter((m) => m.clientMsgId !== item.clientMsgId));
            });
          },
        },
      ]
    );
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

  return (
    <GradientScreen>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === "ios" ? "padding" : "height"}
      >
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
        </View>

        {searchOpen && (
          <View
            style={[
              styles.searchBar,
              { borderBottomColor: tokens.glassBorder, backgroundColor: tokens.glassStrong },
            ]}
          >
            <Search size={15} color={tokens.textMuted} />
            <TextInput
              placeholder="Search local messages..."
              placeholderTextColor={tokens.textMuted}
              value={searchQuery}
              onChangeText={setSearchQuery}
              autoFocus
              style={[styles.searchInput, { color: tokens.textPrimary }]}
            />
          </View>
        )}

        {(!socketConnected || pendingOutboxCount > 0) && (
          <Pressable
            onPress={() => void syncNow()}
            style={[styles.syncBanner, { backgroundColor: "rgba(245,158,11,0.16)", borderBottomColor: tokens.glassBorder }]}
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

        <FlatList
          ref={listRef}
          data={displayedMessages}
          keyExtractor={(item) => item.clientMsgId}
          contentContainerStyle={styles.list}
          onContentSizeChange={() => {
            if (!searchOpen) listRef.current?.scrollToEnd({ animated: false });
          }}
          renderItem={({ item }) => {
            const isOwn = item.senderId === user?.id;
            const isRetryable =
              isOwn &&
              (item.deliveryStatus === "failed" ||
                item.deliveryStatus === "waiting_connection");
            return (
              <Pressable
                onPress={isRetryable ? () => handleMessageOptions(item) : undefined}
                onLongPress={isOwn ? () => handleMessageOptions(item) : undefined}
                style={[
                  styles.bubble,
                  isOwn
                    ? {
                        alignSelf: "flex-end",
                        backgroundColor:
                          item.deliveryStatus === "failed" ? "#b91c1c" : tokens.accent.main,
                      }
                    : {
                        alignSelf: "flex-start",
                        backgroundColor: tokens.bubbleIncoming,
                        borderColor: tokens.glassBorder,
                        borderWidth: 1,
                      },
                ]}
              >
                <Text style={[styles.body, { color: isOwn ? "#fff" : tokens.textPrimary }]}>
                  {item.deletedForAllAt ? "This message was deleted." : item.body}
                </Text>
                <View style={styles.metaRow}>
                  {item.deliveryStatus === "failed" && (
                    <Text style={styles.retryTag}>Tap to retry</Text>
                  )}
                  <Text
                    style={[
                      styles.time,
                      { color: isOwn ? "rgba(255,255,255,0.75)" : tokens.textMuted },
                    ]}
                  >
                    {new Date(item.clientCreatedAt).toLocaleTimeString([], {
                      hour: "2-digit",
                      minute: "2-digit",
                    })}
                  </Text>
                  {isOwn && <DeliveryTicks status={item.deliveryStatus} />}
                </View>
              </Pressable>
            );
          }}
        />

        <View
          style={[
            styles.composer,
            { borderTopColor: tokens.glassBorder, backgroundColor: tokens.glassStrong },
          ]}
        >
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
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderBottomWidth: 1,
  },
  searchInput: { flex: 1, fontSize: 14 },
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
  list: { padding: 14, gap: 8 },
  bubble: {
    maxWidth: "82%",
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  body: { fontSize: 15, lineHeight: 21 },
  metaRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 5,
  },
  retryTag: { fontSize: 10, color: "#fecaca", fontWeight: "700" },
  time: { fontSize: 10 },
  composer: {
    flexDirection: "row",
    alignItems: "flex-end",
    gap: 8,
    padding: 10,
    borderTopWidth: 1,
  },
  input: {
    flex: 1,
    maxHeight: 110,
    borderRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 14,
    paddingVertical: 10,
    fontSize: 15,
  },
  sendBtn: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: "center",
    justifyContent: "center",
  },
});
