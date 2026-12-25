import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import {
  Bell,
  Bookmark,
  MessageSquare,
  Network,
  Phone,
  QrCode,
  Radio,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  UsersRound,
} from "lucide-react-native";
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
            <Text style={[styles.greeting, { color: tokens.textMuted }]}>Nodus v1.2.0</Text>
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
            <Text style={[styles.statLabel, { color: tokens.textMuted }]}>Chats</Text>
          </GlassCard>
          <GlassCard style={styles.stat}>
            <Text style={[styles.statNum, { color: tokens.textPrimary }]}>{pairedDevices.length}</Text>
            <Text style={[styles.statLabel, { color: tokens.textMuted }]}>Trusted</Text>
          </GlassCard>
        </View>

        <GlassCard>
          <Text style={[styles.sectionTitle, { color: tokens.textPrimary }]}>Workspace &amp; Tools</Text>
          <View style={styles.actionGrid}>
            <Pressable onPress={() => router.push("/(tabs)/chats")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <MessageSquare size={18} color={tokens.accent.main} />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Chats</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/groups")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <UsersRound size={18} color="#8b5cf6" />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Groups</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/(tabs)/nearby")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <Radio size={18} color="#06b6d4" />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Nearby Radio</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/pairing")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <QrCode size={18} color={tokens.success} />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>QR Pairing</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/ai")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <Sparkles size={18} color="#f59e0b" />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>AI Assistant</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/calls")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <Phone size={18} color="#22c55e" />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Call History</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/bookmarks")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <Bookmark size={18} color="#3b82f6" />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Bookmarks</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/mesh")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <Network size={18} color="#a855f7" />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Mesh Relay</Text>
            </Pressable>
            <Pressable onPress={() => router.push("/security")} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <ShieldCheck size={18} color="#10b981" />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>Security</Text>
            </Pressable>
            <Pressable onPress={() => void syncNow()} style={[styles.actionBtn, { backgroundColor: tokens.inputBg }]}>
              <RefreshCw size={18} color={tokens.warning} />
              <Text style={[styles.actionText, { color: tokens.textPrimary }]}>{syncing ? "Syncing..." : "Sync Now"}</Text>
            </Pressable>
          </View>
        </GlassCard>

        {!isNativeAvailable && (
          <GlassCard>
            <Text style={[styles.noticeTitle, { color: tokens.warning }]}>Native Nearby Radios Status</Text>
            <Text style={[styles.noticeBody, { color: tokens.textSecondary }]}>
              Bluetooth/Wi-Fi Direct discovery requires an Android dev/release build with NodusNearby native code. Cloud messaging, Groups, Calls, AI, Bookmarks, and offline SQLite work everywhere.
            </Text>
          </GlassCard>
        )}
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 18, gap: 16, paddingBottom: 28 },
  header: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  greeting: { fontSize: 12, fontWeight: "700", textTransform: "uppercase", letterSpacing: 1 },
  name: { fontSize: 26, fontWeight: "800" },
  iconBtn: { width: 42, height: 42, borderRadius: 14, borderWidth: 1, alignItems: "center", justifyContent: "center" },
  pillRow: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  grid: { flexDirection: "row", gap: 10 },
  stat: { flex: 1 },
  statNum: { fontSize: 24, fontWeight: "800" },
  statLabel: { fontSize: 11, fontWeight: "600", marginTop: 2 },
  sectionTitle: { fontSize: 15, fontWeight: "700", marginBottom: 12 },
  actionGrid: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between", gap: 10 },
  actionBtn: { width: "48%", borderRadius: 14, padding: 14, gap: 8 },
  actionText: { fontSize: 13, fontWeight: "700" },
  noticeTitle: { fontSize: 13, fontWeight: "700", marginBottom: 4 },
  noticeBody: { fontSize: 12, lineHeight: 18 },
});
