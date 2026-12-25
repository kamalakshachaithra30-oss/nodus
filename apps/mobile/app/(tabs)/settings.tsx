import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import {
  AlertCircle,
  Bell,
  Bookmark,
  Database,
  Download,
  LogOut,
  Moon,
  Network,
  Phone,
  RefreshCw,
  Shield,
  Sparkles,
  Sun,
  Trash2,
  User,
  UsersRound,
} from "lucide-react-native";
import type { AccentColor, AndroidUpdateCheckResponse } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useChat } from "@/context/ChatContext";
import { useTheme } from "@/context/ThemeContext";
import {
  checkForAndroidUpdate,
  downloadVerifyAndInstallApk,
  getInstalledAndroidVersion,
} from "@/lib/app-updater";
import {
  DEFAULT_NOTIFICATION_PREFS,
  loadNotificationPrefs,
  saveNotificationPrefs,
  type NotificationPrivacyPrefs,
} from "@/lib/notification-prefs";
import {
  openSystemNotificationSettings,
  sendTestLocalNotification,
} from "@/lib/notifications";
import type { MobileStorageStats } from "@/lib/db/sqlite";
import { ACCENT_PALETTES } from "@/lib/theme";

const ACCENTS: AccentColor[] = ["cobalt", "violet", "cyan", "emerald", "amber", "rose"];

