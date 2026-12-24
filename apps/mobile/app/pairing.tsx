import React, { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { CameraView, useCameraPermissions } from "expo-camera";
import { ChevronLeft, ShieldCheck } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useNearby } from "@/context/NearbyContext";
import { useTheme } from "@/context/ThemeContext";

export default function PairingScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const { identityFingerprint, refreshPairedDevices } = useNearby();
  const [permission, requestPermission] = useCameraPermissions();
  const [scanning, setScanning] = useState(false);
  const [manualPayload, setManualPayload] = useState("");

  const handleScanned = (raw: string) => {
    setScanning(false);
    setManualPayload(raw);
    Alert.alert("Pairing payload scanned", "Verify the safety fingerprint with the other device before approving.");
    void refreshPairedDevices();
  };

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>QR Device Pairing</Text>
        </Pressable>

        <GlassCard>
          <View style={styles.row}>
            <ShieldCheck size={20} color={tokens.accent.main} />
            <Text style={[styles.section, { color: tokens.textPrimary }]}>This Device Fingerprint</Text>
          </View>
          <Text style={[styles.fp, { color: tokens.textPrimary }]}>
            {identityFingerprint ?? "Available inside Expo Development Build (Keystore / Keychain)"}
          </Text>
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
              if (!permission?.granted) await requestPermission();
              setScanning(true);
            }}
            style={[styles.btn, { backgroundColor: tokens.accent.main }]}
          >
            <Text style={styles.btnText}>Scan Pairing QR Code</Text>
          </Pressable>
        )}

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Manual Payload Fallback</Text>
          <TextInput
            multiline
            placeholder="Paste NODUSQR1|... pairing payload"
            placeholderTextColor={tokens.textMuted}
            value={manualPayload}
            onChangeText={setManualPayload}
            style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          />
        </GlassCard>
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  row: { flexDirection: "row", alignItems: "center", gap: 8, marginBottom: 8 },
  section: { fontSize: 15, fontWeight: "700" },
  fp: { fontSize: 14, fontFamily: "monospace", letterSpacing: 1 },
  cameraWrap: { height: 280, overflow: "hidden" },
  btn: { borderRadius: 14, paddingVertical: 14, alignItems: "center" },
  btnText: { color: "#fff", fontSize: 14, fontWeight: "700" },
  input: { minHeight: 90, borderRadius: 12, borderWidth: 1, padding: 12, fontSize: 12, marginTop: 8 },
});
