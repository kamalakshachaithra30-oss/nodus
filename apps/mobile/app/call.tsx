import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { SafeAreaView } from "react-native-safe-area-context";
import {
  Camera,
  Mic,
  MicOff,
  Phone,
  PhoneOff,
  RefreshCw,
  Signal,
  Video,
  VideoOff,
  Volume2,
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

  if (!activeCall) {
    return (
      <GradientScreen>
        <SafeAreaView style={styles.emptyWrap}>
          <Text style={[styles.peerName, { color: tokens.textPrimary }]}>No active call</Text>
          <Pressable
            onPress={() => router.back()}
            style={[styles.backPill, { backgroundColor: tokens.accent.main }]}
          >
            <Text style={styles.whiteText}>Go Back</Text>
          </Pressable>
        </SafeAreaView>
      </GradientScreen>
    );
  }

  const showRemoteVideo = Boolean(activeCall.remoteStreamUrl && RTCViewComp);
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
          <View style={styles.topInfo}>
            {!showRemoteVideo && (
              <View style={[styles.avatar, { backgroundColor: tokens.accent.soft, borderColor: tokens.glassBorder }]}>
                <Text style={[styles.avatarText, { color: tokens.accent.main }]}>
                  {activeCall.peerName.slice(0, 2).toUpperCase()}
                </Text>
              </View>
            )}
            <Text style={styles.peerName}>{activeCall.peerName}</Text>
            <View style={styles.statusRow}>
              <Signal size={14} color="#a5b4fc" />
              <Text style={styles.statusText}>
                {activeCall.status}
                {activeCall.durationSec > 0 ? ` · ${formatDuration(activeCall.durationSec)}` : ""}
                {activeCall.status === "Connected" ? ` · ${activeCall.quality}` : ""}
              </Text>
            </View>
            <Text style={styles.kindLabel}>
              {activeCall.call.mediaKind === "video" ? "Video Call · WebRTC" : "Voice Call · WebRTC"}
            </Text>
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
            <View style={styles.incomingBar}>
              <Pressable onPress={() => void declineIncoming()} style={[styles.roundBtnLg, { backgroundColor: "#ef4444" }]}>
                <PhoneOff size={28} color="#fff" />
                <Text style={styles.btnLabel}>Decline</Text>
              </Pressable>
              <Pressable onPress={() => void acceptIncoming()} style={[styles.roundBtnLg, { backgroundColor: "#22c55e" }]}>
                <Phone size={28} color="#fff" />
                <Text style={styles.btnLabel}>Accept</Text>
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
                  style={[
                    styles.ctrlBtn,
                    { backgroundColor: activeCall.speakerOn ? tokens.accent.main : "rgba(255,255,255,0.16)" },
                  ]}
                >
                  <Volume2 size={22} color="#fff" />
                </Pressable>

                <Pressable
                  onPress={() => void endCall()}
                  style={[styles.ctrlBtn, { backgroundColor: "#ef4444" }]}
                >
                  <PhoneOff size={22} color="#fff" />
                </Pressable>
              </View>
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
  emptyWrap: { flex: 1, alignItems: "center", justifyContent: "center", gap: 16 },
  backPill: { borderRadius: 999, paddingHorizontal: 20, paddingVertical: 10 },
  whiteText: { color: "#fff", fontWeight: "700" },
  topInfo: { alignItems: "center", gap: 8, marginTop: 32 },
  avatar: { width: 108, height: 108, borderRadius: 54, borderWidth: 2, alignItems: "center", justifyContent: "center", marginBottom: 8 },
  avatarText: { fontSize: 36, fontWeight: "800" },
  peerName: { fontSize: 26, fontWeight: "800", color: "#fff" },
  statusRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  statusText: { fontSize: 14, color: "#cbd5e1", fontWeight: "600" },
  kindLabel: { fontSize: 12, color: "#94a3b8" },
  pipWrap: { position: "absolute", right: 16, bottom: 130, width: 112, height: 156, borderRadius: 16, overflow: "hidden", borderWidth: 2, borderColor: "rgba(255,255,255,0.35)", backgroundColor: "#0f172a" },
  pipVideo: { width: "100%", height: "100%" },
  incomingBar: { flexDirection: "row", justifyContent: "space-around", paddingBottom: 24 },
  roundBtnLg: { width: 78, height: 78, borderRadius: 39, alignItems: "center", justifyContent: "center", gap: 4 },
  btnLabel: { color: "#fff", fontSize: 11, fontWeight: "700" },
  controlsWrap: { gap: 10, paddingBottom: 16 },
  controlsRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-evenly", backgroundColor: "rgba(15,23,42,0.72)", borderRadius: 28, paddingVertical: 14, paddingHorizontal: 8 },
  ctrlBtn: { width: 52, height: 52, borderRadius: 26, alignItems: "center", justifyContent: "center" },
  hintRow: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6 },
  hintText: { fontSize: 11, color: "#fde68a" },
});
