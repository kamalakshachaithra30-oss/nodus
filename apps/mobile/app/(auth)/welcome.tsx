import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { Redirect, useRouter } from "expo-router";
import { Radio, ShieldCheck, Wifi } from "lucide-react-native";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";

export default function WelcomeScreen() {
  const router = useRouter();
  const { user, loading } = useAuth();
  const { tokens } = useTheme();

  if (!loading && user) {
    return <Redirect href="/(tabs)" />;
  }

  return (
    <GradientScreen>
      <View style={styles.container}>
        <View style={styles.hero}>
          <View style={[styles.badge, { backgroundColor: tokens.accent.soft, borderColor: tokens.accent.main }]}>
            <Text style={[styles.badgeText, { color: tokens.accent.main }]}>NODUS MOBILE · v0.5</Text>
          </View>
          <Text style={[styles.title, { color: tokens.textPrimary }]}>
            One Account.{"\n"}One Inbox.{"\n"}Every Connection.
          </Text>
          <Text style={[styles.subtitle, { color: tokens.textSecondary }]}>
            Chat over Internet, offline queue, Android Nearby Connections, and iOS peer-to-peer Wi-Fi inside one unified conversation timeline.
          </Text>
        </View>

        <GlassCard style={styles.card}>
          <View style={styles.featureRow}>
            <Wifi size={18} color={tokens.accent.main} />
            <Text style={[styles.featureText, { color: tokens.textPrimary }]}>Automatic cloud, offline & nearby routing</Text>
          </View>
          <View style={styles.featureRow}>
            <Radio size={18} color="#06b6d4" />
            <Text style={[styles.featureText, { color: tokens.textPrimary }]}>Native Bluetooth / Wi-Fi radio discovery</Text>
          </View>
          <View style={styles.featureRow}>
            <ShieldCheck size={18} color={tokens.success} />
            <Text style={[styles.featureText, { color: tokens.textPrimary }]}>Keystore & Keychain device identity</Text>
          </View>
        </GlassCard>

        <View style={styles.actions}>
          <Pressable
            onPress={() => router.push("/(auth)/login")}
            style={[styles.primaryBtn, { backgroundColor: tokens.accent.main }]}
          >
            <Text style={styles.primaryBtnText}>Sign in</Text>
          </Pressable>
          <Pressable
            onPress={() => router.push("/(auth)/register")}
            style={[styles.secondaryBtn, { borderColor: tokens.glassBorder, backgroundColor: tokens.glassSurface }]}
          >
            <Text style={[styles.secondaryBtnText, { color: tokens.textPrimary }]}>Create account</Text>
          </Pressable>
        </View>
      </View>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, justifyContent: "space-between", padding: 24 },
  hero: { marginTop: 48, gap: 14 },
  badge: { alignSelf: "flex-start", borderWidth: 1, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 5 },
  badgeText: { fontSize: 11, fontWeight: "700", letterSpacing: 1 },
  title: { fontSize: 34, fontWeight: "800", lineHeight: 40 },
  subtitle: { fontSize: 15, lineHeight: 22 },
  card: { gap: 12 },
  featureRow: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 6 },
  featureText: { fontSize: 14, fontWeight: "500", flex: 1 },
  actions: { gap: 12, marginBottom: 16 },
  primaryBtn: { borderRadius: 16, paddingVertical: 15, alignItems: "center" },
  primaryBtnText: { color: "#fff", fontSize: 15, fontWeight: "700" },
  secondaryBtn: { borderRadius: 16, paddingVertical: 15, alignItems: "center", borderWidth: 1 },
  secondaryBtnText: { fontSize: 15, fontWeight: "600" },
});
