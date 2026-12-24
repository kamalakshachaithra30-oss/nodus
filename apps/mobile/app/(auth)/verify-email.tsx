import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useRouter } from "expo-router";
import { MailCheck } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useTheme } from "@/context/ThemeContext";

export default function VerifyEmailScreen() {
  const router = useRouter();
  const { tokens } = useTheme();
  return (
    <GradientScreen>
      <View style={styles.container}>
        <GlassCard>
          <View style={styles.center}>
            <MailCheck size={36} color={tokens.accent.main} />
            <Text style={[styles.title, { color: tokens.textPrimary }]}>Check your email</Text>
            <Text style={[styles.body, { color: tokens.textSecondary }]}>
              We sent a verification link to your email address. Confirm your account, then sign in.
            </Text>
            <Pressable onPress={() => router.replace("/(auth)/login")} style={[styles.btn, { backgroundColor: tokens.accent.main }]}>
              <Text style={styles.btnText}>Back to sign in</Text>
            </Pressable>
          </View>
        </GlassCard>
      </View>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "center", padding: 24 },
  center: { alignItems: "center", gap: 12 },
  title: { fontSize: 22, fontWeight: "800" },
  body: { fontSize: 14, textAlign: "center", lineHeight: 20 },
  btn: { marginTop: 8, borderRadius: 12, paddingHorizontal: 24, paddingVertical: 12 },
  btnText: { color: "#fff", fontWeight: "700" },
});
