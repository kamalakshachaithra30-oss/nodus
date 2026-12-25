import React, { useCallback, useEffect, useState } from "react";
import { Alert, Image, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Laptop, Shield, Smartphone, Trash2 } from "lucide-react-native";
import type { DeviceRecord } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";
import { getCachedAvatarUri, invalidateAvatarCache } from "@/lib/avatar-cache";

export default function ProfileScreen() {
  const router = useRouter();
  const { profile, user, session, deviceId, refreshAccount } = useAuth();
  const { tokens } = useTheme();
  const [displayName, setDisplayName] = useState(profile?.displayName ?? "");
  const [bio, setBio] = useState(profile?.bio ?? "");
  const [statusText, setStatusText] = useState(profile?.statusText ?? "");
  const [avatarUri, setAvatarUri] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [devices, setDevices] = useState<DeviceRecord[]>([]);

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName);
      setBio(profile.bio ?? "");
      setStatusText(profile.statusText ?? "");
    }
  }, [profile]);

  useEffect(() => {
    let active = true;
    void getCachedAvatarUri(profile?.avatarUrl).then((uri) => {
      if (active) setAvatarUri(uri);
    });
    return () => {
      active = false;
    };
  }, [profile?.avatarUrl]);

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
    if (displayName.trim().length < 2) {
      Alert.alert("Invalid name", "Display name must be at least 2 characters.");
      return;
    }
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

  const handleRemoveAvatar = () => {
    if (!session || !profile?.avatarUrl) return;
    Alert.alert("Remove profile photo?", "Your photo will be removed from all devices.", [
      { text: "Cancel", style: "cancel" },
      {
        text: "Remove",
        style: "destructive",
        onPress: () => {
          const oldUrl = profile.avatarUrl ?? undefined;
          setSaving(true);
          void mobileApiRequest("/api/v1/profiles/me/avatar", {
            method: "DELETE",
            token: session.access_token,
            deviceId,
          })
            .then(async () => {
              await invalidateAvatarCache(oldUrl);
              setAvatarUri(null);
              await refreshAccount();
            })
            .catch((err: unknown) =>
              Alert.alert("Failed", err instanceof Error ? err.message : "Could not remove photo.")
            )
            .finally(() => setSaving(false));
        },
      },
    ]);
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

  const initials = (profile?.displayName ?? "N")
    .split(/\s+/)
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Profile &amp; Devices</Text>
        </Pressable>

        {/* Avatar & Account Summary */}
        <GlassCard>
          <View style={styles.avatarRow}>
            {avatarUri ? (
              <Image source={{ uri: avatarUri }} style={styles.avatarImg} />
            ) : (
              <View style={[styles.avatarFallback, { backgroundColor: tokens.accent.soft }]}>
                <Text style={[styles.avatarInitials, { color: tokens.accent.main }]}>{initials}</Text>
              </View>
            )}
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={[styles.nameHeading, { color: tokens.textPrimary }]} numberOfLines={1}>
                {profile?.displayName ?? "Account"}
              </Text>
              <Text style={[styles.devSub, { color: tokens.textMuted }]}>
                @{profile?.username ?? "user"}
                {user?.email ? ` · ${user.email}` : ""}
              </Text>
              {profile?.avatarUrl && (
                <Pressable onPress={handleRemoveAvatar} disabled={saving} style={{ marginTop: 4 }}>
                  <Text style={{ fontSize: 12, fontWeight: "700", color: tokens.danger }}>
                    Remove Photo
                  </Text>
                </Pressable>
              )}
            </View>
          </View>
          <Text style={[styles.note, { color: tokens.textMuted, marginTop: 8 }]}>
            In-app gallery photo picking &amp; square cropping requires installing expo-image-picker and rebuilding the native APK. Avatar upload URL signing and safe removal APIs are ready on the backend.
          </Text>
        </GlassCard>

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
          <Pressable
            disabled={saving}
            onPress={() => void handleSave()}
            style={[styles.btn, { backgroundColor: tokens.accent.main, opacity: saving ? 0.6 : 1 }]}
          >
            <Text style={styles.btnText}>{saving ? "Saving..." : "Save Changes"}</Text>
          </Pressable>
        </GlassCard>

        <GlassCard>
          <Pressable onPress={() => router.push("/security")} style={styles.devRow}>
            <Shield size={18} color={tokens.accent.main} />
            <View style={{ flex: 1 }}>
              <Text style={[styles.devName, { color: tokens.textPrimary }]}>
                Privacy &amp; Visibility Settings
              </Text>
              <Text style={[styles.devSub, { color: tokens.textMuted }]}>
                Last seen, profile photo, read receipts &amp; blocked users
              </Text>
            </View>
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
  avatarRow: { flexDirection: "row", alignItems: "center", gap: 14 },
  avatarImg: { width: 64, height: 64, borderRadius: 32 },
  avatarFallback: { width: 64, height: 64, borderRadius: 32, alignItems: "center", justifyContent: "center" },
  avatarInitials: { fontSize: 22, fontWeight: "800" },
  nameHeading: { fontSize: 18, fontWeight: "800" },
  note: { fontSize: 11, lineHeight: 16 },
  section: { fontSize: 15, fontWeight: "700", marginBottom: 10 },
  label: { fontSize: 12, fontWeight: "600", marginBottom: 4, marginTop: 8 },
  input: { borderRadius: 12, borderWidth: 1, padding: 12, fontSize: 15 },
  btn: { borderRadius: 14, paddingVertical: 14, alignItems: "center", marginTop: 16 },
  btnText: { color: "#fff", fontWeight: "700" },
  devRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 8 },
  devName: { fontSize: 14, fontWeight: "600" },
  devSub: { fontSize: 11 },
});
