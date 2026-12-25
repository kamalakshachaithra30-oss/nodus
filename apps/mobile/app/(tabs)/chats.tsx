import React, { useMemo, useState } from "react";
import { FlatList, Modal, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { Archive, Bell, BellOff, Pin, RefreshCw, Search, WifiOff } from "lucide-react-native";
import type { ConversationSummary } from "@nodus/shared-types";
import { DeliveryTicks } from "@/components/DeliveryTicks";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useTheme } from "@/context/ThemeContext";

function formatShortTimestamp(iso?: string | null): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  if (diffMs < 60_000) return "now";
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (date.toDateString() === yesterday.toDateString()) return "Yesterday";
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export default function ChatsTabScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const {
    conversations,
    typingByConversation,
    syncing,
    socketConnected,
    pendingOutboxCount,
    failedOutboxCount,
    refreshInbox,
    syncNow,
    updateConversationPrefs,
  } = useChat();
  const { tokens } = useTheme();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<"all" | "unread" | "archived">("all");
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);

  const unreadThreadsCount = useMemo(
    () => conversations.filter((c) => !c.isArchived && (c.unreadCount > 0 || c.isMarkedUnread)).length,
    [conversations]
  );

  const archivedCount = useMemo(
    () => conversations.filter((c) => c.isArchived).length,
    [conversations]
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return conversations.filter((c) => {
      if (filter === "archived" && !c.isArchived) return false;
      if (filter !== "archived" && c.isArchived) return false;
      if (filter === "unread" && c.unreadCount <= 0 && !c.isMarkedUnread) return false;
      if (!q) return true;
      const name = c.peer?.displayName ?? c.title ?? "";
      return name.toLowerCase().includes(q) || (c.lastMessage?.body ?? "").toLowerCase().includes(q);
    });
  }, [conversations, query, filter]);

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>Chats</Text>
        <View style={[styles.searchBox, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
          <Search size={16} color={tokens.textMuted} />
          <TextInput
            placeholder="Search conversations..."
            placeholderTextColor={tokens.textMuted}
            value={query}
            onChangeText={setQuery}
            style={[styles.searchInput, { color: tokens.textPrimary }]}
          />
        </View>

        <View style={styles.chipRow}>
          <Pressable
            onPress={() => setFilter("all")}
            style={[
              styles.chip,
              {
                backgroundColor: filter === "all" ? tokens.accent.soft : tokens.inputBg,
                borderColor: filter === "all" ? tokens.accent.main : tokens.glassBorder,
              },
            ]}
          >
            <Text style={[styles.chipText, { color: filter === "all" ? tokens.accent.main : tokens.textSecondary }]}>
              All ({conversations.filter((c) => !c.isArchived).length})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setFilter("unread")}
            style={[
              styles.chip,
              {
                backgroundColor: filter === "unread" ? tokens.accent.soft : tokens.inputBg,
                borderColor: filter === "unread" ? tokens.accent.main : tokens.glassBorder,
              },
            ]}
          >
            <Text style={[styles.chipText, { color: filter === "unread" ? tokens.accent.main : tokens.textSecondary }]}>
              Unread ({unreadThreadsCount})
            </Text>
          </Pressable>
          <Pressable
            onPress={() => setFilter("archived")}
            style={[
              styles.chip,
              {
                backgroundColor: filter === "archived" ? tokens.accent.soft : tokens.inputBg,
                borderColor: filter === "archived" ? tokens.accent.main : tokens.glassBorder,
              },
            ]}
          >
            <Text style={[styles.chipText, { color: filter === "archived" ? tokens.accent.main : tokens.textSecondary }]}>
              Archived ({archivedCount})
            </Text>
          </Pressable>
        </View>

        {(!socketConnected || pendingOutboxCount > 0 || failedOutboxCount > 0) && (
          <Pressable
            onPress={() => {
              void refreshInbox();
              void syncNow();
            }}
            style={[styles.statusBanner, { backgroundColor: "rgba(245,158,11,0.16)", borderColor: tokens.glassBorder }]}
          >
            {socketConnected ? (
              <RefreshCw size={14} color="#fbbf24" />
            ) : (
              <WifiOff size={14} color="#fbbf24" />
            )}
            <Text style={styles.statusBannerText}>
              {!socketConnected
                ? `Offline · Showing cached chats${pendingOutboxCount > 0 ? ` (${pendingOutboxCount} queued)` : ""}`
                : failedOutboxCount > 0
                  ? `${failedOutboxCount} failed, ${pendingOutboxCount} pending · Tap to sync`
                  : `${pendingOutboxCount} pending message(s) · Tap to sync`}
            </Text>
          </Pressable>
        )}

        <FlatList
          data={filtered}
          keyExtractor={(item) => item.id}
          refreshControl={
            <RefreshControl
              refreshing={syncing}
              onRefresh={() => {
                void refreshInbox();
                void syncNow();
              }}
              tintColor={tokens.accent.main}
            />
          }
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <GlassCard>
              <Text style={[styles.empty, { color: tokens.textSecondary }]}>
                {filter === "unread"
                  ? "All caught up — no unread conversations."
                  : filter === "archived"
                    ? "No archived conversations. Long-press any chat to archive it."
                    : "No conversations yet. Find a contact to start chatting — online, offline, or nearby."}
              </Text>
            </GlassCard>
          }
          renderItem={({ item }) => {
            const name = item.peer?.displayName ?? item.title ?? "Conversation";
            const isOnline = Boolean(item.peer?.isOnline);
            const isTyping = Boolean(typingByConversation[item.id]);
            const isMuted = Boolean(item.mutedUntil && new Date(item.mutedUntil).getTime() > Date.now());
            const timeLabel = formatShortTimestamp(item.lastMessage?.createdAt ?? item.lastMessageAt);
            return (
              <Pressable
                onPress={() => router.push({ pathname: "/chat/[id]", params: { id: item.id, title: name } })}
                onLongPress={() => setSelectedConv(item)}
              >
                <GlassCard padding={14}>
                  <View style={styles.row}>
                    <View style={[styles.avatar, { backgroundColor: tokens.accent.soft }]}>
                      <Text style={[styles.avatarText, { color: tokens.accent.main }]}>
                        {name.slice(0, 2).toUpperCase()}
                      </Text>
                      {isOnline && (
                        <View
                          style={[
                            styles.onlineDot,
                            { borderColor: tokens.isDark ? "#0b1120" : "#f8fafc" },
                          ]}
                        />
                      )}
                    </View>
                    <View style={styles.meta}>
                      <View style={styles.topRow}>
                        <View style={styles.nameRow}>
                          <Text style={[styles.convName, { color: tokens.textPrimary }]} numberOfLines={1}>
                            {name}
                          </Text>
                          {item.isPinned && <Pin size={12} color={tokens.textMuted} />}
                          {isMuted && <BellOff size={12} color={tokens.textMuted} />}
                        </View>
                        <Text
                          style={[
                            styles.timeLabel,
                            { color: item.unreadCount > 0 ? tokens.accent.main : tokens.textMuted },
                          ]}
                        >
                          {timeLabel}
                        </Text>
                      </View>
                      <View style={styles.bottomRow}>
                        {isTyping ? (
                          <Text style={[styles.preview, { color: tokens.accent.main, fontWeight: "600", flex: 1 }]}>
                            typing...
                          </Text>
                        ) : (
                          <View style={[styles.previewRow, { flex: 1 }]}>
                            {item.lastMessage?.senderId === user?.id &&
                              !item.lastMessage?.deletedForAllAt &&
                              item.lastMessage?.deliveryStatus && (
                                <DeliveryTicks
                                  status={item.lastMessage.deliveryStatus}
                                  color={tokens.textMuted}
                                  readColor={tokens.isDark ? "#38bdf8" : "#0284c7"}
                                />
                              )}
                            <Text style={[styles.preview, { color: tokens.textMuted, flex: 1 }]} numberOfLines={1}>
                              {item.lastMessage?.deletedForAllAt
                                ? "This message was deleted."
                                : item.lastMessage?.body ?? "No messages yet"}
                            </Text>
                          </View>
                        )}
                        {item.unreadCount > 0 && (
                          <View style={[styles.badge, { backgroundColor: tokens.accent.main }]}>
                            <Text style={styles.badgeText}>{item.unreadCount > 99 ? "99+" : item.unreadCount}</Text>
                          </View>
                        )}
                      </View>
                    </View>
                  </View>
                </GlassCard>
              </Pressable>
            );
          }}
        />
      </View>

      <Modal
        visible={Boolean(selectedConv)}
        transparent
        animationType="fade"
        onRequestClose={() => setSelectedConv(null)}
      >
        <Pressable style={styles.sheetBackdrop} onPress={() => setSelectedConv(null)}>
          <View
            style={[
              styles.sheetCard,
              {
                backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff",
                borderColor: tokens.glassBorder,
              },
            ]}
          >
            {selectedConv && (() => {
              const isMuted = Boolean(
                selectedConv.mutedUntil && new Date(selectedConv.mutedUntil).getTime() > Date.now()
              );
              const title = selectedConv.peer?.displayName ?? selectedConv.title ?? "Conversation";
              return (
                <>
                  <Text style={[styles.sheetTitle, { color: tokens.textPrimary }]} numberOfLines={1}>
                    {title}
                  </Text>
                  <Pressable
                    style={styles.sheetRow}
                    onPress={() => {
                      const target = selectedConv;
                      setSelectedConv(null);
                      void updateConversationPrefs(target.id, { isPinned: !target.isPinned });
                    }}
                  >
                    <Pin size={18} color={tokens.accent.main} />
                    <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                      {selectedConv.isPinned ? "Unpin conversation" : "Pin conversation"}
                    </Text>
                  </Pressable>
                  <Pressable
                    style={styles.sheetRow}
                    onPress={() => {
                      const target = selectedConv;
                      setSelectedConv(null);
                      const nextMute = isMuted
                        ? null
                        : new Date(Date.now() + 8 * 60 * 60 * 1000).toISOString();
                      void updateConversationPrefs(target.id, { mutedUntil: nextMute });
                    }}
                  >
                    {isMuted ? (
                      <Bell size={18} color={tokens.success} />
                    ) : (
                      <BellOff size={18} color={tokens.warning} />
                    )}
                    <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                      {isMuted ? "Unmute notifications" : "Mute for 8 hours"}
                    </Text>
                  </Pressable>
                  <Pressable
                    style={styles.sheetRow}
                    onPress={() => {
                      const target = selectedConv;
                      setSelectedConv(null);
                      void updateConversationPrefs(target.id, { isArchived: !target.isArchived });
                    }}
                  >
                    <Archive size={18} color={tokens.textSecondary} />
                    <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                      {selectedConv.isArchived ? "Unarchive chat" : "Archive chat"}
                    </Text>
                  </Pressable>
                </>
              );
            })()}
          </View>
        </Pressable>
      </Modal>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingHorizontal: 16, paddingTop: 12, gap: 10 },
  title: { fontSize: 28, fontWeight: "800" },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  searchInput: { flex: 1, fontSize: 14 },
  chipRow: { flexDirection: "row", gap: 8 },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  chipText: { fontSize: 12, fontWeight: "700" },
  list: { gap: 10, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatar: { width: 46, height: 46, borderRadius: 23, alignItems: "center", justifyContent: "center" },
  avatarText: { fontWeight: "700", fontSize: 15 },
  onlineDot: {
    position: "absolute",
    right: 0,
    bottom: 0,
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: "#22c55e",
    borderWidth: 2,
  },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  bottomRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 8 },
  nameRow: { flexDirection: "row", alignItems: "center", gap: 5, flex: 1 },
  timeLabel: { fontSize: 11, fontWeight: "600" },
  meta: { flex: 1, gap: 4 },
  convName: { fontSize: 15, fontWeight: "700", flexShrink: 1 },
  preview: { fontSize: 13 },
  previewRow: { flexDirection: "row", alignItems: "center", gap: 4 },
  statusBanner: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 8 },
  statusBannerText: { color: "#fde68a", fontSize: 12, fontWeight: "600", flex: 1 },
  badge: { minWidth: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  badgeText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  empty: { fontSize: 13, textAlign: "center", lineHeight: 20 },
  sheetBackdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.55)", justifyContent: "flex-end", padding: 16 },
  sheetCard: { borderRadius: 20, borderWidth: 1, padding: 16, gap: 4 },
  sheetTitle: { fontSize: 16, fontWeight: "800", paddingHorizontal: 8, paddingBottom: 8 },
  sheetRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 8 },
  sheetText: { fontSize: 15, fontWeight: "600" },
});
