import React, { useCallback, useEffect, useRef, useState } from "react";
import { Alert, AppState, Modal, Platform, Pressable, StyleSheet, Text, View } from "react-native";
import * as SecureStore from "expo-secure-store";
import { Download, ShieldCheck, X } from "lucide-react-native";
import type { AndroidUpdateCheckResponse } from "@nodus/shared-types";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import {
  checkForAndroidUpdate,
  downloadVerifyAndInstallApk,
} from "@/lib/app-updater";
import { showAppUpdateNotification } from "@/lib/notifications";

const LAST_NOTIFIED_VERSION_KEY = "nodus_last_notified_update_vc";

/**
 * Checks for published Android production updates once per launch.
 * Optional updates show a dismissible modal; mandatory updates block
 * dismissal until the user starts the verified installer update.
 */
export function AppUpdateBanner() {
  const { deviceId } = useAuth();
  const { tokens } = useTheme();
  const [update, setUpdate] = useState<AndroidUpdateCheckResponse | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [stageText, setStageText] = useState<string | null>(null);
  const [progress, setProgress] = useState(0);
  const notifiedVersionRef = useRef<number | null>(null);

  const checkAndNotify = useCallback(async () => {
    if (Platform.OS !== "android") return;
    try {
      const res = await checkForAndroidUpdate("production");
      if (!res?.updateAvailable || !res.latest) return;
      setUpdate(res);

      const vc = res.latest.versionCode;
      if (notifiedVersionRef.current === vc) return;
      const stored = await SecureStore.getItemAsync(LAST_NOTIFIED_VERSION_KEY).catch(() => null);
      if (Number(stored) === vc) {
        notifiedVersionRef.current = vc;
        return;
      }
      notifiedVersionRef.current = vc;
      await SecureStore.setItemAsync(LAST_NOTIFIED_VERSION_KEY, String(vc)).catch(() => {});
      void showAppUpdateNotification({
        versionName: res.latest.versionName,
        versionCode: vc,
        fileSizeBytes: res.latest.fileSizeBytes,
        mandatory: res.mandatory,
      });
    } catch {
      // Offline or server unreachable — never block app startup
    }
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    void checkAndNotify();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") void checkAndNotify();
    });
    return () => sub.remove();
  }, [checkAndNotify]);

  if (!update?.latest || (dismissed && !update.mandatory)) return null;
  const latest = update.latest;

  const handleInstall = async () => {
    setBusy(true);
    setProgress(0);
    try {
      await downloadVerifyAndInstallApk(latest.id, deviceId, {
        onStage: (s) => {
          setStageText(
            s === "authorizing"
              ? "Authorizing secure download..."
              : s === "downloading"
                ? "Downloading APK..."
                : s === "verifying"
                  ? "Verifying SHA-256 checksum..."
                  : "Opening Android installer..."
          );
        },
        onProgress: (frac) => setProgress(Math.round(frac * 100)),
      });
      setStageText(null);
    } catch (err) {
      setStageText(null);
      Alert.alert(
        "Update failed",
        err instanceof Error ? err.message : "Could not complete update."
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => { if (!update.mandatory && !busy) setDismissed(true); }}>
      <View style={styles.backdrop}>
        <View style={[styles.card, { backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff", borderColor: tokens.glassBorder }]}>
          <View style={styles.header}>
            <View style={{ flex: 1 }}>
              <Text style={[styles.badge, { color: update.mandatory ? tokens.danger : tokens.accent.main }]}>
                {update.mandatory ? "MANDATORY UPDATE" : "UPDATE AVAILABLE"}
              </Text>
              <Text style={[styles.title, { color: tokens.textPrimary }]}>
                Nodus v{latest.versionName}
              </Text>
              <Text style={[styles.meta, { color: tokens.textMuted }]}>
                {(latest.fileSizeBytes / (1024 * 1024)).toFixed(2)} MB · Build {latest.versionCode}
              </Text>
            </View>
            {!update.mandatory && !busy && (
              <Pressable onPress={() => setDismissed(true)} style={styles.closeBtn}>
                <X size={20} color={tokens.textMuted} />
              </Pressable>
            )}
          </View>

          {latest.releaseNotes ? (
            <Text style={[styles.notes, { color: tokens.textSecondary }]} numberOfLines={6}>
              {latest.releaseNotes}
            </Text>
          ) : null}

          <View style={styles.trustRow}>
            <ShieldCheck size={14} color={tokens.success} />
            <Text style={[styles.trustText, { color: tokens.textMuted }]}>
              SHA-256 verified before install · Your chats &amp; account are preserved
            </Text>
          </View>

          {busy && (
            <View style={styles.progressWrap}>
              <Text style={[styles.progressLabel, { color: tokens.textSecondary }]}>
                {stageText ?? "Preparing..."} ({progress}%)
              </Text>
              <View style={styles.barTrack}>
                <View style={[styles.barFill, { width: `${progress}%`, backgroundColor: tokens.accent.main }]} />
              </View>
            </View>
          )}

          <Pressable
            disabled={busy}
            onPress={() => void handleInstall()}
            style={[styles.btn, { backgroundColor: tokens.accent.main, opacity: busy ? 0.6 : 1 }]}
          >
            <Download size={16} color="#fff" />
            <Text style={styles.btnText}>
              {busy ? "Updating..." : "Download & Install"}
            </Text>
          </Pressable>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.65)",
    justifyContent: "center",
    padding: 20,
  },
  card: {
    borderRadius: 20,
    borderWidth: 1,
    padding: 20,
    gap: 12,
  },
  header: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  badge: { fontSize: 10, fontWeight: "800", letterSpacing: 0.8 },
  title: { fontSize: 22, fontWeight: "800", marginTop: 2 },
  meta: { fontSize: 12, marginTop: 2 },
  closeBtn: { padding: 4 },
  notes: { fontSize: 13, lineHeight: 19 },
  trustRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  trustText: { fontSize: 11, flex: 1 },
  progressWrap: { gap: 6 },
  progressLabel: { fontSize: 12, fontWeight: "600" },
  barTrack: { height: 6, borderRadius: 3, backgroundColor: "rgba(148,163,184,0.25)", overflow: "hidden" },
  barFill: { height: "100%", borderRadius: 3 },
  btn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingVertical: 14,
    marginTop: 4,
  },
  btnText: { color: "#fff", fontSize: 15, fontWeight: "700" },
});
