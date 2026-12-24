import React, { useState } from "react";
import { Alert, KeyboardAvoidingView, Platform, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useTheme } from "@/context/ThemeContext";
import { getSupabaseMobileClient } from "@/lib/supabase";

export default function LoginScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  const handleLogin = async () => {
    const supabase = getSupabaseMobileClient();
    if (!supabase) {
      Alert.alert("Configuration needed", "Set EXPO_PUBLIC_SUPABASE_URL and EXPO_PUBLIC_SUPABASE_ANON_KEY in apps/mobile/.env.");
      return;
    }
    if (!email.trim() || !password) {
      Alert.alert("Missing fields", "Enter your email and password.");
      return;
    }
    setBusy(true);
    const { error } = await supabase.auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (error) {
      Alert.alert("Sign in failed", error.message);
      return;
    }
    router.replace("/(tabs)");
  };

  return (
    <GradientScreen>
      <KeyboardAvoidingView behavior={Platform.OS === "ios" ? "padding" : "height"} style={styles.flex}>
        <View style={styles.container}>
          <Text style={[styles.title, { color: tokens.textPrimary }]}>Welcome back</Text>
          <Text style={[styles.subtitle, { color: tokens.textSecondary }]}>Sign in with your Nodus account — your web and mobile inbox stay in sync.</Text>
          <GlassCard style={styles.form}>
            <TextInput
              placeholder="Email"
              placeholderTextColor={tokens.textMuted}
              autoCapitalize="none"
              keyboardType="email-address"
              value={email}
              onChangeText={setEmail}
              style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
            />
            <TextInput
              placeholder="Password"
              placeholderTextColor={tokens.textMuted}
              secureTextEntry
              value={password}
              onChangeText={setPassword}
              style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
            />
            <Pressable disabled={busy} onPress={handleLogin} style={[styles.btn, { backgroundColor: tokens.accent.main, opacity: busy ? 0.6 : 1 }]}>
              <Text style={styles.btnText}>{busy ? "Signing in..." : "Sign in"}</Text>
            </Pressable>
          </GlassCard>
          <Pressable onPress={() => router.replace("/(auth)/register")}>
            <Text style={[styles.link, { color: tokens.accent.main }]}>New to Nodus? Create an account</Text>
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
  subtitle: { fontSize: 14, lineHeight: 20 },
  form: { gap: 12 },
  input: { borderRadius: 12, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 12, fontSize: 15, marginBottom: 10 },
  btn: { borderRadius: 14, paddingVertical: 14, alignItems: "center" },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 15 },
  link: { textAlign: "center", fontWeight: "600", marginTop: 8 },
});
