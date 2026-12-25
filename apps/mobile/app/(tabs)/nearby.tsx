import React from "react";
import { Alert, Pressable, ScrollView, Share, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Bluetooth, Network, QrCode, Radio, Share2, ShieldCheck, Trash2, Wifi } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";

export default function NearbyTabScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const {
    isNativeAvailable,
    radioStatus,
    advertising,
    discovering,
    discoveredPeers,
    pairedDevices,
    pendingRequest,
    identityFingerprint,
    lastError,
    requestPermissions,
    openSettings,
    startAdvertising,
    stopAdvertising,
    startDiscovery,
    stopDiscovery,
    connectToPeer,
    respondToRequest,
    disconnectAll,
    revokePairedDevice,
  } = useNearby();

  const toggleAdvertise = async () => {
    try {
      if (advertising) await stopAdvertising();
      else await startAdvertising(true, "cluster");
    } catch (err) {
      Alert.alert("Cannot advertise", err instanceof Error ? err.message : "Enable Bluetooth/Wi-Fi and grant permissions.");
    }
  };

  const toggleDiscover = async () => {
    try {
      if (discovering) await stopDiscovery();
      else await startDiscovery(true, "cluster");
    } catch (err) {
      Alert.alert("Cannot scan", err instanceof Error ? err.message : "Enable Bluetooth/Wi-Fi and grant permissions.");
    }
  };

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <Text style={[styles.title, { color: tokens.textPrimary }]}>Nearby</Text>
          <Pressable onPress={() => router.push("/pairing")} style={[styles.qrBtn, { backgroundColor: tokens.accent.soft }]}>
            <QrCode size={18} color={tokens.accent.main} />
            <Text style={[styles.qrText, { color: tokens.accent.main }]}>QR Pair</Text>
          </Pressable>
        </View>

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Radio & Permission Status</Text>
          <View style={styles.statusRow}>
            <Bluetooth size={16} color={radioStatus?.bluetooth === "on" ? tokens.success : tokens.warning} />
            <Text style={[styles.body, { color: tokens.textSecondary }]}>
              Bluetooth: {radioStatus?.bluetooth ?? "checking..."}
            </Text>
          </View>
          <View style={styles.statusRow}>
            <Wifi size={16} color={radioStatus?.wifi === "on" ? tokens.success : tokens.warning} />
            <Text style={[styles.body, { color: tokens.textSecondary }]}>
              Wi-Fi: {radioStatus?.wifi ?? "checking..."} · Wi-Fi Aware: {radioStatus?.wifiAware ?? "unsupported"}
            </Text>
          </View>
          {identityFingerprint && (
            <Pressable
              onPress={() => void Share.share({ message: `Nodus Nearby safety fingerprint: ${identityFingerprint}` })}
              style={styles.statusRow}
            >
              <ShieldCheck size={16} color={tokens.accent.main} />
              <Text style={[styles.mono, { color: tokens.textMuted, flex: 1 }]}>{identityFingerprint}</Text>
              <Share2 size={14} color={tokens.textMuted} />
            </Pressable>
          )}
          <View style={styles.btnRow}>
            <Pressable onPress={() => void requestPermissions()} style={[styles.smallBtn, { backgroundColor: tokens.accent.main }]}>
              <Text style={styles.smallBtnText}>Grant Permissions</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/mesh")} style={[styles.smallBtn, { backgroundColor: "rgba(168,85,247,0.22)" }]}>
              <View style={{ flexDirection: "row", alignItems: "center", gap: 4 }}>
                <Network size={13} color="#c084fc" />
                <Text style={[styles.smallBtnText, { color: "#e9d5ff" }]}>Mesh Relay</Text>
              </View>
            </Pressable>
            <Pressable onPress={() => void openSettings("bluetooth")} style={[styles.smallBtn, { backgroundColor: tokens.inputBg }]}>
              <Text style={[styles.smallBtnText, { color: tokens.textPrimary }]}>BT Settings</Text>
            </Pressable>
            <Pressable onPress={() => void openSettings("wifi")} style={[styles.smallBtn, { backgroundColor: tokens.inputBg }]}>
              <Text style={[styles.smallBtnText, { color: tokens.textPrimary }]}>Wi-Fi Settings</Text>
            </Pressable>
          </View>
        </GlassCard>

        {lastError && (
          <GlassCard>
            <Text style={[styles.errTitle, { color: tokens.danger }]}>{lastError.code}</Text>
            <Text style={[styles.body, { color: tokens.textSecondary }]}>{lastError.message}</Text>
          </GlassCard>
        )}

        {pendingRequest && (
          <GlassCard strong>
            <Text style={[styles.section, { color: tokens.textPrimary }]}>Incoming Nearby Request</Text>
            <Text style={[styles.body, { color: tokens.textSecondary }]}>
              Device: {pendingRequest.endpointName} · Verify code: {pendingRequest.authDigits}
            </Text>
            <View style={styles.btnRow}>
              <Pressable onPress={() => void respondToRequest(true)} style={[styles.smallBtn, { backgroundColor: tokens.success }]}>
                <Text style={styles.smallBtnText}>Accept</Text>
              </Pressable>
              <Pressable onPress={() => void respondToRequest(false)} style={[styles.smallBtn, { backgroundColor: tokens.danger }]}>
                <Text style={styles.smallBtnText}>Reject</Text>
              </Pressable>
            </View>
          </GlassCard>
        )}

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Active Radio Session</Text>
          <Text style={[styles.note, { color: tokens.textMuted }]}>
            {isNativeAvailable
              ? "Android uses Google Nearby Connections with a foreground notification; iOS uses Network.framework P2P (active foreground only)."
              : "Native radio module not loaded in Expo Go. Use an Expo development build on real Android/iOS hardware."}
          </Text>
          <View style={styles.btnRow}>
            <Pressable onPress={() => void toggleAdvertise()} style={[styles.smallBtn, { backgroundColor: advertising ? tokens.success : tokens.accent.main }]}>
              <Text style={styles.smallBtnText}>{advertising ? "Stop Advertising" : "Advertise"}</Text>
            </Pressable>
            <Pressable onPress={() => void toggleDiscover()} style={[styles.smallBtn, { backgroundColor: discovering ? tokens.success : tokens.accent.main }]}>
              <Text style={styles.smallBtnText}>{discovering ? "Stop Scanning" : "Discover"}</Text>
            </Pressable>
            <Pressable onPress={() => void disconnectAll()} style={[styles.smallBtn, { backgroundColor: tokens.inputBg }]}>
              <Text style={[styles.smallBtnText, { color: tokens.danger }]}>Stop All</Text>
            </Pressable>
          </View>
        </GlassCard>

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Discovered Anonymous Peers ({discoveredPeers.length})</Text>
          {discoveredPeers.length === 0 ? (
            <Text style={[styles.note, { color: tokens.textMuted }]}>No nearby devices discovered yet.</Text>
          ) : (
            discoveredPeers.map((peer) => (
              <View key={peer.endpointId} style={styles.peerRow}>
                <Radio size={16} color={peer.connectionState === "connected" ? tokens.success : "#06b6d4"} />
                <View style={{ flex: 1 }}>
                  <Text style={[styles.peerName, { color: tokens.textPrimary }]}>{peer.endpointName}</Text>
                  <Text style={[styles.note, { color: tokens.textMuted }]}>
                    {peer.platform} · {peer.medium} · {peer.connectionState}
                  </Text>
                </View>
                {peer.connectionState === "discovered" && (
                  <Pressable onPress={() => void connectToPeer(peer.endpointId)} style={[styles.connectBtn, { backgroundColor: tokens.accent.main }]}>
                    <Text style={styles.smallBtnText}>Connect</Text>
                  </Pressable>
                )}
              </View>
            ))
          )}
        </GlassCard>

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Trusted Paired Devices ({pairedDevices.length})</Text>
          {pairedDevices.length === 0 ? (
            <Text style={[styles.note, { color: tokens.textMuted }]}>No paired devices yet.</Text>
          ) : (
            pairedDevices.map((d) => (
              <View key={d.id} style={styles.peerRow}>
                <View style={{ flex: 1 }}>
                  <Text style={[styles.peerName, { color: tokens.textPrimary }]}>{d.peerDeviceName}</Text>
                  <Text style={[styles.note, { color: tokens.textMuted }]}>{d.peerPlatform} · {d.safetyFingerprint}</Text>
                </View>
                <Pressable
                  onPress={() =>
                    Alert.alert(
                      "Revoke paired device?",
                      `Remove trust for "${d.peerDeviceName}"? It will no longer be treated as a verified nearby peer.`,
                      [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Revoke",
                          style: "destructive",
                          onPress: () => void revokePairedDevice(d.id),
                        },
                      ]
                    )
                  }
                >
                  <Trash2 size={16} color={tokens.danger} />
                </Pressable>
              </View>
            ))
          )}
        </GlassCard>
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  title: { fontSize: 28, fontWeight: "800" },
  qrBtn: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, paddingVertical: 8, borderRadius: 12 },
  qrText: { fontSize: 13, fontWeight: "700" },
  section: { fontSize: 15, fontWeight: "700", marginBottom: 8 },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  body: { fontSize: 13 },
  mono: { fontSize: 11, fontFamily: "monospace" },
  note: { fontSize: 12, lineHeight: 17, marginBottom: 10 },
  btnRow: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 8 },
  smallBtn: { borderRadius: 10, paddingHorizontal: 12, paddingVertical: 9 },
  connectBtn: { borderRadius: 10, paddingHorizontal: 10, paddingVertical: 6 },
  smallBtnText: { color: "#fff", fontSize: 12, fontWeight: "700" },
  errTitle: { fontSize: 13, fontWeight: "800", marginBottom: 4 },
  peerRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  peerName: { fontSize: 14, fontWeight: "600" },
});
