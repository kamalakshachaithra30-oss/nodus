import React, { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { CheckCheck, ChevronLeft } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

import {
  cacheNotifications,
  loadCachedNotifications,
  markAllNotificationsReadLocal,
  markNotificationReadLocal,
  type CachedNotificationRow,
} from "@/lib/db/sqlite";

type NotificationRow = CachedNotificationRow;

export default function NotificationsScreen() {
  const router = useRouter();
  const { user, session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [loading, setLoading] = useState(false);

  const load = useCallback(async () => {
    if (!user?.id) return;
    const cached = await loadCachedNotifications(user.id).catch(() => []);
    if (cached.length > 0) setItems(cached);
    if (!session) return;
    setLoading(true);
    try {
      const d = await mobileApiRequest<{ notifications: NotificationRow[] }>("/api/v1/notifications", {
        token: session.access_token,
        deviceId,
      });
      setItems(d.notifications);
      void cacheNotifications(user.id, d.notifications).catch(() => {});
    } catch {
      // Offline — cached SQLite notifications remain visible
    } finally {
      setLoading(false);
    }
  }, [user?.id, session, deviceId]);

  useEffect(() => {
    void load();
  }, [load]);

  const markAllRead = async () => {
    if (!user?.id) return;
    setItems((prev) => prev.map((i) => ({ ...i, isRead: true })));
    void markAllNotificationsReadLocal(user.id).catch(() => {});
    if (!session) return;
    await mobileApiRequest("/api/v1/notifications/read-all", {
      method: "POST",
      token: session.access_token,
      deviceId,
    }).catch(() => {});
  };

  const markOneRead = async (id: string) => {
    if (!user?.id) return;
    setItems((prev) => prev.map((i) => (i.id === id ? { ...i, isRead: true } : i)));
    void markNotificationReadLocal(user.id, id).catch(() => {});
    if (!session) return;
    await mobileApiRequest(`/api/v1/notifications/${id}/read`, {
      method: "POST",
      token: session.access_token,
      deviceId,
    }).catch(() => {});
  };

  return (
    <GradientScreen>
      <View style={styles.container}>
        <View style={styles.header}>
          <Pressable onPress={() => router.back()} style={styles.back}>
            <ChevronLeft size={22} color={tokens.textPrimary} />
            <Text style={[styles.backText, { color: tokens.textPrimary }]}>Notifications</Text>
          </Pressable>
          {items.some((i) => !i.isRead) && (
            <Pressable onPress={() => void markAllRead()} style={styles.markAllBtn}>
              <CheckCheck size={16} color={tokens.accent.main} />
              <Text style={[styles.markAllText, { color: tokens.accent.main }]}>Read all</Text>
            </Pressable>
          )}
        </View>
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          refreshControl={
            <RefreshControl refreshing={loading} onRefresh={() => void load()} tintColor={tokens.accent.main} />
          }
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <GlassCard>
              <Text style={[styles.empty, { color: tokens.textSecondary }]}>No notifications yet.</Text>
            </GlassCard>
          }
          renderItem={({ item }) => (
            <Pressable onPress={() => void markOneRead(item.id)}>
              <GlassCard padding={14} strong={!item.isRead}>
                <View style={styles.row}>
                  {!item.isRead && <View style={[styles.dot, { backgroundColor: tokens.accent.main }]} />}
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.title, { color: tokens.textPrimary }]}>{item.title}</Text>
                    <Text style={[styles.body, { color: tokens.textSecondary }]}>{item.body}</Text>
                    <Text style={[styles.time, { color: tokens.textMuted }]}>
                      {new Date(item.createdAt).toLocaleString()}
                    </Text>
                  </View>
                </View>
              </GlassCard>
            </Pressable>
          )}
        />
      </View>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 12 },
  header: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  markAllBtn: { flexDirection: "row", alignItems: "center", gap: 4, padding: 6 },
  markAllText: { fontSize: 12, fontWeight: "700" },
  list: { gap: 10, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4, marginTop: 5 },
  title: { fontSize: 14, fontWeight: "700" },
  body: { fontSize: 13, marginTop: 2 },
  time: { fontSize: 11, marginTop: 4 },
  empty: { fontSize: 13, textAlign: "center" },
});
