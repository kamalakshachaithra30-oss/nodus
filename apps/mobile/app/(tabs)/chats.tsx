import React, { useCallback, useMemo, useState } from "react";
import {
  FlatList,
  Modal,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useFocusEffect, useRouter } from "expo-router";
import {
  Archive,
  Bell,
  BellOff,
  CheckCheck,
  Mail,
  MessageSquare,
  Pin,
  RefreshCw,
  Search,
  Star,
  WifiOff,
  X,
} from "lucide-react-native";
import type { ConversationSummary } from "@nodus/shared-types";
import { ConversationRow } from "@/components/ConversationRow";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useTheme } from "@/context/ThemeContext";
import { filterConversations, type InboxFilter } from "@/lib/inbox-helpers";

export default function ChatsTabScreen() {
  const router = useRouter();
  const { user } = useAuth();
  const {
    conversations,
    draftsByConversation,
    favoriteConversationIds,
    typingByConversation,
    syncing,
    socketConnected,
    pendingOutboxCount,
    failedOutboxCount,
    refreshInbox,
    refreshDrafts,
    syncNow,
    updateConversationPrefs,
    markConversationRead,
    markConversationUnread,
    toggleFavoriteConversation,
  } = useChat();
  const { tokens } = useTheme();
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<InboxFilter>("all");
  const [selectedConv, setSelectedConv] = useState<ConversationSummary | null>(null);

  // Refresh local SQLite drafts whenever returning to Chats tab
  useFocusEffect(
    useCallback(() => {
      void refreshDrafts();
    }, [refreshDrafts])
  );

  const favoriteSet = useMemo(
    () => new Set(favoriteConversationIds),
    [favoriteConversationIds]
  );

  const counts = useMemo(() => {
    const active = conversations.filter((c) => !c.isArchived);
    return {
      all: active.length,
      unread: active.filter((c) => c.unreadCount > 0 || c.isMarkedUnread).length,
      favorites: active.filter((c) => favoriteSet.has(c.id)).length,
      groups: active.filter((c) => c.type === "group" || c.type === "channel").length,
      archived: conversations.filter((c) => c.isArchived).length,
    };
  }, [conversations, favoriteSet]);

  const filtered = useMemo(
    () =>
      filterConversations({
        conversations,
        filter,
        favoriteIds: favoriteSet,
        query,
        drafts: draftsByConversation,
      }),
    [conversations, filter, favoriteSet, query, draftsByConversation]
  );

  const handleOpen = useCallback(
    (item: ConversationSummary, name: string) => {
      router.push({ pathname: "/chat/[id]", params: { id: item.id, title: name } });
    },
    [router]
  );

  const handleSwipePin = useCallback(
    (item: ConversationSummary) => {
      void updateConversationPrefs(item.id, { isPinned: !item.isPinned });
    },
    [updateConversationPrefs]
  );

  const handleSwipeArchive = useCallback(
    (item: ConversationSummary) => {
      void updateConversationPrefs(item.id, { isArchived: !item.isArchived });
    },
    [updateConversationPrefs]
  );

  const renderItem = useCallback(
    ({ item }: { item: ConversationSummary }) => (
      <ConversationRow
        item={item}
        currentUserId={user?.id ?? null}
        draftText={draftsByConversation[item.id] ?? null}
        isTyping={Boolean(typingByConversation[item.id])}
        isFavorite={favoriteSet.has(item.id)}
        tokens={tokens}
        onOpen={handleOpen}
        onLongPress={setSelectedConv}
        onSwipePin={handleSwipePin}
        onSwipeArchive={handleSwipeArchive}
      />
    ),
    [
      user?.id,
      draftsByConversation,
      typingByConversation,
      favoriteSet,
      tokens,
      handleOpen,
      handleSwipePin,
      handleSwipeArchive,
    ]
  );

  const emptyMessage = query.trim()
    ? `No conversations matching "${query.trim()}".`
    : filter === "unread"
      ? "All caught up — no unread conversations."
      : filter === "favorites"
        ? "No favorites yet. Long-press any chat to add it to Favorites."
        : filter === "groups"
          ? "No group conversations yet."
          : filter === "archived"
            ? "No archived conversations. Swipe left on any chat to archive it."
            : "No conversations yet. Find a contact to start chatting — online, offline, or nearby.";

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>
          {filter === "archived" ? "Archived" : "Chats"}
        </Text>

        <View style={[styles.searchBox, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
          <Search size={16} color={tokens.textMuted} />
          <TextInput
            placeholder="Search chats, previews, or drafts..."
            placeholderTextColor={tokens.textMuted}
            value={query}
            onChangeText={setQuery}
            style={[styles.searchInput, { color: tokens.textPrimary }]}
          />
          {query.length > 0 && (
            <Pressable onPress={() => setQuery("")} hitSlop={6}>
              <X size={16} color={tokens.textMuted} />
            </Pressable>
          )}
        </View>

        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipScroll}
          contentContainerStyle={styles.chipRow}
        >
          {(
            [
              { key: "all", label: `All (${counts.all})` },
              { key: "unread", label: `Unread (${counts.unread})` },
              { key: "favorites", label: `Favorites (${counts.favorites})` },
              { key: "groups", label: `Groups (${counts.groups})` },
            ] as Array<{ key: InboxFilter; label: string }>
          ).map((c) => {
            const active = filter === c.key;
            return (
              <Pressable
                key={c.key}
                onPress={() => setFilter(c.key)}
                style={[
                  styles.chip,
                  {
                    backgroundColor: active ? tokens.accent.soft : tokens.inputBg,
                    borderColor: active ? tokens.accent.main : tokens.glassBorder,
                  },
                ]}
              >
                <Text style={[styles.chipText, { color: active ? tokens.accent.main : tokens.textSecondary }]}>
                  {c.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Dedicated Archived folder row */}
        {counts.archived > 0 && filter !== "archived" && !query.trim() && (
          <Pressable onPress={() => setFilter("archived")}>
            <GlassCard padding={11}>
              <View style={styles.archiveRow}>
                <Archive size={16} color={tokens.accent.main} />
                <Text style={[styles.archiveText, { color: tokens.textPrimary }]}>Archived</Text>
                <Text style={[styles.archiveCount, { color: tokens.textMuted }]}>
                  {counts.archived}
                </Text>
              </View>
            </GlassCard>
          </Pressable>
        )}

        {filter === "archived" && (
          <Pressable
            onPress={() => setFilter("all")}
            style={[styles.backToAllBtn, { borderColor: tokens.glassBorder }]}
          >
            <Text style={[styles.chipText, { color: tokens.accent.main }]}>
              ← Back to all chats
            </Text>
          </Pressable>
        )}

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
          renderItem={renderItem}
          initialNumToRender={16}
          maxToRenderPerBatch={12}
          windowSize={9}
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
              <View style={styles.emptyWrap}>
                <MessageSquare size={26} color={tokens.textMuted} />
                <Text style={[styles.empty, { color: tokens.textSecondary }]}>
                  {emptyMessage}
                </Text>
              </View>
            </GlassCard>
          }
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
              const isFav = favoriteSet.has(selectedConv.id);
              const isUnread = selectedConv.unreadCount > 0 || selectedConv.isMarkedUnread;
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
                      void toggleFavoriteConversation(target.id);
                    }}
                  >
                    <Star size={18} color="#f59e0b" fill={isFav ? "#f59e0b" : "none"} />
                    <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                      {isFav ? "Remove from Favorites" : "Add to Favorites"}
                    </Text>
                  </Pressable>
                  <Pressable
                    style={styles.sheetRow}
                    onPress={() => {
                      const target = selectedConv;
                      setSelectedConv(null);
                      if (isUnread) {
                        markConversationRead(target.id);
                      } else {
                        void markConversationUnread(target.id);
                      }
                    }}
                  >
                    {isUnread ? (
                      <CheckCheck size={18} color={tokens.success} />
                    ) : (
                      <Mail size={18} color={tokens.accent.main} />
                    )}
                    <Text style={[styles.sheetText, { color: tokens.textPrimary }]}>
                      {isUnread ? "Mark as Read" : "Mark as Unread"}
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
  searchBox: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 14,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  searchInput: { flex: 1, fontSize: 14 },
  chipScroll: { flexGrow: 0, flexShrink: 0 },
  chipRow: { gap: 8, paddingRight: 8, alignItems: "center", paddingVertical: 2 },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 13, paddingVertical: 6 },
  chipText: { fontSize: 12, fontWeight: "700" },
  archiveRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  archiveText: { fontSize: 14, fontWeight: "700", flex: 1 },
  archiveCount: { fontSize: 12, fontWeight: "700" },
  backToAllBtn: { alignSelf: "flex-start", borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 },
  list: { gap: 10, paddingBottom: 24 },
  statusBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderRadius: 12,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  statusBannerText: { color: "#fde68a", fontSize: 12, fontWeight: "600", flex: 1 },
  emptyWrap: { alignItems: "center", gap: 8, paddingVertical: 10 },
  empty: { fontSize: 13, textAlign: "center", lineHeight: 20 },
  sheetBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.55)",
    justifyContent: "flex-end",
    padding: 16,
  },
  sheetCard: { borderRadius: 20, borderWidth: 1, padding: 16, gap: 4 },
  sheetTitle: { fontSize: 16, fontWeight: "800", paddingHorizontal: 8, paddingBottom: 8 },
  sheetRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 12, paddingHorizontal: 8 },
  sheetText: { fontSize: 15, fontWeight: "600" },
});
