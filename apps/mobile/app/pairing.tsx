import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { CameraView, useCameraPermissions } from "expo-camera";
import { ChevronLeft, QrCode, RefreshCw, Share2, ShieldCheck } from "lucide-react-native";
import { parseQrChunkFrame, splitPayloadForQr } from "@nodus/protocol";
import type { PairingRequestRecord } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import { detectMobileDeviceName, detectMobilePlatform } from "@/lib/device";

interface DecodedPairingInvite {
  requestId: string;
  nonce: string;
  fingerprint: string;
  deviceName?: string;
}

function parsePairingInvite(raw: string): DecodedPairingInvite | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let jsonStr = trimmed;
  if (trimmed.startsWith("NODUSQR1|")) {
    const chunk = parseQrChunkFrame(trimmed);
    if (!chunk) return null;
    jsonStr = chunk.data;
  }
  try {
    const parsed = JSON.parse(jsonStr) as Partial<DecodedPairingInvite>;
    if (
      typeof parsed.requestId === "string" &&
      typeof parsed.nonce === "string" &&
      typeof parsed.fingerprint === "string"
    ) {
      return {
        requestId: parsed.requestId,
        nonce: parsed.nonce,
        fingerprint: parsed.fingerprint,
        deviceName: typeof parsed.deviceName === "string" ? parsed.deviceName : undefined,
      };
    }
    return null;
  } catch {
    return null;
  }
}

