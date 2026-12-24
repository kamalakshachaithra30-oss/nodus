import React, { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, UsersRound } from "lucide-react-native";
import type { GroupRecord } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

export default function MobileGroupsScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [groups, setGroups] = useState<GroupRecord[]>([]);

  useEffect(() => {
    if (!session) return;
    void mobileApiRequest<{ groups: GroupRecord[] }>("/api/v1/groups", {
      token: session.access_token,
      deviceId,
    })
      .then((d) => setGroups(d.groups))
      .catch(() => {});
  }, [session, deviceId]);

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Groups & Communities</Text>
        </Pressable>

        <FlatList
          data={groups}
          keyExtractor={(g) => g.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <GlassCard>
              <Text style={[styles.empty, { color: tokens.textSecondary }]}>
                No groups yet. Create one on web or mobile — it syncs into your single unified inbox.
              </Text>
            </GlassCard>
          }
          renderItem={({ item }) => (
            <Pressable
              onPress={() =>
                router.push({ pathname: "/chat/[id]", params: { id: item.conversationId, title: item.name } })
              }
            >
              <GlassCard padding={14}>
                <View style={styles.row}>
                  <UsersRound size={20} color={tokens.accent.main} />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.name, { color: tokens.textPrimary }]}>{item.name}</Text>
                    <Text style={[styles.sub, { color: tokens.textMuted }]}>
                      {item.category} · {item.memberCount} members · Role: {item.myRole}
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
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  list: { gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  name: { fontSize: 15, fontWeight: "700" },
  sub: { fontSize: 12 },
  empty: { fontSize: 13, textAlign: "center", lineHeight: 20 },
});