export default function SettingsTabScreen() {
  const router = useRouter();
  const { profile, deviceId, signOut } = useAuth();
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
  const [checkingUpdate, setCheckingUpdate] = useState(false);
  const [updatingApp, setUpdatingApp] = useState(false);
  const [updateStage, setUpdateStage] = useState<string | null>(null);
  const [updatePct, setUpdatePct] = useState(0);
  const [updateInfo, setUpdateInfo] = useState<AndroidUpdateCheckResponse | null>(null);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrivacyPrefs>(DEFAULT_NOTIFICATION_PREFS);
  const installedVer = getInstalledAndroidVersion();

  useEffect(() => {
    void loadNotificationPrefs().then(setNotifPrefs);
  }, []);

  const toggleNotifPref = useCallback(
    (key: keyof NotificationPrivacyPrefs, value: boolean) => {
      setNotifPrefs((prev) => ({ ...prev, [key]: value }));
      void saveNotificationPrefs({ [key]: value }).then(setNotifPrefs);
    },
    []
  );

  const handleCheckUpdate = async () => {
    setCheckingUpdate(true);
    try {
      const res = await checkForAndroidUpdate("production");
      setUpdateInfo(res);
      if (!res) {
        Alert.alert("Updates", "In-app APK updates are supported on Android.");
      } else if (!res.updateAvailable) {
        Alert.alert(
          "Up to date",
          res.latest
            ? `You are on v${installedVer.versionName} (build ${installedVer.versionCode}). Latest production is v${res.latest.versionName} (build ${res.latest.versionCode}).`
            : `You are on v${installedVer.versionName} (build ${installedVer.versionCode}). No production update published yet.`
        );
      }
    } catch (err) {
      Alert.alert("Update check failed", err instanceof Error ? err.message : "Could not reach server.");
    } finally {
      setCheckingUpdate(false);
    }
  };

  const handleInstallUpdate = async () => {
    if (!updateInfo?.latest) return;
    setUpdatingApp(true);
    setUpdatePct(0);
    try {
      await downloadVerifyAndInstallApk(updateInfo.latest.id, deviceId, {
        onStage: (s) =>
          setUpdateStage(
            s === "authorizing"
              ? "Authorizing..."
              : s === "downloading"
                ? "Downloading APK..."
                : s === "verifying"
                  ? "Verifying SHA-256..."
                  : "Opening installer..."
          ),
        onProgress: (f) => setUpdatePct(Math.round(f * 100)),
      });
      setUpdateStage(null);
    } catch (err) {
      setUpdateStage(null);
      Alert.alert("Update failed", err instanceof Error ? err.message : "Could not install update.");
    } finally {
      setUpdatingApp(false);
    }
  };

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
          <Text style={[styles.section, { color: tokens.textPrimary }]}>App Updates</Text>
          <Text style={[styles.sub, { color: tokens.textMuted, marginBottom: 10 }]}>
            Installed: v{installedVer.versionName} (versionCode {installedVer.versionCode})
          </Text>
          <Pressable
            disabled={checkingUpdate || updatingApp}
            onPress={() => void handleCheckUpdate()}
            style={styles.row}
          >
            <RefreshCw size={18} color={tokens.accent.main} />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
              {checkingUpdate ? "Checking for updates..." : "Check for Updates"}
            </Text>
          </Pressable>
          {updateInfo?.updateAvailable && updateInfo.latest && (
            <View style={{ marginTop: 12, gap: 6 }}>
              <Text style={[styles.rowTitle, { color: tokens.accent.main }]}>
                New: v{updateInfo.latest.versionName} ({(updateInfo.latest.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB)
              </Text>
              {updateInfo.latest.releaseNotes ? (
                <Text style={[styles.sub, { color: tokens.textSecondary }]}>
                  {updateInfo.latest.releaseNotes}
                </Text>
              ) : null}
              <Pressable
                disabled={updatingApp}
                onPress={() => void handleInstallUpdate()}
                style={[styles.modeBtn, { backgroundColor: tokens.accent.main, justifyContent: "center", marginTop: 4 }]}
              >
                <Download size={15} color="#fff" />
                <Text style={{ color: "#fff", fontWeight: "700", fontSize: 13 }}>
                  {updatingApp ? `${updateStage ?? "Updating"} (${updatePct}%)` : "Download & Install"}
                </Text>
              </Pressable>
            </View>
          )}
        </GlassCard>

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Notification Privacy</Text>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Show message previews</Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                Display message text in notifications
              </Text>
            </View>
            <Switch
              value={notifPrefs.showPreviews}
              onValueChange={(v) => toggleNotifPref("showPreviews", v)}
              trackColor={{ false: tokens.glassBorder, true: tokens.accent.main }}
            />
          </View>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Sender name only</Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                Always show &quot;New message&quot; instead of text
              </Text>
            </View>
            <Switch
              value={notifPrefs.senderNameOnly}
              onValueChange={(v) => toggleNotifPref("senderNameOnly", v)}
              trackColor={{ false: tokens.glassBorder, true: tokens.accent.main }}
            />
          </View>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Hide content on lock screen</Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                Redacts sensitive text while device is locked
              </Text>
            </View>
            <Switch
              value={notifPrefs.hideLockScreenContent}
              onValueChange={(v) => toggleNotifPref("hideLockScreenContent", v)}
              trackColor={{ false: tokens.glassBorder, true: tokens.accent.main }}
            />
          </View>
          <View style={styles.toggleRow}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Group notifications</Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                Alerts for group and channel conversations
              </Text>
            </View>
            <Switch
              value={notifPrefs.groupNotificationsEnabled}
              onValueChange={(v) => toggleNotifPref("groupNotificationsEnabled", v)}
              trackColor={{ false: tokens.glassBorder, true: tokens.accent.main }}
            />
          </View>
          <View style={styles.toggleRow}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Notification sound</Text>
            <Switch
              value={notifPrefs.soundEnabled}
              onValueChange={(v) => toggleNotifPref("soundEnabled", v)}
              trackColor={{ false: tokens.glassBorder, true: tokens.accent.main }}
            />
          </View>
          <View style={styles.toggleRow}>
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Vibration</Text>
            <Switch
              value={notifPrefs.vibrationEnabled}
              onValueChange={(v) => toggleNotifPref("vibrationEnabled", v)}
              trackColor={{ false: tokens.glassBorder, true: tokens.accent.main }}
            />
          </View>
          <Pressable
            onPress={() => void openSystemNotificationSettings()}
            style={[styles.row, { marginTop: 8 }]}
          >
            <Bell size={18} color={tokens.accent.main} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>
                Android Channel &amp; System Settings
              </Text>
              <Text style={[styles.sub, { color: tokens.textMuted }]}>
                Android manages channel sound, importance &amp; runtime permission directly
              </Text>
            </View>
          </Pressable>
        </GlassCard>

        <GlassCard>
          <Pressable
            onPress={() => router.push("/groups")}
            style={[styles.row, { marginBottom: 14 }]}
          >
            <UsersRound size={18} color="#8b5cf6" />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Groups &amp; Communities</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/bookmarks")}
            style={[styles.row, { marginBottom: 14 }]}
          >
            <Bookmark size={18} color={tokens.accent.main} />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Saved Messages</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/ai")}
            style={[styles.row, { marginBottom: 14 }]}
          >
            <Sparkles size={18} color="#f59e0b" />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>AI Assistant</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/mesh")}
            style={[styles.row, { marginBottom: 14 }]}
          >
            <Network size={18} color="#a855f7" />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Mesh Relay Network</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/security")}
            style={[styles.row, { marginBottom: 14 }]}
          >
            <Shield size={18} color="#10b981" />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Trust &amp; Security</Text>
          </Pressable>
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
          <Pressable
            onPress={() => {
              void sendTestLocalNotification().then((ok) => {
                if (!ok) Alert.alert("Permission required", "Enable notifications for Nodus in Android Settings.");
              });
            }}
            style={[styles.row, { marginBottom: 14 }]}
          >
            <Bell size={18} color={tokens.success} />
            <Text style={[styles.rowTitle, { color: tokens.textPrimary }]}>Send Test Notification</Text>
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
  toggleRow: { flexDirection: "row", alignItems: "center", gap: 12, paddingVertical: 6 },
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