export default function PairingScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const { session, deviceId } = useAuth();
  const { identityFingerprint, refreshPairedDevices } = useNearby();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [manualPayload, setManualPayload] = useState("");
  const [activeInvite, setActiveInvite] = useState<PairingRequestRecord | null>(null);
  const [inviteFrame, setInviteFrame] = useState<string | null>(null);
  const [requests, setRequests] = useState<PairingRequestRecord[]>([]);
  const [busy, setBusy] = useState(false);

  const effectiveFingerprint = identityFingerprint ?? `DEV-${(deviceId ?? "00000000").slice(0, 12).toUpperCase()}`;

  const loadRequests = useCallback(async () => {
    if (!session) return;
    try {
      const res = await mobileApiRequest<{ requests: PairingRequestRecord[] }>(
        "/api/v1/nearby/pairing-requests",
        { token: session.access_token, deviceId }
      );
      setRequests(res.requests);
    } catch {
      // Offline
    }
  }, [session, deviceId]);

  useEffect(() => {
    void loadRequests();
  }, [loadRequests]);

  const handleCreateInvite = async () => {
    if (!session || !deviceId) {
      Alert.alert("Sign in required", "Sign in to create an online-assisted pairing invitation.");
      return;
    }
    setBusy(true);
    try {
      const res = await mobileApiRequest<{ request: PairingRequestRecord }>(
        "/api/v1/nearby/pairing-requests",
        {
          method: "POST",
          token: session.access_token,
          deviceId,
          body: {
            deviceId,
            deviceName: detectMobileDeviceName(),
            safetyFingerprint: effectiveFingerprint,
            ttlSeconds: 300,
          },
        }
      );
      setActiveInvite(res.request);
      const payload = JSON.stringify({
        requestId: res.request.id,
        nonce: res.request.nonce,
        fingerprint: res.request.inviterFingerprint,
        deviceName: res.request.inviterDeviceName,
      });
      setInviteFrame(splitPayloadForQr(payload, res.request.id.slice(0, 8))[0] ?? null);
      void loadRequests();
    } catch (err) {
      Alert.alert("Failed", err instanceof Error ? err.message : "Could not create pairing invitation.");
    } finally {
      setBusy(false);
    }
  };

  const submitPairingResponse = async (invite: DecodedPairingInvite, action: "approve" | "reject") => {
    if (!session || !deviceId) {
      Alert.alert("Sign in required", "Sign in before approving a pairing request.");
      return;
    }
    setBusy(true);
    try {
      await mobileApiRequest(`/api/v1/nearby/pairing-requests/${invite.requestId}/respond`, {
        method: "POST",
        token: session.access_token,
        deviceId,
        body: {
          action,
          deviceId,
          deviceName: detectMobileDeviceName(),
          platform: detectMobilePlatform(),
          safetyFingerprint: effectiveFingerprint,
          nonce: invite.nonce,
        },
      });
      setManualPayload("");
      await refreshPairedDevices();
      void loadRequests();
      Alert.alert(
        action === "approve" ? "Device Paired" : "Invitation Rejected",
        action === "approve"
          ? `${invite.deviceName ?? "Device"} is now a trusted peer.`
          : "The pairing invitation was declined."
      );
    } catch (err) {
      Alert.alert("Pairing failed", err instanceof Error ? err.message : "Could not respond to pairing invite.");
    } finally {
      setBusy(false);
    }
  };

  const confirmAndProcess = (raw: string) => {
    const invite = parsePairingInvite(raw);
    if (!invite) {
      Alert.alert(
        "Invalid pairing code",
        "Expected a valid NODUSQR1|... frame or pairing JSON containing requestId, nonce, and fingerprint."
      );
      return;
    }
    Alert.alert(
      "Verify Safety Fingerprint",
      `Pair with "${invite.deviceName ?? "Nearby Device"}"?\n\nFingerprint:\n${invite.fingerprint}\n\nConfirm this matches the other screen.`,
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reject",
          style: "destructive",
          onPress: () => void submitPairingResponse(invite, "reject"),
        },
        {
          text: "Approve & Pair",
          onPress: () => void submitPairingResponse(invite, "approve"),
        },
      ]
    );
  };

  const handleScanned = (raw: string) => {
    setScanning(false);
    setManualPayload(raw);
    confirmAndProcess(raw);
  };

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <View style={styles.headerRow}>
          <Pressable onPress={() => router.back()} style={styles.back}>
            <ChevronLeft size={22} color={tokens.textPrimary} />
            <Text style={[styles.backText, { color: tokens.textPrimary }]}>Device Pairing</Text>
          </Pressable>
          <Pressable onPress={() => void loadRequests()} hitSlop={8}>
            <RefreshCw size={18} color={tokens.textSecondary} />
          </Pressable>
        </View>

        <GlassCard>
          <View style={styles.row}>
            <ShieldCheck size={20} color={tokens.accent.main} />
            <Text style={[styles.section, { color: tokens.textPrimary }]}>This Device Fingerprint</Text>
          </View>
          <Text style={[styles.fp, { color: tokens.textPrimary }]}>{effectiveFingerprint}</Text>
          {!identityFingerprint && (
            <Text style={[styles.note, { color: tokens.textMuted }]}>
              Using fallback device ID prefix until native Keystore/Keychain key loads.
            </Text>
          )}
        </GlassCard>

        <GlassCard>
          <View style={styles.row}>
            <QrCode size={18} color={tokens.accent.main} />
            <Text style={[styles.section, { color: tokens.textPrimary }]}>Create Pairing Invitation</Text>
          </View>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Generates a temporary 5-minute invitation via the Nodus backend. Share or paste the `NODUSQR1|...` code on the other device.
          </Text>
          <Pressable
            disabled={busy}
            onPress={() => void handleCreateInvite()}
            style={[styles.btn, { backgroundColor: tokens.accent.main, opacity: busy ? 0.6 : 1 }]}
          >
            <Text style={styles.btnText}>{busy ? "Generating..." : "Generate Invitation Code"}</Text>
          </Pressable>

          {activeInvite && inviteFrame && (
            <View style={{ marginTop: 12, gap: 8 }}>
              <Text style={[styles.note, { color: tokens.textMuted }]}>
                Expires: {new Date(activeInvite.expiresAt).toLocaleTimeString()} · Fingerprint: {activeInvite.inviterFingerprint}
              </Text>
              <Text selectable style={[styles.codeBox, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}>
                {inviteFrame}
              </Text>
              <Pressable
                onPress={() => void Share.share({ message: inviteFrame })}
                style={[styles.secondaryBtn, { backgroundColor: tokens.accent.soft }]}
              >
                <Share2 size={15} color={tokens.accent.main} />
                <Text style={[styles.secondaryBtnText, { color: tokens.accent.main }]}>Share Invitation Code</Text>
              </Pressable>
            </View>
          )}
        </GlassCard>

        {scanning ? (
          <GlassCard padding={0}>
            <View style={styles.cameraWrap}>
              <CameraView
                style={StyleSheet.absoluteFill}
                barcodeScannerSettings={{ barcodeTypes: ["qr"] }}
                onBarcodeScanned={(e) => handleScanned(e.data)}
              />
            </View>
            <Pressable onPress={() => setScanning(false)} style={[styles.btn, { backgroundColor: tokens.danger, margin: 12 }]}>
              <Text style={styles.btnText}>Close Scanner</Text>
            </Pressable>
          </GlassCard>
        ) : (
          <Pressable
            onPress={async () => {
              if (!permission?.granted) {
                const res = await requestPermission();
                if (!res.granted) {
                  Alert.alert("Camera required", "Allow camera permission to scan pairing QR codes.");
                  return;
                }
              }
              setScanning(true);
            }}
            style={[styles.btn, { backgroundColor: tokens.inputBg, borderWidth: 1, borderColor: tokens.glassBorder }]}
          >
            <Text style={[styles.btnText, { color: tokens.textPrimary }]}>Scan Pairing QR Code</Text>
          </Pressable>
        )}

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Accept Pairing Code Manually</Text>
          <TextInput
            multiline
            placeholder="Paste NODUSQR1|... pairing payload"
            placeholderTextColor={tokens.textMuted}
            value={manualPayload}
            onChangeText={setManualPayload}
            autoCapitalize="none"
            style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          />
          <Pressable
            disabled={busy || !manualPayload.trim()}
            onPress={() => confirmAndProcess(manualPayload)}
            style={[
              styles.btn,
              {
                backgroundColor: tokens.success,
                marginTop: 10,
                opacity: busy || !manualPayload.trim() ? 0.5 : 1,
              },
            ]}
          >
            <Text style={styles.btnText}>Verify &amp; Pair Device</Text>
          </Pressable>
        </GlassCard>

        {requests.length > 0 && (
          <GlassCard>
            <Text style={[styles.section, { color: tokens.textPrimary }]}>Recent Invitations ({requests.length})</Text>
            {requests.slice(0, 5).map((r) => (
              <View key={r.id} style={styles.reqRow}>
                <Text style={[styles.reqTitle, { color: tokens.textPrimary }]}>
                  {r.inviterDeviceName} · {r.status}
                </Text>
                <Text style={[styles.note, { color: tokens.textMuted }]}>
                  {r.inviterFingerprint} · Expires {new Date(r.expiresAt).toLocaleTimeString()}
                </Text>
              </View>
            ))}
          </GlassCard>
        )}
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  headerRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  section: { fontSize: 15, fontWeight: "700" },
  fp: { fontSize: 14, fontFamily: "monospace", letterSpacing: 1 },
  note: { fontSize: 12, lineHeight: 17, marginTop: 4 },
  codeBox: { fontSize: 11, fontFamily: "monospace", borderRadius: 10, borderWidth: 1, padding: 10 },
  cameraWrap: { height: 280, overflow: "hidden" },
  btn: { borderRadius: 14, paddingVertical: 13, alignItems: "center", marginTop: 8 },
  btnText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  secondaryBtn: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 6, borderRadius: 12, paddingVertical: 10 },
  secondaryBtnText: { fontSize: 13, fontWeight: "700" },
  input: { minHeight: 84, borderRadius: 12, borderWidth: 1, padding: 12, fontSize: 12, marginTop: 8 },
  reqRow: { paddingVertical: 6, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: "rgba(148,163,184,0.2)" },
  reqTitle: { fontSize: 13, fontWeight: "600" },
});
