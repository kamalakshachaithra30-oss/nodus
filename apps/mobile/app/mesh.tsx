import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Network, ShieldCheck } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

export default function MeshSettingsScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [enabled, setEnabled] = useState(false); // Strictly opt-in!
  const [wifiOnly, setWifiOnly] = useState(true);
  const [chargingOnly, setChargingOnly] = useState(false);
  const [allowAttachments, setAllowAttachments] = useState(false);

  const persist = async (patch: Record<string, boolean>) => {
    if (!session) return;
    try {
      await mobileApiRequest("/api/v1/mesh/preferences", {
        method: "PATCH",
        token: session.access_token,
        deviceId,
        body: patch,
      });
    } catch {
      // Offline — local toggle state retained until next sync
    }
  };

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Mesh Relay Network</Text>
        </Pressable>

        <GlassCard>
          <View style={styles.row}>
            <Network size={20} color="#a855f7" />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Opt-In Relay Participation</Text>
          </View>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Disabled by default. When enabled, this phone carries opaque encrypted bundles (max 50 MB / 5 hops / 24 h TTL) without ever decrypting messages. Android requires a foreground notification during active relay sessions; iOS suspends background radio discovery.
          </Text>
          <View style={styles.toggleRow}>
            <Text style={[styles.label, { color: tokens.textPrimary }]}>Enable Mesh Relay</Text>
            <Switch
              value={enabled}
              onValueChange={(v) => {
                setEnabled(v);
                void persist({ enabled: v });
              }}
            />
          </View>
          <View style={styles.toggleRow}>
            <Text style={[styles.label, { color: tokens.textPrimary }]}>Relay only on Wi-Fi</Text>
            <Switch
              value={wifiOnly}
              onValueChange={(v) => {
                setWifiOnly(v);
                void persist({ relayOnlyOnWifi: v });
              }}
            />
          </View>
          <View style={styles.toggleRow}>
            <Text style={[styles.label, { color: tokens.textPrimary }]}>Relay only when charging</Text>
            <Switch
              value={chargingOnly}
              onValueChange={(v) => {
                setChargingOnly(v);
                void persist({ relayOnlyWhenCharging: v });
              }}
            />
          </View>
          <View style={styles.toggleRow}>
            <Text style={[styles.label, { color: tokens.textPrimary }]}>Allow attachment bundles</Text>
            <Switch
              value={allowAttachments}
              onValueChange={(v) => {
                setAllowAttachments(v);
                void persist({ allowAttachmentBundles: v });
              }}
            />
          </View>
        </GlassCard>

        <GlassCard>
          <View style={styles.row}>
            <ShieldCheck size={18} color={tokens.success} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Honest Delivery Guarantee</Text>
          </View>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            A relay storing a bundle (`RELAY_STORED`) never marks your message as Delivered. Only the recipient&apos;s `RECIPIENT_PERSISTED` acknowledgement does.
          </Text>
        </GlassCard>
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  title: { fontSize: 15, fontWeight: "700" },
  note: { fontSize: 12, lineHeight: 18, marginBottom: 10 },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8 },
  label: { fontSize: 14, fontWeight: "500" },
});
