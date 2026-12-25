import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useRouter } from "expo-router";
import {
  ChevronLeft,
  Database,
  Lock,
  Search,
  ShieldCheck,
  UserX,
} from "lucide-react-native";
import type {
  BlockedUserRecord,
  SecurityOverviewResponse,
  UserSettings,
  Visibility,
} from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import { verifyDatabaseIntegrity, type DatabaseIntegrityReport } from "@/lib/db/sqlite";
import { getLocalSecurityPosture } from "@/lib/local-crypto";
import {
  DEFAULT_PRIVACY_SETTINGS,
  loadCachedPrivacySettings,
  saveCachedPrivacySettings,
  type CachedPrivacySettings,
} from "@/lib/privacy-settings";

const VIS_OPTIONS: Visibility[] = ["everyone", "contacts", "nobody"];

export default function MobileSecurityScreen() {
  const router = useRouter();
  const { session, user, deviceId } = useAuth();
  const { tokens } = useTheme();
  const userId = user?.id ?? null;

  const [overview, setOverview] = useState<SecurityOverviewResponse | null>(null);
  const [integrity, setIntegrity] = useState<DatabaseIntegrityReport | null>(null);
  const [privacy, setPrivacy] = useState<CachedPrivacySettings>(DEFAULT_PRIVACY_SETTINGS);
  const [blocks, setBlocks] = useState<BlockedUserRecord[]>([]);
  const [blockSearch, setBlockSearch] = useState("");
  const posture = useMemo(() => getLocalSecurityPosture(), []);

  const loadAll = useCallback(async () => {
    if (!userId) return;
    const [cachedPriv, dbReport] = await Promise.all([
      loadCachedPrivacySettings(userId),
      verifyDatabaseIntegrity(userId).catch(() => null),
    ]);
    setPrivacy(cachedPriv);
    if (dbReport) setIntegrity(dbReport);

    if (!session) return;
    await Promise.all([
      mobileApiRequest<SecurityOverviewResponse>("/api/v1/security/overview", {
        token: session.access_token,
        deviceId,
      })
        .then(setOverview)
        .catch(() => {}),
      mobileApiRequest<{ settings: UserSettings }>("/api/v1/settings", {
        token: session.access_token,
        deviceId,
      })
        .then((res) => {
          const next: CachedPrivacySettings = {
            lastSeenVisibility: res.settings.lastSeenVisibility,
            profilePhotoVisibility: res.settings.profilePhotoVisibility,
            readReceiptsEnabled: res.settings.readReceiptsEnabled,
            typingIndicatorsEnabled: res.settings.typingIndicatorsEnabled,
          };
          setPrivacy(next);
          void saveCachedPrivacySettings(userId, next);
        })
        .catch(() => {}),
      mobileApiRequest<{ blocks: BlockedUserRecord[] }>("/api/v1/blocks", {
        token: session.access_token,
        deviceId,
      })
        .then((res) => setBlocks(res.blocks))
        .catch(() => {}),
    ]);
  }, [session, userId, deviceId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const updatePrivacy = async (patch: Partial<CachedPrivacySettings>) => {
    if (!userId) return;
    const next = { ...privacy, ...patch };
    setPrivacy(next);
    await saveCachedPrivacySettings(userId, next);
    if (!session) return;
    try {
      await mobileApiRequest("/api/v1/settings", {
        method: "PATCH",
        token: session.access_token,
        deviceId,
        body: patch,
      });
    } catch {
      Alert.alert("Saved offline", "Privacy change cached locally and will apply once online.");
    }
  };

  const handleUnblock = (b: BlockedUserRecord) => {
    if (!session) return;
    Alert.alert("Unblock user?", `Unblock ${b.user.displayName}?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Unblock",
        onPress: () =>
          void mobileApiRequest(`/api/v1/blocks/${b.blockedId}`, {
            method: "DELETE",
            token: session.access_token,
            deviceId,
          })
            .then(() => {
              setBlocks((prev) => prev.filter((x) => x.blockedId !== b.blockedId));
            })
            .catch((err: unknown) =>
              Alert.alert("Failed", err instanceof Error ? err.message : "Could not unblock user.")
            ),
      },
    ]);
  };

  const filteredBlocks = useMemo(() => {
    const q = blockSearch.trim().toLowerCase();
    if (!q) return blocks;
    return blocks.filter(
      (b) =>
        b.user.displayName.toLowerCase().includes(q) ||
        b.user.username.toLowerCase().includes(q)
    );
  }, [blocks, blockSearch]);

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.container}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Trust, Privacy & Security</Text>
        </Pressable>

        {/* Account Security Overview */}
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

        {/* Local Device Storage & Encryption Posture (Honest) */}
        <GlassCard>
          <View style={styles.row}>
            <Database size={18} color={tokens.accent.main} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Local Storage & Encryption</Text>
          </View>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Credentials: {posture.sessionStorage}
          </Text>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Android Keystore AES-256-GCM: {posture.keystoreAesGcm ? "Active (native)" : "Unavailable in JS-only mode"}
          </Text>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Android Auto Backup Exclusion: {posture.androidBackupExcluded ? "Enabled (allowBackup=false)" : "N/A"}
          </Text>
          {integrity && (
            <Text style={[styles.note, { color: integrity.ok ? tokens.success : tokens.danger }]}>
              SQLite v{integrity.schemaVersion} ({integrity.journalMode}): integrity={integrity.integrityCheck} · {integrity.conversations} chats · {integrity.messages} msgs · {integrity.pendingOutbox} queued
            </Text>
          )}
          <Text style={[styles.caveat, { color: tokens.textMuted }]}>
            Honesty note: {posture.sqliteFileEncryptionNote}
          </Text>
        </GlassCard>

        {/* Privacy Settings */}
        <GlassCard>
          <View style={styles.row}>
            <Lock size={18} color={tokens.accent.main} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Privacy Controls</Text>
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary }]}>Last Seen Visibility</Text>
          <View style={styles.chipRow}>
            {VIS_OPTIONS.map((opt) => (
              <Pressable
                key={`ls-${opt}`}
                onPress={() => void updatePrivacy({ lastSeenVisibility: opt })}
                style={[
                  styles.chip,
                  {
                    backgroundColor: privacy.lastSeenVisibility === opt ? tokens.accent.main : tokens.inputBg,
                    borderColor: privacy.lastSeenVisibility === opt ? tokens.accent.main : tokens.glassBorder,
                  },
                ]}
              >
                <Text style={{ fontSize: 12, fontWeight: "700", color: privacy.lastSeenVisibility === opt ? "#fff" : tokens.textSecondary, textTransform: "capitalize" }}>
                  {opt}
                </Text>
              </Pressable>
            ))}
          </View>

          <Text style={[styles.label, { color: tokens.textSecondary, marginTop: 10 }]}>Profile Photo Visibility</Text>
          <View style={styles.chipRow}>
            {VIS_OPTIONS.map((opt) => (
              <Pressable
                key={`pp-${opt}`}
                onPress={() => void updatePrivacy({ profilePhotoVisibility: opt })}
                style={[
                  styles.chip,
                  {
                    backgroundColor: privacy.profilePhotoVisibility === opt ? tokens.accent.main : tokens.inputBg,
                    borderColor: privacy.profilePhotoVisibility === opt ? tokens.accent.main : tokens.glassBorder,
                  },
                ]}
              >
                <Text style={{ fontSize: 12, fontWeight: "700", color: privacy.profilePhotoVisibility === opt ? "#fff" : tokens.textSecondary, textTransform: "capitalize" }}>
                  {opt}
                </Text>
              </Pressable>
            ))}
          </View>

          <View style={styles.toggleRow}>
            <Text style={[styles.label, { color: tokens.textPrimary }]}>Read Receipts (blue ticks)</Text>
            <Switch
              value={privacy.readReceiptsEnabled}
              onValueChange={(v) => void updatePrivacy({ readReceiptsEnabled: v })}
              trackColor={{ false: tokens.glassBorder, true: tokens.accent.main }}
            />
          </View>
          <View style={styles.toggleRow}>
            <Text style={[styles.label, { color: tokens.textPrimary }]}>Typing Indicators</Text>
            <Switch
              value={privacy.typingIndicatorsEnabled}
              onValueChange={(v) => void updatePrivacy({ typingIndicatorsEnabled: v })}
              trackColor={{ false: tokens.glassBorder, true: tokens.accent.main }}
            />
          </View>
        </GlassCard>

        {/* Blocked Users Manager */}
        <GlassCard>
          <View style={styles.row}>
            <UserX size={18} color={tokens.danger} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>
              Blocked Users ({blocks.length})
            </Text>
          </View>
          {blocks.length > 0 && (
            <View style={[styles.searchBox, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
              <Search size={14} color={tokens.textMuted} />
              <TextInput
                placeholder="Search blocked users..."
                placeholderTextColor={tokens.textMuted}
                value={blockSearch}
                onChangeText={setBlockSearch}
                style={{ flex: 1, fontSize: 13, color: tokens.textPrimary }}
              />
            </View>
          )}
          {filteredBlocks.length === 0 ? (
            <Text style={[styles.note, { color: tokens.textMuted }]}>
              {blocks.length === 0 ? "No blocked users." : "No matching blocked users."}
            </Text>
          ) : (
            filteredBlocks.map((b) => (
              <View key={b.blockedId} style={[styles.blockRow, { borderColor: tokens.glassBorder }]}>
                <View style={{ flex: 1 }}>
                  <Text style={{ fontSize: 14, fontWeight: "700", color: tokens.textPrimary }}>
                    {b.user.displayName}
                  </Text>
                  <Text style={{ fontSize: 11, color: tokens.textMuted }}>@{b.user.username}</Text>
                </View>
                <Pressable
                  onPress={() => handleUnblock(b)}
                  style={[styles.chip, { borderColor: tokens.danger }]}
                >
                  <Text style={{ fontSize: 12, fontWeight: "700", color: tokens.danger }}>Unblock</Text>
                </Pressable>
              </View>
            ))
          )}
        </GlassCard>

        {/* Backend Encryption Matrix */}
        {(overview?.encryptionMatrix ?? []).map((item) => (
          <GlassCard key={item.surface} padding={14}>
            <Text style={[styles.title, { color: tokens.textPrimary }]}>{item.surface}</Text>
            <Text style={[styles.proto, { color: tokens.accent.main }]}>{item.protocol}</Text>
            <Text style={[styles.note, { color: tokens.textSecondary }]}>{item.note}</Text>
          </GlassCard>
        ))}
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { padding: 16, gap: 12, paddingBottom: 32 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 6 },
  title: { fontSize: 15, fontWeight: "700" },
  label: { fontSize: 13, fontWeight: "600", marginBottom: 4 },
  proto: { fontSize: 12, fontFamily: "monospace", marginVertical: 2 },
  note: { fontSize: 12, lineHeight: 17, marginTop: 2 },
  caveat: { fontSize: 11, lineHeight: 16, marginTop: 6, fontStyle: "italic" },
  chipRow: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  toggleRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 10 },
  searchBox: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: 10, borderWidth: 1, paddingHorizontal: 10, paddingVertical: 6, marginVertical: 6 },
  blockRow: { flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 8, borderTopWidth: StyleSheet.hairlineWidth },
});
