import React, { useCallback, useEffect, useState } from "react";
import { Alert, FlatList, Pressable, RefreshControl, Share, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Bookmark, ChevronLeft, MessageSquare, Share2, Trash2 } from "lucide-react-native";
import type { MessageRecord } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

export default function BookmarksScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [items, setItems] = useState<MessageRecord[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!session) return;
    setLoading(true);
    try {
      const data = await mobileApiRequest<{ messages: MessageRecord[] }>("/api/v1/messages/bookmarks", {
        token: session.access_token,
        deviceId,
      });
      setItems(data.messages);
    } catch {
      // Offline or error
    } finally {
      setLoading(false);
    }
  }, [session, deviceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const removeBookmark = async (msg: MessageRecord) => {
    if (!session) return;
    try {
      await mobileApiRequest(`/api/v1/messages/${msg.id}/bookmark`, {
        method: "POST",
        token: session.access_token,
        deviceId,
        body: { bookmarked: false },
      });
      setItems((prev) => prev.filter((m) => m.id !== msg.id));
    } catch (err) {
      Alert.alert("Failed", err instanceof Error ? err.message : "Could not remove bookmark.");
    }
  };

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Saved Messages</Text>
        </Pressable>

        <FlatList
          data={items}
          keyExtractor={(m) => m.id}
          refreshControl={
            <RefreshControl refreshing={loading} onRefresh={() => void load()} tintColor={tokens.accent.main} />
          }
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <GlassCard>
              <Bookmark size={26} color={tokens.textMuted} style={{ alignSelf: "center", marginBottom: 8 }} />
              <Text style={[styles.empty, { color: tokens.textSecondary }]}>
                No bookmarked messages yet. Long-press any message in a chat and tap Bookmark to save it here.
              </Text>
            </GlassCard>
          }
          renderItem={({ item }) => (
            <GlassCard padding={14}>
              <Text style={[styles.body, { color: tokens.textPrimary }]}>
                {item.deletedForAllAt ? "This message was deleted." : item.body}
              </Text>
              <View style={styles.footer}>
                <Text style={[styles.time, { color: tokens.textMuted }]}>
                  {new Date(item.clientCreatedAt).toLocaleString()}
                </Text>
                <View style={styles.actions}>
                  <Pressable
                    onPress={() =>
                      router.push({ pathname: "/chat/[id]", params: { id: item.conversationId } })
                    }
                    style={styles.iconBtn}
                  >
                    <MessageSquare size={16} color={tokens.accent.main} />
                  </Pressable>
                  {item.body && (
                    <Pressable
                      onPress={() => void Share.share({ message: item.body ?? "" })}
                      style={styles.iconBtn}
                    >
                      <Share2 size={16} color={tokens.textSecondary} />
                    </Pressable>
                  )}
                  <Pressable onPress={() => void removeBookmark(item)} style={styles.iconBtn}>
                    <Trash2 size={16} color={tokens.danger} />
                  </Pressable>
                </View>
              </View>
            </GlassCard>
          )}
        />
      </View>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  list: { gap: 10, paddingBottom: 24 },
  body: { fontSize: 14, lineHeight: 20 },
  footer: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8 },
  time: { fontSize: 11 },
  actions: { flexDirection: "row", gap: 10 },
  iconBtn: { padding: 4 },
  empty: { fontSize: 13, textAlign: "center", lineHeight: 20 },
});
