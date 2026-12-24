import React, { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Sparkles } from "lucide-react-native";
import type { AiExecuteResponse, AiProviderStatus } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

export default function MobileAiScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [status, setStatus] = useState<AiProviderStatus | null>(null);
  const [prompt, setPrompt] = useState("");
  const [output, setOutput] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!session) return;
    void mobileApiRequest<AiProviderStatus>("/api/v1/ai/status", {
      token: session.access_token,
      deviceId,
    })
      .then(setStatus)
      .catch(() => {});
  }, [session, deviceId]);

  const handleAsk = async () => {
    if (!session || !prompt.trim()) return;
    setBusy(true);
    try {
      const res = await mobileApiRequest<AiExecuteResponse>("/api/v1/ai/execute", {
        method: "POST",
        token: session.access_token,
        deviceId,
        body: { taskType: "assistant_chat", prompt: prompt.trim(), cloudConsentGranted: true },
      });
      setOutput(res.output);
    } catch (err) {
      Alert.alert("AI unavailable", err instanceof Error ? err.message : "No AI provider configured.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <GradientScreen>
      <ScrollView contentContainerStyle={styles.content}>
        <Pressable onPress={() => router.back()} style={styles.back}>
          <ChevronLeft size={22} color={tokens.textPrimary} />
          <Text style={[styles.backText, { color: tokens.textPrimary }]}>AI Assistant</Text>
        </Pressable>

        <GlassCard>
          <Text style={[styles.note, { color: tokens.textSecondary }]}>
            Provider: {status?.activeProvider ?? "checking..."} · On-device models (Gemini Nano / Apple Foundation Models) are runtime-checked and never faked on unsupported devices.
          </Text>
        </GlassCard>

        <GlassCard>
          <TextInput
            placeholder="Ask Nodus AI..."
            placeholderTextColor={tokens.textMuted}
            value={prompt}
            onChangeText={setPrompt}
            multiline
            style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          />
          <Pressable disabled={busy} onPress={() => void handleAsk()} style={[styles.btn, { backgroundColor: tokens.accent.main }]}>
            <Sparkles size={16} color="#fff" />
            <Text style={styles.btnText}>{busy ? "Processing..." : "Ask (with cloud consent)"}</Text>
          </Pressable>
        </GlassCard>

        {output && (
          <GlassCard>
            <Text style={[styles.output, { color: tokens.textPrimary }]}>{output}</Text>
          </GlassCard>
        )}
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 14 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  note: { fontSize: 12, lineHeight: 18 },
  input: { minHeight: 84, borderRadius: 12, borderWidth: 1, padding: 12, fontSize: 14, marginBottom: 10 },
  btn: { flexDirection: "row", gap: 8, borderRadius: 14, paddingVertical: 13, alignItems: "center", justifyContent: "center" },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 14 },
  output: { fontSize: 14, lineHeight: 21 },
});
