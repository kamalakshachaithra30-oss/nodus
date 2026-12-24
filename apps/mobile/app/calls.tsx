import React, { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Phone, Video } from "lucide-react-native";
import type { CallSessionRecord } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

export default function MobileCallsScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [calls, setCalls] = useState<CallSessionRecord[]>([]);

  useEffect(() => {
    if (!session) return;
    void mobileApiRequest<{ calls: CallSessionRecord[] }>("/api/v1/calls/history", {
      token: session.access_token,
      deviceId,
    })
      .then((d) => setCalls(d.calls))
      .catch(() => {});
  }, [session, deviceId]);

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Calls</Text>
        </Pressable>

        <GlassCard>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Unified call history synced from your Nodus account. Native CallKit (iOS), Core-Telecom (Android), and WebRTC native media tracks require a compiled dev build (`react-native-webrtc`).
          </Text>
        </GlassCard>

        <FlatList
          data={calls}
          keyExtractor={(c) => c.id}
          contentContainerStyle={styles.list}
          ListEmptyComponent={
            <GlassCard>
              <Text style={[styles.empty, { color: tokens.textMuted }]}>No call history yet.</Text>
            </GlassCard>
          }
          renderItem={({ item }) => (
            <GlassCard padding={14}>
              <View style={styles.row}>
                {item.mediaKind === "video" ? (
                  <Video size={18} color={tokens.accent.main} />
                ) : (
                  <Phone size={18} color={tokens.accent.main} />
                )}
                <View style={{ flex: 1 }}>
                  <Text style={[styles.name, { color: tokens.textPrimary }]}>
                    {item.peerDisplayName ?? item.callType}
                  </Text>
                  <Text style={[styles.sub, { color: tokens.textMuted }]}>
                    {item.state} · {new Date(item.startedAt).toLocaleString()}
                  </Text>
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
  note: { fontSize: 12, lineHeight: 18 },
  list: { gap: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  name: { fontSize: 15, fontWeight: "700" },
  sub: { fontSize: 12 },
  empty: { fontSize: 13, textAlign: "center" },
});
