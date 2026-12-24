import React, { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

interface NotificationRow {
  id: string;
  title: string;
  body: string;
  createdAt: string;
}

export default function NotificationsScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [items, setItems] = useState<NotificationRow[]>([]);

  useEffect(() => {
    if (!session) return;
    void mobileApiRequest<{ notifications: NotificationRow[] }>("/api/v1/notifications", {
      token: session.access_token,
      deviceId,
    })
      .then((d) => setItems(d.notifications))
      .catch(() => {});
  }, [session, deviceId]);

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Notifications</Text>
        </Pressable>
        <FlatList
          data={items}
          keyExtractor={(i) => i.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <GlassCard>
              <Text style={[styles.empty, { color: tokens.textSecondary }]}>No notifications yet.</Text>
            </GlassCard>
          }
          renderItem={({ item }) => (
            <GlassCard padding={14}>
              <Text style={[styles.title, { color: tokens.textPrimary }]}>{item.title}</Text>
              <Text style={[styles.body, { color: tokens.textSecondary }]}>{item.body}</Text>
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
  list: { gap: 10 },
  title: { fontSize: 14, fontWeight: "700" },
  body: { fontSize: 13, marginTop: 2 },
  empty: { fontSize: 13, textAlign: "center" },
});
