import React, { useCallback, useEffect, useState } from "react";
import { FlatList, Pressable, RefreshControl, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Phone, PhoneIncoming, PhoneMissed, PhoneOutgoing, Video } from "lucide-react-native";
import type { CallSessionRecord } from "@nodus/shared-types";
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

  useEffect(() => {
    void loadHistory();
  }, [loadHistory]);

  return (
    <GradientScreen>
      <View style={styles.container}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Calls</Text>
        </Pressable>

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
            const peerName = item.peerDisplayName ?? item.callType;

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
                    </View>
                  )}
                </View>
              </GlassCard>
            );
          }}
        />
      </View>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, padding: 16, gap: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  note: { fontSize: 12, lineHeight: 18 },
  list: { gap: 10, paddingBottom: 24 },
  row: { flexDirection: "row", alignItems: "center", gap: 12 },
  name: { fontSize: 15, fontWeight: "700" },
  sub: { fontSize: 12 },
  empty: { fontSize: 13, textAlign: "center" },
  actions: { flexDirection: "row", gap: 6 },
  callBtn: { width: 34, height: 34, borderRadius: 10, alignItems: "center", justifyContent: "center" },
});
