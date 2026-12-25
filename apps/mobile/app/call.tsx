import React from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  ArrowLeft,
  Bluetooth,
  Camera,
  ChevronDown,
  Headphones,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RefreshCw,
  Signal,
  Video,
  VideoOff,
  Volume2,
  VolumeX,
} from "lucide-react-native";
import { GradientScreen } from "@/components/GradientScreen";
import { useMobileCalls } from "@/context/CallContext";
import { useTheme } from "@/context/ThemeContext";

// Lazy load RTCView so non-native tests don't crash
let RTCViewComp: React.ComponentType<{
  streamURL: string;
  objectFit?: "cover" | "contain";
  style?: object;
  mirror?: boolean;
  zOrder?: number;
}> | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  RTCViewComp = require("react-native-webrtc").RTCView;
} catch {
  RTCViewComp = null;
}

function getInitials(name: string): string {
  const clean = name.trim().replace(/^@/, "");
  if (!clean) return "NC";
  const parts = clean.split(/\s+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ""}${parts[1]![0] ?? ""}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase();
}

function formatDuration(sec: number): string {
  const m = Math.floor(sec / 60).toString().padStart(2, "0");
  const s = (sec % 60).toString().padStart(2, "0");
  return `${m}:${s}`;
}

export default function ActiveCallScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const {
    activeCall,
    acceptIncoming,
    declineIncoming,
    endCall,
    toggleMute,
    toggleVideo,
    switchCamera,
    toggleSpeakerHint,
  } = useMobileCalls();

  const goBackSafely = () => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/chats");
    }
  };

  if (!activeCall) {
    return (
      <GradientScreen>
        <SafeAreaView style={styles.emptyWrap}>
          <View
            style={[
              styles.emptyCard,
              {
                backgroundColor: tokens.isDark ? "rgba(15,23,42,0.88)" : "rgba(255,255,255,0.94)",
                borderColor: tokens.glassBorder,
              },
            ]}
          >
            <View style={[styles.emptyIconRing, { backgroundColor: tokens.accent.soft }]}>
              <PhoneOff size={30} color={tokens.accent.main} />
            </View>
            <Text style={[styles.emptyTitle, { color: tokens.textPrimary }]}>No active call</Text>
            <Text style={[styles.emptySubtitle, { color: tokens.textMuted }]}>
              Voice and video calls you start or answer in Nodus will appear here.
            </Text>
            <Pressable
              onPress={goBackSafely}
              style={({ pressed }) => [
                styles.backPill,
                { backgroundColor: tokens.accent.main },
                pressed && { opacity: 0.86 },
              ]}
            >
              <ArrowLeft size={17} color="#fff" />
              <Text style={styles.whiteText}>Go Back</Text>
            </Pressable>
          </View>
        </SafeAreaView>
      </GradientScreen>
    );
  }

  const showRemoteVideo = Boolean(
    activeCall.remoteStreamUrl && activeCall.hasRemoteVideo && RTCViewComp
  );
  const showLocalVideo = Boolean(
    activeCall.localStreamUrl && activeCall.videoEnabled && RTCViewComp
  );

  return (
    <GradientScreen>
      <View style={styles.container}>
        {showRemoteVideo && RTCViewComp && (
          <RTCViewComp
            streamURL={activeCall.remoteStreamUrl!}
            objectFit="cover"
            style={StyleSheet.absoluteFill}
            zOrder={0}
          />
        )}

        <SafeAreaView style={styles.overlay}>
          <View style={styles.topBar}>
            <Pressable
              onPress={() => {
                if (router.canGoBack()) router.back();
              }}
              style={styles.minimizeBtn}
              accessibilityLabel="Minimize call"
            >
              <ChevronDown size={22} color="#fff" />
            </Pressable>
            <View style={{ flex: 1 }} />
          </View>
          <View style={styles.topInfo}>
            <View style={styles.kindPill}>
              <Text style={styles.kindPillText}>
                {activeCall.status === "Incoming"
                  ? activeCall.call.mediaKind === "video"
                    ? "INCOMING VIDEO CALL"
                    : "INCOMING VOICE CALL"
                  : activeCall.call.mediaKind === "video"
                    ? "VIDEO CALL · ENCRYPTED"
                    : "VOICE CALL · ENCRYPTED"}
              </Text>
            </View>
            {!showRemoteVideo && (
              <View style={[styles.avatarRing, { borderColor: tokens.accent.main }]}>
                <View style={[styles.avatar, { backgroundColor: tokens.accent.soft, borderColor: tokens.glassBorder }]}>
                  {activeCall.peerAvatarUrl ? (
                    <Image source={{ uri: activeCall.peerAvatarUrl }} style={styles.avatarImg} />
                  ) : (
                    <Text style={[styles.avatarText, { color: tokens.accent.main }]}>
                      {getInitials(activeCall.peerName)}
                    </Text>
                  )}
                </View>
              </View>
            )}
            <Text style={styles.peerName} numberOfLines={2}>
              {activeCall.peerName}
            </Text>
            <View style={styles.statusRow}>
              <Signal size={14} color="#93c5fd" />
              <Text style={styles.statusText}>
                {activeCall.status}
                {activeCall.durationSec > 0 ? ` · ${formatDuration(activeCall.durationSec)}` : ""}
                {activeCall.status === "Connected" ? ` · ${activeCall.quality}` : ""}
              </Text>
            </View>
            <Text style={styles.kindLabel}>
              {activeCall.call.mediaKind === "video" ? "Video Call · WebRTC" : "Voice Call · WebRTC"}
            </Text>
            {activeCall.errorHint && (
              <View style={styles.errorBanner}>
                <Text style={styles.errorBannerText}>{activeCall.errorHint}</Text>
              </View>
            )}
          </View>

          {showLocalVideo && RTCViewComp && (
            <View style={styles.pipWrap}>
              <RTCViewComp
                streamURL={activeCall.localStreamUrl!}
                objectFit="cover"
                mirror
                style={styles.pipVideo}
                zOrder={1}
              />
            </View>
          )}

          {activeCall.direction === "incoming" && activeCall.status === "Incoming" ? (
            <View style={styles.incomingCard}>
              <Pressable
                onPress={() => void declineIncoming()}
                style={({ pressed }) => [
                  styles.actionPill,
                  { backgroundColor: "#ef4444" },
                  pressed && { opacity: 0.86 },
                ]}
              >
                <PhoneOff size={20} color="#fff" />
                <Text style={styles.actionPillText}>Decline</Text>
              </Pressable>
              <Pressable
                onPress={() => void acceptIncoming()}
                style={({ pressed }) => [
                  styles.actionPill,
                  { backgroundColor: "#22c55e" },
                  pressed && { opacity: 0.86 },
                ]}
              >
                <Phone size={20} color="#fff" />
                <Text style={styles.actionPillText}>Answer</Text>
              </Pressable>
            </View>
          ) : (
            <View style={styles.controlsWrap}>
              <View style={styles.controlsRow}>
                <Pressable
                  onPress={toggleMute}
                  style={[
                    styles.ctrlBtn,
                    { backgroundColor: activeCall.audioEnabled ? "rgba(255,255,255,0.16)" : "#ef4444" },
                  ]}
                >
                  {activeCall.audioEnabled ? <Mic size={22} color="#fff" /> : <MicOff size={22} color="#fff" />}
                </Pressable>

                <Pressable
                  onPress={() => void toggleVideo()}
                  style={[
                    styles.ctrlBtn,
                    { backgroundColor: activeCall.videoEnabled ? tokens.accent.main : "rgba(255,255,255,0.16)" },
                  ]}
                >
                  {activeCall.videoEnabled ? <Video size={22} color="#fff" /> : <VideoOff size={22} color="#fff" />}
                </Pressable>

                {activeCall.videoEnabled && (
                  <Pressable
                    onPress={switchCamera}
                    style={[styles.ctrlBtn, { backgroundColor: "rgba(255,255,255,0.16)" }]}
                  >
                    <RefreshCw size={22} color="#fff" />
                  </Pressable>
                )}

                <Pressable
                  onPress={toggleSpeakerHint}
                  accessibilityLabel={`Audio output: ${activeCall.audioRoute}`}
                  style={[
                    styles.ctrlBtn,
                    {
                      backgroundColor:
                        activeCall.audioRoute === "earpiece"
                          ? "rgba(255,255,255,0.16)"
                          : tokens.accent.main,
                    },
                  ]}
                >
                  {activeCall.audioRoute === "bluetooth" ? (
                    <Bluetooth size={21} color="#fff" />
                  ) : activeCall.audioRoute === "wired_headset" ? (
                    <Headphones size={21} color="#fff" />
                  ) : activeCall.audioRoute === "speaker" ? (
                    <Volume2 size={22} color="#fff" />
                  ) : (
                    <VolumeX size={21} color="#fff" />
                  )}
                </Pressable>

                <Pressable
                  onPress={() => void endCall()}
                  style={[styles.ctrlBtn, { backgroundColor: "#ef4444" }]}
                >
                  <PhoneOff size={22} color="#fff" />
                </Pressable>
              </View>
              <Text style={styles.routeHint}>
                Audio: {activeCall.audioRoute.replace("_", " ")} (tap icon to switch)
              </Text>
              {!RTCViewComp && (
                <View style={styles.hintRow}>
                  <Camera size={12} color="#fde68a" />
                  <Text style={styles.hintText}>
                    Video rendering requires native WebRTC dev/release build.
                  </Text>
                </View>
              )}
            </View>
          )}
        </SafeAreaView>
      </View>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: "#050814" },
  overlay: { flex: 1, justifyContent: "space-between", paddingHorizontal: 20, paddingVertical: 20 },
  emptyWrap: { flex: 1, alignItems: "center", justifyContent: "center", paddingHorizontal: 24 },
  emptyCard: {
    width: "100%",
    maxWidth: 340,
    borderRadius: 24,
    borderWidth: 1,
    paddingHorizontal: 24,
    paddingVertical: 30,
    alignItems: "center",
    gap: 12,
  },
  emptyIconRing: {
    width: 68,
    height: 68,
    borderRadius: 34,
    alignItems: "center",
    justifyContent: "center",
    marginBottom: 4,
  },
  emptyTitle: { fontSize: 22, fontWeight: "800", textAlign: "center" },
  emptySubtitle: { fontSize: 14, lineHeight: 20, textAlign: "center", marginBottom: 8 },
  backPill: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    borderRadius: 14,
    paddingHorizontal: 24,
    paddingVertical: 13,
    width: "100%",
  },
  whiteText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  minimizeBtn: { width: 40, height: 40, borderRadius: 20, backgroundColor: "rgba(255,255,255,0.14)", alignItems: "center", justifyContent: "center" },
  topInfo: { alignItems: "center", gap: 10, marginTop: 8 },
  kindPill: {
    borderRadius: 999,
    backgroundColor: "rgba(30,41,59,0.78)",
    borderWidth: 1,
    borderColor: "rgba(148,163,184,0.28)",
    paddingHorizontal: 14,
    paddingVertical: 6,
    marginBottom: 8,
  },
  kindPillText: { color: "#93c5fd", fontSize: 11, fontWeight: "800", letterSpacing: 0.8 },
  avatarRing: {
    width: 124,
    height: 124,
    borderRadius: 62,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "rgba(37,99,235,0.12)",
    marginBottom: 6,
  },
  avatar: { width: 106, height: 106, borderRadius: 53, borderWidth: 1, alignItems: "center", justifyContent: "center", overflow: "hidden" },
  avatarImg: { width: "100%", height: "100%" },
  avatarText: { fontSize: 36, fontWeight: "800" },
  routeHint: { textAlign: "center", color: "#94a3b8", fontSize: 11, textTransform: "capitalize" },
  peerName: { fontSize: 28, fontWeight: "800", color: "#fff", textAlign: "center" },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  statusText: { fontSize: 14, color: "#cbd5e1", fontWeight: "600" },
  kindLabel: { fontSize: 12, color: "#94a3b8" },
  errorBanner: { marginTop: 10, borderRadius: 12, backgroundColor: "rgba(239,68,68,0.22)", borderWidth: 1, borderColor: "rgba(248,113,113,0.45)", paddingHorizontal: 14, paddingVertical: 8, maxWidth: 320 },
  errorBannerText: { color: "#fecaca", fontSize: 12, textAlign: "center", lineHeight: 17 },
  pipWrap: { position: "absolute", right: 16, bottom: 130, width: 112, height: 156, borderRadius: 16, overflow: "hidden", borderWidth: 2, borderColor: "rgba(255,255,255,0.35)", backgroundColor: "#0f172a" },
  pipVideo: { width: "100%", height: "100%" },
  incomingCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    backgroundColor: "rgba(15,23,42,0.82)",
    borderRadius: 28,
    borderWidth: 1,
    borderColor: "rgba(148,163,184,0.22)",
    padding: 14,
    marginBottom: 16,
  },
  actionPill: {
    flex: 1,
    height: 54,
    borderRadius: 999,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  actionPillText: { color: "#fff", fontSize: 16, fontWeight: "700" },
  controlsWrap: { gap: 10, paddingBottom: 16 },
  controlsRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-evenly", backgroundColor: "rgba(15,23,42,0.72)", borderRadius: 28, paddingVertical: 14, paddingHorizontal: 8 },
  ctrlBtn: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center" },
  hintRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  hintText: { fontSize: 11, color: "#fde68a" },
});
