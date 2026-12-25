import React, { useCallback, useEffect, useState } from "react";
import { Alert, FlatList, Modal, Pressable, RefreshControl, StyleSheet, Switch, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Shield, Trash2, Video, X } from "lucide-react-native";
import type { CallPrivacyOption, CallPrivacySettingsRecord, CallSessionRecord } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useMobileCalls } from "@/context/CallContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import { cacheCallHistory, loadCachedCallHistory } from "@/lib/db/sqlite";

export default function MobileCallsScreen() {
  const router = useRouter();
  const { user, session, deviceId } = useAuth();
  const { startCall, webrtcAvailable } = useMobileCalls();
  const { tokens } = useTheme();
  const [calls, setCalls] = useState<CallSessionRecord[]>([]);
  const [refreshing, setRefreshing] = useState(false);
  const [privacyOpen, setPrivacyOpen] = useState(false);
  const [privacy, setPrivacy] = useState<CallPrivacySettingsRecord | null>(null);

  const openPrivacy = async () => {
    setPrivacyOpen(true);
    if (!session) return;
    try {
      const res = await mobileApiRequest<{ privacy: CallPrivacySettingsRecord }>(
        "/api/v1/calls/privacy",
        { token: session.access_token, deviceId }
      );
      setPrivacy(res.privacy);
    } catch {
      // Offline
    }
  };

  const updatePrivacy = async (patch: Partial<Pick<CallPrivacySettingsRecord, "allowCallsFrom" | "doNotDisturb" | "silenceUnknownCallers">>) => {
    if (!session) return;
    setPrivacy((prev) => (prev ? { ...prev, ...patch } : prev));
    try {
      const res = await mobileApiRequest<{ privacy: CallPrivacySettingsRecord }>(
        "/api/v1/calls/privacy",
        {
          method: "PATCH",
          token: session.access_token,
          deviceId,
          body: patch,
        }
      );
      setPrivacy(res.privacy);
    } catch (err) {
      Alert.alert("Could not save", err instanceof Error ? err.message : "Error updating privacy.");
    }
  };

  const loadHistory = useCallback(async () => {
    if (!user?.id) return;
    const cached = await loadCachedCallHistory(user.id).catch(() => []);
    if (cached.length > 0) setCalls(cached);
    if (!session) return;
    setRefreshing(true);
    try {
      const d = await mobileApiRequest<{ calls: CallSessionRecord[] }>("/api/v1/calls/history", {
        token: session.access_token,
        deviceId,
      });
      setCalls(d.calls);
      void cacheCallHistory(user.id, d.calls).catch(() => {});
    } catch {
      // Offline — cached SQLite call history remains visible
    } finally {
      setRefreshing(false);
    }
  }, [user?.id, session, deviceId]);

  const handleDelete = (callId: string) => {
    Alert.alert("Remove call entry?", "Hide this call from your history.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          setCalls((prev) => prev.filter((c) => c.id !== callId));
          if (session) {
            void mobileApiRequest(`/api/v1/calls/history/${callId}`, {
              method: "DELETE",
              token: session.access_token,
              deviceId,
            }).catch(() => {});
          }
        },
      },
    ]);
  };

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  return (
    <GradientScreen>
      <View style={styles.container}>
        <View style={styles.topRow}>
          <Pressable onPress={() => router.back()} style={styles.back}>
            <ChevronLeft size={22} color={tokens.textPrimary} />
            <Text style={[styles.backText, { color: tokens.textPrimary }]}>Calls</Text>
          </Pressable>
          <Pressable onPress={() => void openPrivacy()} style={[styles.privBtn, { backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
            <Shield size={15} color={tokens.accent.main} />
            <Text style={[styles.privText, { color: tokens.textPrimary }]}>Privacy</Text>
          </Pressable>
        </View>

        <GlassCard>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            {webrtcAvailable
              ? "WebRTC voice & video calling is active. History is cached locally in SQLite for offline access."
              : "Unified call history cached in SQLite. Voice/video media requires the compiled native dev/release build with react-native-webrtc."}
          </Text>
        </GlassCard>

        <FlatList
          data={calls}
          keyExtractor={(c) => c.id}
          contentContainerStyle={styles.list}
          refreshControl={
            <RefreshControl
              refreshing={refreshing}
              onRefresh={() => void loadHistory()}
              tintColor={tokens.accent.main}
            />
          }
          ListEmptyComponent={
            <GlassCard>
              <Text style={[styles.empty, { color: tokens.textMuted }]}>
                No call history yet. Open a chat and tap the Phone or Video button.
              </Text>
            </GlassCard>
          }
          renderItem={({ item }) => {
            const isOut = item.initiatorUserId === user?.id;
            const isMissed = item.state === "MISSED" || item.state === "DECLINED";
            const Icon = isMissed ? PhoneMissed : isOut ? PhoneOutgoing : PhoneIncoming;
            const peerId = isOut ? item.peerUserId : item.initiatorUserId;
            const peerName = item.peerDisplayName?.trim() || (item.peerUsername ? `@${item.peerUsername}` : "Unknown contact");

            return (
              <GlassCard padding={14}>
                <View style={styles.row}>
                  <Icon
                    size={18}
                    color={isMissed ? tokens.danger : tokens.accent.main}
                  />
                  <View style={{ flex: 1 }}>
                    <Text style={[styles.name, { color: tokens.textPrimary }]}>
                      {peerName}
                    </Text>
                    <Text style={[styles.sub, { color: tokens.textMuted }]}>
                      {item.state} · {item.mediaKind} · {new Date(item.startedAt).toLocaleString()}
                      {item.durationSec ? ` · ${item.durationSec}s` : ""}
                    </Text>
                  </View>
                  {peerId && (
                    <View style={styles.actions}>
                      <Pressable
                        onPress={() =>
                          void startCall({
                            conversationId: item.conversationId,
                            peerUserId: peerId,
                            peerName,
                            mediaKind: "audio",
                          })
                        }
                        style={[styles.callBtn, { backgroundColor: tokens.accent.soft }]}
                      >
                        <Phone size={16} color={tokens.accent.main} />
                      </Pressable>
                      <Pressable
                        onPress={() =>
                          void startCall({
                            conversationId: item.conversationId,
                            peerUserId: peerId,
                            peerName,
                            mediaKind: "video",
                          })
                        }
                        style={[styles.callBtn, { backgroundColor: tokens.accent.soft }]}
                      >
                        <Video size={16} color={tokens.accent.main} />
                      </Pressable>
                      <Pressable
                        onPress={() => handleDelete(item.id)}
                        style={[styles.callBtn, { backgroundColor: tokens.inputBg }]}
                      >
                        <Trash2 size={15} color={tokens.danger} />
                      </Pressable>
                    </View>
                  )}
                </View>
              </GlassCard>
            );
          }}
        />
      </View>

      <Modal visible={privacyOpen} transparent animationType="fade" onRequestClose={() => setPrivacyOpen(false)}>
        <View style={styles.modalBg}>
          <View style={[styles.modalCard, { backgroundColor: tokens.isDark ? "#0f172a" : "#ffffff", borderColor: tokens.glassBorder }]}>
            <View style={styles.topRow}>
              <Text style={[styles.modalTitle, { color: tokens.textPrimary }]}>Call Privacy</Text>
              <Pressable onPress={() => setPrivacyOpen(false)}>
                <X size={20} color={tokens.textMuted} />
              </Pressable>
            </View>
            <Text style={[styles.sub, { color: tokens.textSecondary }]}>Who can call me</Text>
            <View style={styles.chips}>
              {(["everyone", "contacts", "nobody"] as CallPrivacyOption[]).map((opt) => (
                <Pressable
                  key={opt}
                  onPress={() => void updatePrivacy({ allowCallsFrom: opt })}
                  style={[
                    styles.chip,
                    {
                      backgroundColor: (privacy?.allowCallsFrom ?? "everyone") === opt ? tokens.accent.soft : tokens.inputBg,
                      borderColor: (privacy?.allowCallsFrom ?? "everyone") === opt ? tokens.accent.main : tokens.glassBorder,
                    },
                  ]}
                >
                  <Text style={[styles.chipTxt, { color: (privacy?.allowCallsFrom ?? "everyone") === opt ? tokens.accent.main : tokens.textSecondary }]}>
                    {opt}
                  </Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.switchRow}>
              <Text style={[styles.name, { color: tokens.textPrimary }]}>Do Not Disturb</Text>
              <Switch
                value={Boolean(privacy?.doNotDisturb)}
                onValueChange={(v) => void updatePrivacy({ doNotDisturb: v })}
              />
            </View>
            <View style={styles.switchRow}>
              <Text style={[styles.name, { color: tokens.textPrimary }]}>Silence unknown callers</Text>
              <Switch
                value={Boolean(privacy?.silenceUnknownCallers)}
                onValueChange={(v) => void updatePrivacy({ silenceUnknownCallers: v })}
              />
            </View>
          </View>
        </View>
      </Modal>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 12 },
  topRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  privBtn: { flexDirection: "row", alignItems: "center", gap: 5, borderRadius: 999, borderWidth: 1, paddingHorizontal: 11, paddingVertical: 6 },
  privText: { fontSize: 12, fontWeight: "700" },
  modalBg: { flex: 1, backgroundColor: "rgba(0,0,0,0.6)", justifyContent: "center", padding: 20 },
  modalCard: { borderRadius: 20, borderWidth: 1, padding: 18, gap: 12 },
  modalTitle: { fontSize: 18, fontWeight: "800" },
  chips: { flexDirection: "row", gap: 8, flexWrap: "wrap" },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 12, paddingVertical: 6 },
  chipTxt: { fontSize: 12, fontWeight: "700", textTransform: "capitalize" },
  switchRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  note: { fontSize: 12, lineHeight: 18 },
  list: { gap: 10, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  name: { fontSize: 15, fontWeight: "700" },
  sub: { fontSize: 12 },
  empty: { fontSize: 13, textAlign: "center" },
  actions: { flexDirection: "row", gap: 6 },
  callBtn: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
});
