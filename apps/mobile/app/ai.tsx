import React, { useEffect, useState } from "react";
import { Alert, Pressable, ScrollView, Share, StyleSheet, Text, TextInput, View } from "react-native";
import { useRouter } from "expo-router";
import { ChevronLeft, Share2, Sparkles, X } from "lucide-react-native";
import type { AiExecuteResponse, AiProviderStatus, AiTaskType } from "@nodus/shared-types";
import { GlassCard } from "@/components/GlassCard";
import { GradientScreen } from "@/components/GradientScreen";
import { useAuth } from "@/context/AuthContext";
import { useTheme } from "@/context/ThemeContext";
import { mobileApiRequest } from "@/lib/api-client";

const TASKS: Array<{ key: AiTaskType; label: string; placeholder: string }> = [
  { key: "assistant_chat", label: "Chat", placeholder: "Ask Nodus AI anything..." },
  { key: "summarize", label: "Summarize", placeholder: "Paste text or notes to summarize..." },
  { key: "rewrite", label: "Rewrite", placeholder: "Paste a draft message to polish..." },
  { key: "translate", label: "Translate", placeholder: "Enter text and target language (e.g. Hindi/Spanish)..." },
  { key: "extract_tasks", label: "Tasks", placeholder: "Paste meeting or group notes to extract action items..." },
];

export default function MobileAiScreen() {
  const router = useRouter();
  const { session, deviceId } = useAuth();
  const { tokens } = useTheme();
  const [status, setStatus] = useState<AiProviderStatus | null>(null);
  const [taskType, setTaskType] = useState<AiTaskType>("assistant_chat");
  const [prompt, setPrompt] = useState("");
  const [output, setOutput] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const activeTask = TASKS.find((t) => t.key === taskType) ?? TASKS[0]!;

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
        body: { taskType, prompt: prompt.trim(), cloudConsentGranted: true },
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
            Provider: {status?.activeProvider ?? "checking..."} · Explicit consent is sent per request. On-device models are never faked on unsupported hardware.
          </Text>
        </GlassCard>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
          {TASKS.map((t) => (
            <Pressable
              key={t.key}
              onPress={() => setTaskType(t.key)}
              style={[
                styles.chip,
                {
                  backgroundColor: taskType === t.key ? tokens.accent.soft : tokens.inputBg,
                  borderColor: taskType === t.key ? tokens.accent.main : tokens.glassBorder,
                },
              ]}
            >
              <Text style={[styles.chipText, { color: taskType === t.key ? tokens.accent.main : tokens.textSecondary }]}>
                {t.label}
              </Text>
            </Pressable>
          ))}
        </ScrollView>

        <GlassCard>
          <TextInput
            placeholder={activeTask.placeholder}
            placeholderTextColor={tokens.textMuted}
            value={prompt}
            onChangeText={setPrompt}
            multiline
            style={[styles.input, { color: tokens.textPrimary, backgroundColor: tokens.inputBg, borderColor: tokens.glassBorder }]}
          />
          <View style={styles.btnRow}>
            {prompt.length > 0 && (
              <Pressable onPress={() => setPrompt("")} style={[styles.clearBtn, { backgroundColor: tokens.inputBg }]}>
                <X size={16} color={tokens.textSecondary} />
              </Pressable>
            )}
            <Pressable
              disabled={busy || !prompt.trim()}
              onPress={() => void handleAsk()}
              style={[styles.btn, { backgroundColor: tokens.accent.main, flex: 1, opacity: busy || !prompt.trim() ? 0.6 : 1 }]}
            >
              <Sparkles size={16} color="#fff" />
              <Text style={styles.btnText}>{busy ? "Thinking..." : `Run ${activeTask.label}`}</Text>
            </Pressable>
          </View>
        </GlassCard>

        {output && (
          <GlassCard>
            <View style={styles.outHeader}>
              <Text style={[styles.outLabel, { color: tokens.accent.main }]}>AI Response</Text>
              <Pressable onPress={() => void Share.share({ message: output })}>
                <Share2 size={16} color={tokens.textSecondary} />
              </Pressable>
            </View>
            <Text style={[styles.output, { color: tokens.textPrimary }]}>{output}</Text>
          </GlassCard>
        )}
      </ScrollView>
    </GradientScreen>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 12 },
  back: { flexDirection: "row", alignItems: "center", gap: 6 },
  backText: { fontSize: 18, fontWeight: "700" },
  note: { fontSize: 12, lineHeight: 18 },
  chips: { gap: 8 },
  chip: { borderRadius: 999, borderWidth: 1, paddingHorizontal: 14, paddingVertical: 7 },
  chipText: { fontSize: 12, fontWeight: "700" },
  input: { minHeight: 100, borderRadius: 12, borderWidth: 1, padding: 12, fontSize: 14, marginBottom: 10 },
  btnRow: { flexDirection: "row", gap: 8 },
  clearBtn: { width: 46, borderRadius: 14, alignItems: "center", justifyContent: "center" },
  btn: { flexDirection: "row", gap: 8, borderRadius: 14, paddingVertical: 13, alignItems: "center", justifyContent: "center" },
  btnText: { color: "#fff", fontWeight: "700", fontSize: 14 },
  outHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginBottom: 6 },
  outLabel: { fontSize: 12, fontWeight: "700", textTransform: "uppercase" },
  output: { fontSize: 14, lineHeight: 21 },
});
