import React, { useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useTheme } from "@/context/ThemeContext";
import { getSupabaseMobileClient } from "@/lib/supabase";

export default function RegisterScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const [displayName, setDisplayName] = useState("");
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const handleRegister = async () => {
    const supabase = getSupabaseMobileClient();
    if (!supabase) {
      Alert.alert("Configuration needed", "Configure Supabase env variables in apps/mobile/.env.");
      return;
    }
    if (!displayName.trim() || username.trim().length < 3 || !email.trim() || password.length < 8) {
      Alert.alert("Check details", "Enter a display name, username (3+ chars), valid email, and password (8+ chars).");
      return;
    }
    setBusy(true);
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: { display_name: displayName.trim(), username: username.trim().toLowerCase() },
      },
    });
    setBusy(false);
    if (error) {
      Alert.alert("Registration failed", error.message);
      return;
    }
    if (data.session) {
      router.replace("/(tabs)");
    } else {
      router.replace("/(auth)/verify-email");
    }
  };

  return (
    <GradientScreen>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.flex}>
        <View style={styles.container}>
          <Text style={[styles.title, { color: tokens.textPrimary }]}>Create account</Text>
          <GlassCard>
            <TextInput placeholder="Display name" placeholderTextColor={tokens.textMuted} value={displayName} onChangeText={setDisplayName} style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]} />
            <TextInput placeholder="Username (e.g. alex_dev)" placeholderTextColor={tokens.textMuted} autoCapitalize="none" value={username} onChangeText={setUsername} style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]} />
            <TextInput placeholder="Email" placeholderTextColor={tokens.textMuted} autoCapitalize="none" keyboardType="email-address" value={email} onChangeText={setEmail} style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]} />
            <TextInput placeholder="Password (8+ characters)" placeholderTextColor={tokens.textMuted} secureTextEntry value={password} onChangeText={setPassword} style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]} />
            <Pressable disabled={busy} onPress={handleRegister} style={[styles.btn, { backgroundColor: tokens.accent.main, opacity: busy ? 0.6 : 1 }]}>
              <Text style={styles.btnText}>{busy ? "Creating..." : "Create account"}</Text>
            </Pressable>
          </GlassCard>
          <Pressable onPress={() => router.replace("/(auth)/login")}>
            <Text style={[styles.link, { color: tokens.accent.main }]}>Already have an account? Sign in</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  container: { flex: 1, justifyContent: "center", padding: 24, gap: 16 },
  title: { fontSize: 28, fontWeight: "800" },
  input: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, marginBottom: 10 },
  btn: { borderRadius: 14, paddingVertical: 14, alignItems: "center", marginTop: 4 },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  link: { textAlign: "center", fontWeight: "600", marginTop: 8 },
});
