import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Database, Network, ShieldCheck, Trash2 } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import {
  getLocalMeshQueueStats,
  pruneExpiredMeshBundles,
  type LocalMeshQueueStats,
} from "@/lib/db/mesh-sqlite";

interface MeshPrefsResponse {
  enabled?: boolean;
  relayOnlyOnWifi?: boolean;
  relayOnlyWhenCharging?: boolean;
  allowAttachmentBundles?: boolean;
}

export default function MeshSettingsScreen() {
  const router = useRouter();
  const { user, session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [enabled, setEnabled] = useState(false); // Strictly opt-in!
  const [wifiOnly, setWifiOnly] = useState(true);
  const [chargingOnly, setChargingOnly] = useState(false);
  const [allowAttachments, setAllowAttachments] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [stats, setStats] = useState<LocalMeshQueueStats | null>(null);

  const loadState = useCallback(async () => {
    setRefreshing(true);
    try {
      if (user?.id) {
        const local = await getLocalMeshQueueStats(user.id).catch(() => null);
        if (local) setStats(local);
      }
      if (session) {
        const res = await mobileApiRequest<{ preferences: MeshPrefsResponse }>(
          "/api/v1/mesh/preferences",
          { token: session.access_token, deviceId }
        );
        const p = res.preferences;
        if (typeof p.enabled === "boolean") setEnabled(p.enabled);
        if (typeof p.relayOnlyOnWifi === "boolean") setWifiOnly(p.relayOnlyOnWifi);
        if (typeof p.relayOnlyWhenCharging === "boolean") setChargingOnly(p.relayOnlyWhenCharging);
        if (typeof p.allowAttachmentBundles === "boolean") setAllowAttachments(p.allowAttachmentBundles);
      }
    } catch {
      // Offline — keep local state and SQLite stats visible
    } finally {
      setRefreshing(false);
    }
  }, [user?.id, session, deviceId]);

  useEffect(() => {
    void loadState();
  }, [loadState]);

  const persist = async (patch: Record<string, boolean>) => {
    if (!session) return;
    try {
      await mobileApiRequest("/api/v1/mesh/preferences", {
        method: "PATCH",
        token: session.access_token,
        deviceId,
        body: patch,
      });
    } catch (err) {
      Alert.alert(
        "Sync pending",
        err instanceof Error
          ? `Saved locally for now: ${err.message}`
          : "Offline — preference will apply once online."
      );
    }
  };

  const handlePrune = async () => {
    if (!user?.id) return;
    const removed = await pruneExpiredMeshBundles(user.id);
    const updated = await getLocalMeshQueueStats(user.id);
    setStats(updated);
    Alert.alert("Relay Queue Cleaned", `Removed ${removed} expired third-party relay bundle(s). Your own unsent messages are untouched.`);
  };

  return (
    <GradientScreen>
      <ScrollView
        contentContainerStyle={styles.content}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => void loadState()} tintColor={tokens.accent.main} />
        }
      >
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
            <Database size={18} color={tokens.accent.main} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Local Store-and-Forward Queue</Text>
          </View>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Total bundles: {stats?.totalBundles ?? 0} ({stats?.ownOutgoingBundles ?? 0} own · {stats?.relayBundles ?? 0} relay) · Size: {((stats?.totalBytes ?? 0) / 1024).toFixed(1)} KB · ACKs cached: {stats?.totalAcks ?? 0}
          </Text>
          <Pressable
            onPress={() => void handlePrune()}
            style={[styles.pruneBtn, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          >
            <Trash2 size={14} color={tokens.textPrimary} />
            <Text style={[styles.pruneText, { color: tokens.textPrimary }]}>Prune Expired Relay Bundles</Text>
          </Pressable>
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
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  title: { fontSize: 15, fontWeight: "700" },
  note: { fontSize: 12, lineHeight: 18, marginBottom: 10 },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8 },
  label: { fontSize: 14, fontWeight: "500" },
  pruneBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 12, borderWidth: 1, paddingVertical: 10, marginTop: 4 },
  pruneText: { fontSize: 13, fontWeight: "600" },
});
