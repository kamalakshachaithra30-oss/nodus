import React, { useCallback, useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Laptop, Smartphone, Trash2 } from "lucide-react-native";
import type { DeviceRecord } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

export default function ProfileScreen() {
  const router = useRouter();
  const { profile, session, deviceId, refreshAccount } = useAuth();
  const { tokens } = useTheme();
  const [displayName, setDisplayName] = useState(profile?.displayName ?? "");
  const [bio, setBio] = useState(profile?.bio ?? "");
  const [statusText, setStatusText] = useState(profile?.statusText ?? "");
  const [saving, setSaving] = useState(false);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);

  const loadDevices = useCallback(async () => {
    if (!session) return;
    try {
      const data = await mobileApiRequest<{ devices: DeviceRecord[] }>("/api/v1/devices", {
        token: session.access_token,
        deviceId,
      });
      setDevices(data.devices);
    } catch {
      // Offline
    }
  }, [session, deviceId]);

  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const handleSave = async () => {
    if (!session) return;
    setSaving(true);
    try {
      await mobileApiRequest("/api/v1/profiles/me", {
        method: "PATCH",
        token: session.access_token,
        deviceId,
        body: {
          displayName: displayName.trim(),
          bio: bio.trim(),
          statusText: statusText.trim(),
        },
      });
      await refreshAccount();
      Alert.alert("Saved", "Profile updated across web and mobile.");
    } catch (err) {
      Alert.alert("Failed", err instanceof Error ? err.message : "Could not update profile.");
    } finally {
      setSaving(false);
    }
  };

  const handleRevokeDevice = (d: DeviceRecord) => {
    if (!session) return;
    Alert.alert("Revoke device?", `Sign out "${d.deviceName}" remotely?`, [
      { text: "Cancel", style: "cancel" },
      {
        text: "Revoke",
        style: "destructive",
        onPress: () => {
          void mobileApiRequest(`/api/v1/devices/${d.id}`, {
            method: "DELETE",
            token: session.access_token,
            deviceId,
          })
            .then(() => loadDevices())
            .catch(() => Alert.alert("Failed", "Could not revoke device."));
        },
      },
    ]);
  };

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Profile &amp; Devices</Text>
        </Pressable>

        <GlassCard>
          <Text style={[styles.label, { color: tokens.textMuted }]}>Display name</Text>
          <TextInput
            value={displayName}
            onChangeText={setDisplayName}
            style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          />
          <Text style={[styles.label, { color: tokens.textMuted }]}>Status line</Text>
          <TextInput
            placeholder="Available on Nodus"
            placeholderTextColor={tokens.textMuted}
            value={statusText}
            onChangeText={setStatusText}
            style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          />
          <Text style={[styles.label, { color: tokens.textMuted }]}>About</Text>
          <TextInput
            value={bio}
            onChangeText={setBio}
            multiline
            style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder, minHeight: 80 }]}
          />
          <Pressable disabled={saving} onPress={() => void handleSave()} style={[styles.btn, { backgroundColor: tokens.accent.main }]}>
            <Text style={styles.btnText}>{saving ? "Saving..." : "Save Changes"}</Text>
          </Pressable>
        </GlassCard>

        <GlassCard>
          <Text style={[styles.section, { color: tokens.textPrimary }]}>Linked Devices ({devices.length})</Text>
          {devices.map((d) => {
            const isThis = d.id === deviceId;
            return (
              <View key={d.id} style={styles.devRow}>
                {d.platform === "android" || d.platform === "ios" ? (
                  <Smartphone size={18} color={tokens.accent.main} />
                ) : (
                  <Laptop size={18} color={tokens.textSecondary} />
                )}
                <View style={{ flex: 1 }}>
                  <Text style={[styles.devName, { color: tokens.textPrimary }]}>
                    {d.deviceName} {isThis ? "(this device)" : ""}
                  </Text>
                  <Text style={[styles.devSub, { color: tokens.textMuted }]}>
                    {d.platform} · v{d.appVersion}
                  </Text>
                </View>
                {!isThis && (
                  <Pressable onPress={() => handleRevokeDevice(d)} style={{ padding: 6 }}>
                    <Trash2 size={16} color={tokens.danger} />
                  </Pressable>
                )}
              </View>
            );
          })}
        </GlassCard>
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14, paddingBottom: 32 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  section: { fontSize: 15, fontWeight: "700", marginBottom: 10 },
  label: { fontSize: 12, fontWeight: "600", marginBottom: 4, marginTop: 8 },
  input: { borderRadius: 12, borderWidth: 1, padding: 12, fontSize: 15 },
  btn: { borderRadius: 14, paddingVertical: 14, alignItems: "center", marginTop: 16 },
  btnText: { color: "#fff", fontWeight: "700" },
  devRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  devName: { fontSize: 14, fontWeight: "600" },
  devSub: { fontSize: 11, textTransform: "capitalize" },
});
