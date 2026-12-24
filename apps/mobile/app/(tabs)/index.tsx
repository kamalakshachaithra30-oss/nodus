import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { Bell, MessageSquare, QrCode, Radio, RefreshCw } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { TransportPill } from "@/components/TransportPill";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";

export default function HomeScreen() {
  const router = useRouter();
  const { profile } = useAuth();
  const { conversations, socketConnected, pendingOutboxCount, syncing, syncNow } = useChat();
  const { discoveredPeers, pairedDevices, isNativeAvailable } = useNearby();
  const { tokens } = useTheme();

  const connectedNearby = discoveredPeers.filter((p) => p.connectionState === "connected").length;
  const unreadTotal = conversations.reduce((sum, c) => sum + c.unreadCount, 0);

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.header}>
          <View>
            <Text style={[styles.greeting, { color: tokens.textMuted }]}>Nodus Unified Inbox</Text>
            <Text style={[styles.name, { color: tokens.textPrimary }]}>
              {profile?.displayName ?? "Welcome"}
            </Text>
          </View>
          <Pressable
            onPress={() => router.push("/notifications")}
            style={[styles.iconBtn, { backgroundColor: tokens.glassSurface, borderColor: tokens.glassBorder }]}
          >
            <Bell size={18} color={tokens.textPrimary} />
          </Pressable>
        </View>

        <View style={styles.pillRow}>
          <TransportPill
            mode={connectedNearby > 0 ? "nearby" : socketConnected ? "cloud" : "offline"}
            label={
              connectedNearby > 0
                ? `Nearby · ${connectedNearby} connected`
                : socketConnected
                  ? "Cloud · Synced"
                  : "Offline · Local SQLite"
            }
          />
          {pendingOutboxCount > 0 && (
            <TransportPill mode="offline" label={`${pendingOutboxCount} queued`} />
          )}
        </View>

        <View style={styles.grid}>
          <GlassCard style={styles.stat}>
            <Text style={[styles.statNum, { color: tokens.textPrimary }]}>{unreadTotal}</Text>
            <Text style={[styles.statLabel, { color: tokens.textMuted }]}>Unread</Text>
          </GlassCard>
          <GlassCard style={styles.stat}>
            <Text style={[styles.statNum, { color: tokens.textPrimary }]}>{conversations.length}</Text>
            <Text style={[styles.statLabel, { color: tokens.textMuted }]}>Conversations</Text>
          </GlassCard>
          <GlassCard style={styles.stat}>
            <Text style={[styles.statNum, { color: tokens.textPrimary }]}>{pairedDevices.length}</Text>
            <Text style={[styles.statLabel, { color: tokens.textMuted }]}>Trusted Peers</Text>
          </GlassCard>
        </View>

        <GlassCard>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>Quick Actions</Text>
          <View style={styles.actionGrid}>
            <Pressable onPress={() => router.push("/(tabs)/chats")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <MessageSquare size={18} color={tokens.accent.main} />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Open Chats</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/(tabs)/nearby")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <Radio size={18} color="#06b6d4" />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Nearby Radio</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/pairing")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <QrCode size={18} color={tokens.success} />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>QR Pairing</Text>
            </Pressable>
            <Pressable onPress={() => void syncNow()} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <RefreshCw size={18} color={tokens.warning} />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>{syncing ? "Syncing..." : "Sync Now"}</Text>
            </Pressable>
          </View>
        </GlassCard>

        {!isNativeAvailable && (
          <GlassCard>
            <Text style={[styles.noticeTitle, { color: tokens.warning }]}>Development Build Required for Native Radios</Text>
            <Text style={[styles.noticeBody, { color: tokens.textSecondary }]}>
              The NodusNearby native Kotlin/Swift module is absent in Expo Go. Cloud messaging, offline SQLite, and QR pairing UI run here; build an Expo Dev Client for Bluetooth/Wi-Fi Direct/Network.framework discovery.
            </Text>
          </GlassCard>
        )}
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 18, gap: 16 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  greeting: { fontSize: 12, fontWeight: "600", textTransform: "uppercase", letterSpacing: 1 },
  name: { fontSize: 26, fontWeight: "800" },
  iconBtn: { width: 42, height: 42, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  pillRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  grid: { flexDirection: "row", gap: 10 },
  stat: { flex: 1 },
  statNum: { fontSize: 24, fontWeight: "800" },
  statLabel: { fontSize: 11, fontWeight: "600", marginTop: 2 },
  sectionTitle: { fontSize: 15, fontWeight: "700", marginBottom: 12 },
  actionGrid: { flexDirection: "row", flexWrap: "wrap", gap: 10 },
  actionBtn: { width: "48%", borderRadius: 14, padding: 14, gap: 8 },
  actionText: { fontSize: 13, fontWeight: "600" },
  noticeTitle: { fontSize: 13, fontWeight: "700", marginBottom: 4 },
  noticeBody: { fontSize: 12, lineHeight: 18 },
});
