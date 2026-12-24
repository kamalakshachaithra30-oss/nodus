import React, { useEffect, useState } from "react";
import { FlatList, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, ShieldCheck } from "lucide-react-native";
import type { SecurityOverviewResponse } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

export default function MobileSecurityScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [overview, setOverview] = useState<SecurityOverviewResponse | null>(null);

  useEffect(() => {
    if (!session) return;
    void mobileApiRequest<SecurityOverviewResponse>("/api/v1/security/overview", {
      token: session.access_token,
      deviceId,
    })
      .then(setOverview)
      .catch(() => {});
  }, [session, deviceId]);

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Trust & Security</Text>
        </Pressable>

        <GlassCard>
          <View style={styles.row}>
            <ShieldCheck size={20} color={tokens.accent.main} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>
              Status: {overview?.statusLabel ?? "Checking..."}
            </Text>
          </View>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Passkeys: {overview?.passkeyCount ?? 0} · Recovery codes left: {overview?.recoveryCodesRemaining ?? 0} · Devices: {overview?.activeDeviceCount ?? 1}
          </Text>
        </GlassCard>

        <FlatList
          data={overview?.encryptionMatrix ?? []}
          keyExtractor={(item) => item.surface}
          contentContainerStyle={styles.list}
          renderItem={({ item }) => (
            <GlassCard padding={14}>
              <Text style={[styles.title, { color: tokens.textPrimary }]}>{item.surface}</Text>
              <Text style={[styles.proto, { color: tokens.accent.main }]}>{item.protocol}</Text>
              <Text style={[styles.note, { color: tokens.textSecondary }]}>{item.note}</Text>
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
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  title: { fontSize: 15, fontWeight: "700" },
  proto: { fontSize: 12, fontFamily: "monospace", marginVertical: 2 },
  note: { fontSize: 12, lineHeight: 17 },
  list: { gap: 10 },
});
