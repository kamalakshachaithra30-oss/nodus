import React, { useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft } from "lucide-react-native";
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
  const [saving, setSaving] = useState(false);

  const handleSave = async () => {
    if (!session) return;
    setSaving(true);
    try {
      await mobileApiRequest("/api/v1/profiles/me", {
        method: "PATCH",
        token: session.access_token,
        deviceId,
        body: { displayName: displayName.trim(), bio: bio.trim() },
      });
      await refreshAccount();
      Alert.alert("Saved", "Profile updated across web and mobile.");
    } catch (err) {
      Alert.alert("Failed", err instanceof Error ? err.message : "Could not update profile.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>Edit Profile</Text>
        </Pressable>
        <GlassCard>
          <Text style={[styles.label, { color: tokens.textMuted }]}>Display name</Text>
          <TextInput value={displayName} onChangeText={setDisplayName} style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]} />
          <Text style={[styles.label, { color: tokens.textMuted }]}>About</Text>
          <TextInput value={bio} onChangeText={setBio} multiline style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder, minHeight: 80 }]} />
          <Pressable disabled={saving} onPress={() => void handleSave()} style={[styles.btn, { backgroundColor: tokens.accent.main }]}>
            <Text style={styles.btnText}>{saving ? "Saving..." : "Save Changes"}</Text>
          </Pressable>
        </GlassCard>
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  label: { fontSize: 12, fontWeight: "600", marginBottom: 4, marginTop: 8 },
  input: { borderRadius: 12, borderWidth: 1, padding: 12, fontSize: 15 },
  btn: { borderRadius: 14, paddingVertical: 14, alignItems: "center", marginTop: 16 },
  btnText: { color: "#fff", fontWeight: "700" },
});
