import React, { useMemo, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { Search } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useChat } from "@/context/ChatContext";
import { useTheme } from "@/context/ThemeContext";

export default function ChatsTabScreen() {
  const router = useRouter();
  const { conversations, syncing, refreshInbox, syncNow } = useChat();
  const { tokens } = useTheme();
  const [query, setQuery] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return conversations;
    return conversations.filter((c) => {
      const name = c.peer?.displayName ?? c.title ?? "";
      return name.toLowerCase().includes(q) || (c.lastMessage?.body ?? "").toLowerCase().includes(q);
    });
  }, [conversations, query]);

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
                No conversations yet. Find a contact to start chatting — online, offline, or nearby.
              </Text>
            </GlassCard>
          }
          renderItem={({ item }) => {
            const name = item.peer?.displayName ?? item.title ?? "Conversation";
            return (
              <Pressable onPress={() => router.push({ pathname: "/chat/[id]", params: { id: item.id, title: name } })}>
                <GlassCard padding={14}>
                  <View style={styles.row}>
                    <View style={[styles.avatar, { backgroundColor: tokens.accent.soft }]}>
                      <Text style={[styles.avatarText, { color: tokens.accent.main }]}>
                        {name.slice(0, 2).toUpperCase()}
                      </Text>
                    </View>
                    <View style={styles.meta}>
                      <Text style={[styles.convName, { color: tokens.textPrimary }]} numberOfLines={1}>
                        {name}
                      </Text>
                      <Text style={[styles.preview, { color: tokens.textMuted }]} numberOfLines={1}>
                        {item.lastMessage?.body ?? "No messages yet"}
                      </Text>
                    </View>
                    {item.unreadCount > 0 && (
                      <View style={[styles.badge, { backgroundColor: tokens.accent.main }]}>
                        <Text style={styles.badgeText}>{item.unreadCount}</Text>
                      </View>
                    )}
                  </View>
                </GlassCard>
              </Pressable>
            );
          }}
        />
      </View>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, paddingHorizontal: 16, paddingTop: 12, gap: 12 },
  title: { fontSize: 28, fontWeight: "800" },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 14, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 10 },
  searchInput: { flex: 1, fontSize: 14 },
  list: { gap: 10, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  avatar: { width: 44, height: 44, borderRadius: 22, alignItems: "center", justifyContent: "center" },
  avatarText: { fontWeight: "700", fontSize: 14 },
  meta: { flex: 1, gap: 2 },
  convName: { fontSize: 15, fontWeight: "700" },
  preview: { fontSize: 13 },
  badge: { minWidth: 22, height: 22, borderRadius: 11, alignItems: "center", justifyContent: "center", paddingHorizontal: 6 },
  badgeText: { color: "#fff", fontSize: 11, fontWeight: "700" },
  empty: { fontSize: 13, textAlign: "center", lineHeight: 20 },
});
