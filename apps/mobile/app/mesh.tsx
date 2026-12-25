import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, RefreshControl, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Activity, ChevronLeft, Database, Network, ShieldCheck, Trash2 } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import {
  enforceMeshStorageQuota,
  getDetailedMeshDiagnostics,
  pruneExpiredMeshBundles,
  type DetailedMeshDiagnostics,
} from "@/lib/db/mesh-sqlite";
import { MESH_MAX_STORAGE_BYTES, selectOptimalTransport } from "@/lib/mesh-router";

interface MeshPrefsResponse {
  enabled?: boolean;
  relayOnlyOnWifi?: boolean;
  relayOnlyWhenCharging?: boolean;
  allowAttachmentBundles?: boolean;
}

export default function MeshSettingsScreen() {
  const router = useRouter();
  const { user, session, deviceId } = useAuth();
  const { socketConnected, pendingOutboxCount } = useChat();
  const { discoveredPeers, pairedDevices } = useNearby();
  const { tokens } = useTheme();
  const [enabled, setEnabled] = useState(false); // Strictly opt-in!
  const [wifiOnly, setWifiOnly] = useState(true);
  const [chargingOnly, setChargingOnly] = useState(false);
  const [allowAttachments, setAllowAttachments] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [diag, setDiag] = useState<DetailedMeshDiagnostics | null>(null);

  const connectedPeersCount = discoveredPeers.filter((p) => p.connectionState === "connected").length;
  const activeRoute = selectOptimalTransport({
    internetConnected: socketConnected,
    hasDirectNearbyPeer: connectedPeersCount > 0,
    meshRelayEnabled: enabled,
    hasConnectedRelayPeer: connectedPeersCount > 0,
  });

  const loadState = useCallback(async () => {
    setRefreshing(true);
    try {
      if (user?.id) {
        const local = await getDetailedMeshDiagnostics(user.id, MESH_MAX_STORAGE_BYTES).catch(() => null);
        if (local) setDiag(local);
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
      // Offline — keep local state and real SQLite diagnostics visible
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

  const handleCleanup = async () => {
    if (!user?.id) return;
    const expiredRemoved = await pruneExpiredMeshBundles(user.id);
    const quotaEvicted = await enforceMeshStorageQuota(user.id, MESH_MAX_STORAGE_BYTES);
    const updated = await getDetailedMeshDiagnostics(user.id, MESH_MAX_STORAGE_BYTES);
    setDiag(updated);
    Alert.alert(
      "Relay Queue Cleaned",
      `Removed ${expiredRemoved} expired bundle(s) and evicted ${quotaEvicted} bundle(s) over quota. Your own unsent outgoing messages are untouched.`
    );
  };

  const expiryLabel = diag?.earliestExpiryMs
    ? `${Math.max(0, Math.round((diag.earliestExpiryMs - Date.now()) / 60_000))} min`
    : "None queued";

  const routeLabel =
    activeRoute === "cloud"
      ? "Internet (Cloud)"
      : activeRoute === "nearby_native"
        ? "Direct Nearby P2P"
        : activeRoute === "mesh_relay"
          ? "Store-and-Forward Relay"
          : "Local Offline Queue";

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
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Mesh Relay & Diagnostics</Text>
        </Pressable>

        {/* Live Transport Diagnostics */}
        <GlassCard>
          <View style={styles.row}>
            <Activity size={18} color={tokens.accent.main} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Live Transport Diagnostics</Text>
          </View>
          <Text style={[styles.metric, { color: tokens.textPrimary }]}>Active route: {routeLabel}</Text>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Discovered peers: {discoveredPeers.length} · Connected peers: {connectedPeersCount} · Trusted paired: {pairedDevices.length}
          </Text>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            SQLite outgoing queue: {pendingOutboxCount} message(s) waiting for sync
          </Text>
        </GlassCard>

        {/* Opt-In Controls */}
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

        {/* Real SQLite Store-and-Forward Queue */}
        <GlassCard>
          <View style={styles.row}>
            <Database size={18} color={tokens.accent.main} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Local Store-and-Forward Queue</Text>
          </View>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Bundles: {diag?.totalBundles ?? 0} ({diag?.ownOutgoingBundles ?? 0} own · {diag?.relayBundles ?? 0} relay · {diag?.expiredRelayCount ?? 0} expired)
          </Text>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Storage: {((diag?.totalBytes ?? 0) / 1024).toFixed(1)} KB / {((diag?.quotaBytes ?? MESH_MAX_STORAGE_BYTES) / (1024 * 1024)).toFixed(0)} MB · Next expiry: {expiryLabel} · ACKs cached: {diag?.totalAcks ?? 0}
          </Text>
          <Pressable
            onPress={() => void handleCleanup()}
            style={[styles.pruneBtn, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          >
            <Trash2 size={14} color={tokens.textPrimary} />
            <Text style={[styles.pruneText, { color: tokens.textPrimary }]}>Prune Expired &amp; Enforce Quota</Text>
          </Pressable>
        </GlassCard>

        <GlassCard>
          <View style={styles.row}>
            <ShieldCheck size={18} color={tokens.success} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Honest Delivery Guarantee</Text>
          </View>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            A relay storing a bundle (RELAY_STORED) never marks your message as Delivered or Read. Only the final recipient&apos;s RECIPIENT_PERSISTED acknowledgement advances ticks. Group mesh relaying is not enabled yet until group key-epoch fan-out is audited on multi-hop hardware.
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
  metric: { fontSize: 14, fontWeight: "700", marginBottom: 4 },
  note: { fontSize: 12, lineHeight: 18, marginBottom: 6 },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingVertical: 8 },
  label: { fontSize: 14, fontWeight: "500" },
  pruneBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 12, borderWidth: 1, paddingVertical: 10, marginTop: 4 },
  pruneText: { fontSize: 13, fontWeight: "600" },
});
