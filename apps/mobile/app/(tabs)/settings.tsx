import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import {
  AlertCircle,
  Bell,
  Database,
  LogOut,
  Moon,
  Phone,
  RefreshCw,
  Shield,
  Sun,
  Trash2,
  User,
} from "lucide-react-native";
import type { AccentColor } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useTheme } from "@/context/ThemeContext";
import type { MobileStorageStats } from "@/lib/db/sqlite";
import { ACCENT_PALETTES } from "@/lib/theme";

const ACCENTS: AccentColor[] = ["cobalt", "violet", "cyan", "emerald", "amber", "rose"];

export default function SettingsTabScreen() {
  const router = useRouter();
  const { profile, signOut } = useAuth();
  const {
    pendingOutboxCount,
    failedOutboxCount,
    syncing,
    syncNow,
    retryAllFailed,
    getStorageStats,
    clearCacheOnly,
  } = useChat();
  const { mode, setMode, accentColor, setAccentColor, tokens } = useTheme();
  const [stats, setStats] = useState<MobileStorageStats | null>(null);

  const loadStats = useCallback(async () => {
    setStats(await getStorageStats());
  }, [getStorageStats]);

  useEffect(() => {
    void loadStats();
  }, [loadStats, pendingOutboxCount, failedOutboxCount, syncing]);

  const handleClearCache = () => {
    Alert.alert(
      "Clear disposable cache?",
      "This removes cached synced messages, contacts, and call history. Your pending/failed offline messages and drafts are safely preserved.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Clear Cache",
          style: "destructive",
          onPress: () => {
            void clearCacheOnly().then(() => {
              void loadStats();
              Alert.alert("Cache cleared", "Disposable cache cleared; pending queue preserved.");
            });
          },
        },
      ]
    );
  };

  const handleLogout = () => {
    const warning =
      pendingOutboxCount > 0
        ? `You have ${pendingOutboxCount} unsent offline message(s). Wipe local data or keep them queued?`
        : "Sign out of this device?";
    Alert.alert("Sign out", warning, [
      { text: "Cancel", style: "cancel" },
      { text: "Keep local & sign out", onPress: () => void signOut(false) },
      { text: "Wipe local & sign out", style: "destructive", onPress: () => void signOut(true) },
    ]);
  };

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <Text style={[styles.title, { color: tokens.textPrimary }]}>Settings</Text>

        <GlassCard>
          <Pressable onPress={() => router.push("/profile")} style={styles.row}>
            <User size={18} color={tokens.accent.main} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
                {profile?.displayName ?? "Profile"}
              </Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                @{profile?.username ?? "account"}
              </Text>
            </View>
          </Pressable>
        </GlassCard>

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Appearance</Text>
          <View style={styles.modeRow}>
            <Pressable
              onPress={() => setMode(mode === "dark" ? "light" : "dark")}
              style={[styles.modeBtn, { backgroundColor: tokens.inputBg }]}
            >
              {tokens.isDark ? (
                <Moon size={16} color={tokens.textPrimary} />
              ) : (
                <Sun size={16} color={tokens.textPrimary} />
              )}
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Theme: {mode}</Text>
            </Pressable>
          </View>
          <View style={styles.accentRow}>
            {ACCENTS.map((a) => (
              <Pressable
                key={a}
                onPress={() => setAccentColor(a)}
                style={[
                  styles.swatch,
                  {
                    backgroundColor: ACCENT_PALETTES[a].main,
                    borderWidth: accentColor === a ? 3 : 0,
                    borderColor: tokens.textPrimary,
                  },
                ]}
              />
            ))}
          </View>
        </GlassCard>

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>
            Storage, Cache & Sync
          </Text>
          {stats && (
            <View style={[styles.statsBox, { backgroundColor: tokens.inputBg }]}>
              <Database size={14} color={tokens.accent.main} />
              <Text style={[styles.statsText, { color: tokens.textSecondary }]}>
                {stats.cachedConversations} chats · {stats.cachedMessages} msgs ·{" "}
                {stats.cachedContacts} contacts · {stats.cachedCalls} calls
              </Text>
            </View>
          )}
          <Pressable
            onPress={() => void syncNow().then(loadStats)}
            style={[styles.row, { marginTop: 12 }]}
          >
            <RefreshCw size={18} color={tokens.accent.main} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
                {syncing ? "Synchronizing..." : "Sync Now"}
              </Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                {pendingOutboxCount} pending · {failedOutboxCount} failed in SQLite outbox
              </Text>
            </View>
          </Pressable>
          {failedOutboxCount > 0 && (
            <Pressable
              onPress={() => void retryAllFailed().then(loadStats)}
              style={[styles.row, { marginTop: 12 }]}
            >
              <AlertCircle size={18} color={tokens.danger} />
              <Text style={[styles.rowTitle, { color: tokens.danger }]}>
                Retry {failedOutboxCount} Failed Message(s)
              </Text>
            </Pressable>
          )}
          <Pressable onPress={handleClearCache} style={[styles.row, { marginTop: 12 }]}>
            <Trash2 size={18} color={tokens.textSecondary} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
                Clear Disposable Cache
              </Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                Keeps pending offline messages & drafts safe
              </Text>
            </View>
          </Pressable>
        </GlassCard>

        <GlassCard>
          <Pressable
            onPress={() => router.push("/calls")}
            style={[styles.row, { marginBottom: 14 }]}
          >
            <Phone size={18} color={tokens.accent.main} />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Call History</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/notifications")}
            style={[styles.row, { marginBottom: 14 }]}
          >
            <Bell size={18} color={tokens.accent.main} />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Notifications</Text>
          </Pressable>
          <View style={styles.row}>
            <Shield size={18} color={tokens.success} />
            <Text style={[styles.sub, { color: tokens.textSecondary, flex: 1 }]}>
              Tokens & identity keys live in Keychain / Keystore. Transport links are encrypted;
              SQLCipher encryption-at-rest for SQLite remains open for future hardening.
            </Text>
          </View>
        </GlassCard>

        <Pressable onPress={handleLogout} style={[styles.logoutBtn, { borderColor: tokens.danger }]}>
          <LogOut size={16} color={tokens.danger} />
          <Text style={[styles.logoutText, { color: tokens.danger }]}>Sign Out</Text>
        </Pressable>
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  title: { fontSize: 28, fontWeight: "800" },
  section: { fontSize: 15, fontWeight: "700", marginBottom: 10 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  rowTitle: { fontSize: 15, fontWeight: "600" },
  sub: { fontSize: 12, marginTop: 2 },
  statsBox: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 10, paddingHorizontal: 10, paddingVertical: 8 },
  statsText: { fontSize: 12, flex: 1 },
  modeRow: { flexDirection: "row", gap: 10, marginBottom: 12 },
  modeBtn: { flexDirection: "row", alignItems: "center", gap: 8, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 10 },
  accentRow: { flexDirection: "row", gap: 12 },
  swatch: { width: 32, height: 32, borderRadius: 16 },
  logoutBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 8, borderWidth: 1, borderRadius: 14, paddingVertical: 14 },
  logoutText: { fontSize: 15, fontWeight: "700" },
});
