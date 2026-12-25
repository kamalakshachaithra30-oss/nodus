import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useLocalSearchParams, useRouter } from "expo-router";
import {
  Bookmark,
  ChevronLeft,
  MoreVertical,
  Pencil,
  Phone,
  Pin,
  RefreshCw,
  Reply,
  Search,
  Send,
  Share2,
  Trash2,
  Video,
  WifiOff,
  X,
} from "lucide-react-native";
import { compareMessagesChronologically } from "@nodus/protocol";
import type { MessageRecord } from "@nodus/shared-types";
import { DeliveryTicks } from "@/components/DeliveryTicks";
import { GradientScreen } from "@/components/GradientScreen";
import { TransportPill } from "@/components/TransportPill";
import { TypingDotsBubble } from "@/components/TypingDotsBubble";
import { useAuth } from "@/context/AuthContext";
import { useMobileCalls } from "@/context/CallContext";
import { useChat } from "@/context/ChatContext";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";
import { loadDraft, saveDraft, searchLocalMessages } from "@/lib/db/sqlite";

const QUICK_REACTIONS = ["👍", "❤️", "😂", "😮", "🙏"];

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
    syncConversationMessages,
    sendMessage,
    retryMessage,
    removeLocalMessage,
    reactToMessage,
    editRemoteMessage,
    togglePinMessage,
    toggleBookmarkMessage,
    deleteRemoteMessage,
    updateConversationPrefs,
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
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [replyTo, setReplyTo] = useState<MessageRecord | null>(null);
  const [editingMsg, setEditingMsg] = useState<MessageRecord | null>(null);
  const [selectedMsg, setSelectedMsg] = useState<MessageRecord | null>(null);
  const [chatMenuOpen, setChatMenuOpen] = useState(false);
  const listRef = useRef<FlatList<MessageRecord>>(null);
  const isNearBottomRef = useRef(true);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const typingActiveRef = useRef(false);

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
    // 1. Instant local SQLite render (zero network wait)
    const cached = await getLocalConversationMessages(id);
    if (cached.length > 0) {
      setMessages(cached.sort(compareMessagesChronologically));
    }
    // 2. Silent background cloud delta refresh into SQLite
    const fresh = await syncConversationMessages(id);
    setMessages(fresh.sort(compareMessagesChronologically));
  }, [id, getLocalConversationMessages, syncConversationMessages]);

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
        if (isNearBottomRef.current) {
          setTimeout(() => listRef.current?.scrollToEnd({ animated: true }), 40);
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
      if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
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
    if (user) void saveDraft(user.id, id, "");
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

  const selectedIsOwn = Boolean(selectedMsg && selectedMsg.senderId === user?.id);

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
          <Pressable onPress={() => setChatMenuOpen(true)} style={styles.iconBtn} hitSlop={6}>
            <MoreVertical size={18} color={tokens.textSecondary} />
          </Pressable>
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

        <FlatList
          ref={listRef}
          data={displayedMessages}
          keyExtractor={(item) => item.clientMsgId}
          contentContainerStyle={styles.list}
          onScroll={(e) => {
            const { layoutMeasurement, contentOffset, contentSize } = e.nativeEvent;
            isNearBottomRef.current =
              layoutMeasurement.height + contentOffset.y >= contentSize.height - 96;
          }}
          scrollEventThrottle={100}
          ListFooterComponent={isTyping && !searchOpen ? <TypingDotsBubble /> : null}
          renderItem={({ item }) => {
            const isOwn = item.senderId === user?.id;
            const isDeleted = Boolean(item.deletedForAllAt);
            const isRetryable =
              isOwn &&
              (item.deliveryStatus === "failed" ||
                item.deliveryStatus === "waiting_connection");
            return (
              <View style={[styles.msgWrap, { alignItems: isOwn ? "flex-end" : "flex-start" }]}>
                <Pressable
                  onPress={isRetryable ? () => setSelectedMsg(item) : undefined}
                  onLongPress={() => setSelectedMsg(item)}
                  style={[
                    styles.bubble,
                    isOwn
                      ? {
                          backgroundColor: isDeleted
                            ? tokens.inputBg
                            : item.deliveryStatus === "failed"
                              ? "#b91c1c"
                              : tokens.accent.main,
                          borderBottomRightRadius: 6,
                        }
                      : {
                          backgroundColor: isDeleted ? tokens.inputBg : tokens.bubbleIncoming,
                          borderColor: tokens.glassBorder,
                          borderWidth: 1,
                          borderBottomLeftRadius: 6,
                        },
                  ]}
                >
                  {item.replyPreview && !isDeleted && (
                    <View
                      style={[
                        styles.replyQuote,
                        {
                          borderLeftColor: isOwn ? "rgba(255,255,255,0.75)" : tokens.accent.main,
                          backgroundColor: isOwn ? "rgba(255,255,255,0.14)" : tokens.inputBg,
                        },
                      ]}
                    >
                      <Text
                        style={[
                          styles.replyAuthor,
                          { color: isOwn ? "#fff" : tokens.accent.main },
                        ]}
                        numberOfLines={1}
                      >
                        {item.replyPreview.senderName}
                      </Text>
                      <Text
                        style={[
                          styles.replyText,
                          { color: isOwn ? "rgba(255,255,255,0.85)" : tokens.textSecondary },
                        ]}
                        numberOfLines={1}
                      >
                        {item.replyPreview.isDeleted ? "Deleted message" : item.replyPreview.body}
                      </Text>
                    </View>
                  )}

                  <Text
                    style={[
                      styles.body,
                      {
                        color: isDeleted
                          ? tokens.textMuted
                          : isOwn
                            ? "#fff"
                            : tokens.textPrimary,
                        fontStyle: isDeleted ? "italic" : "normal",
                      },
                    ]}
                  >
                    {isDeleted ? "This message was deleted." : item.body}
                  </Text>
                  <View style={styles.metaRow}>
                    {item.isPinned && !isDeleted && (
                      <Pin size={10} color={isOwn ? "rgba(255,255,255,0.8)" : tokens.textMuted} />
                    )}
                    {item.isBookmarked && !isDeleted && (
                      <Bookmark size={10} color={isOwn ? "rgba(255,255,255,0.8)" : tokens.accent.main} />
                    )}
                    {item.editedAt && !isDeleted && (
                      <Text
                        style={[
                          styles.time,
                          { color: isOwn ? "rgba(255,255,255,0.75)" : tokens.textMuted },
                        ]}
                      >
                        edited
                      </Text>
                    )}
                    {item.deliveryStatus === "failed" && (
                      <Text style={styles.retryTag}>Tap to retry</Text>
                    )}
                    <Text
                      style={[
                        styles.time,
                        { color: isOwn && !isDeleted ? "rgba(255,255,255,0.75)" : tokens.textMuted },
                      ]}
                    >
                      {new Date(item.clientCreatedAt).toLocaleTimeString([], {
                        hour: "2-digit",
                        minute: "2-digit",
                      })}
                    </Text>
                    {isOwn && !isDeleted && (
                      <DeliveryTicks
                        status={item.deliveryStatus}
                        readColor="#bae6fd"
                      />
                    )}
                  </View>
                </Pressable>

                {item.reactions.length > 0 && (
                  <View style={styles.reactionRow}>
                    {item.reactions.map((r) => (
                      <Pressable
                        key={r.emoji}
                        onPress={() => id && void reactToMessage(id, item.id, r.emoji)}
                        style={[
                          styles.reactionPill,
                          {
                            backgroundColor: r.reactedByMe ? tokens.accent.soft : tokens.glassStrong,
                            borderColor: r.reactedByMe ? tokens.accent.main : tokens.glassBorder,
                          },
                        ]}
                      >
                        <Text style={[styles.reactionText, { color: tokens.textPrimary }]}>
                          {r.emoji} {r.count}
                        </Text>
                      </Pressable>
                    ))}
                  </View>
                )}
              </View>
            );
          }}
        />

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
                  void togglePinMessage(id, target.id, !target.isPinned).catch(() => {});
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
                  void toggleBookmarkMessage(id, target.id, !target.isBookmarked).catch(() => {});
                }}
              >
                <Bookmark size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                  {selectedMsg.isBookmarked ? "Remove bookmark" : "Bookmark"}
                </Text>
              </Pressable>
            )}

            {selectedMsg?.body && !selectedMsg.deletedForAllAt && (
              <Pressable
                style={styles.sheetRow}
                onPress={() => {
                  void Share.share({ message: selectedMsg.body ?? "" });
                  setSelectedMsg(null);
                }}
              >
                <Share2 size={18} color={tokens.textPrimary} />
                <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>Share / Copy</Text>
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
                  <Text style={[styles.sheetText, { color: tokens.accent.main }]}>Retry Now</Text>
                </Pressable>
              )}

            {selectedMsg && (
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
                  } else if (id) {
                    void deleteRemoteMessage(id, target.id, "me");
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
                  void deleteRemoteMessage(id, target.id, "everyone");
                }}
              >
                <Trash2 size={18} color={tokens.danger} />
                <Text style={[styles.sheetText, { color: tokens.danger }]}>Delete for everyone</Text>
              </Pressable>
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
  msgWrap: { gap: 3 },
  bubble: {
    maxWidth: "82%",
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  replyQuote: {
    borderLeftWidth: 2.5,
    borderRadius: 8,
    paddingHorizontal: 8,
    paddingVertical: 4,
    marginBottom: 2,
  },
  replyAuthor: { fontSize: 11, fontWeight: "700" },
  replyText: { fontSize: 12 },
  body: { fontSize: 15, lineHeight: 21 },
  metaRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    alignItems: "center",
    gap: 5,
  },
  retryTag: { fontSize: 10, color: "#fecaca", fontWeight: "700" },
  time: { fontSize: 10 },
  reactionRow: { flexDirection: "row", flexWrap: "wrap", gap: 4, marginTop: 1 },
  reactionPill: {
    borderWidth: 1,
    borderRadius: 999,
    paddingHorizontal: 7,
    paddingVertical: 2,
  },
  reactionText: { fontSize: 11, fontWeight: "600" },
  replyBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderTopWidth: 1,
  },
  replyBarAccent: { width: 3, height: 32, borderRadius: 2 },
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
    gap: 6,
  },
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
    paddingVertical: 12,
    paddingHorizontal: 8,
  },
  sheetText: { fontSize: 15, fontWeight: "600" },
});
