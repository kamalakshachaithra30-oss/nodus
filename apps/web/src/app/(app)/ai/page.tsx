"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Copy,
  Info,
  Languages,
  Mic,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import {
  AI_LANGUAGES,
  AI_TONES,
  type AiExecuteResponse,
  type AiMemoryItemRecord,
  type AiPreferencesRecord,
  type AiPrivacyMode,
  type AiProviderStatus,
  type AiTaskType,
  type AiTone,
  type AiUsageSummary,
} from "@nodus/shared-types";
import { useAuth } from "@/components/auth/auth-provider";
import { ConfigurationNotice } from "@/components/layout/configuration-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/form-controls";
import { GlassPanel } from "@/components/ui/glass-panel";
import { apiRequest } from "@/lib/api-client";

const TASKS: Array<{ value: AiTaskType; label: string }> = [
  { value: "assistant_chat", label: "Assistant Chat" },
  { value: "summarize", label: "Summarize Conversation" },
  { value: "translate", label: "Translate Message" },
  { value: "smart_reply", label: "Smart Replies" },
  { value: "rewrite", label: "Rewrite / Tone" },
  { value: "extract_tasks", label: "Extract Tasks & Deadlines" },
  { value: "meeting_summary", label: "Meeting Summary" },
];

export default function AiHubPage() {
  const { configured, session } = useAuth();
  const [status, setStatus] = useState<AiProviderStatus | null>(null);
  const [prefs, setPrefs] = useState<AiPreferencesRecord | null>(null);
  const [usage, setUsage] = useState<AiUsageSummary | null>(null);
  const [memory, setMemory] = useState<AiMemoryItemRecord[]>([]);

  const [taskType, setTaskType] = useState<AiTaskType>("summarize");
  const [targetLanguage, setTargetLanguage] = useState("kn");
  const [tone, setTone] = useState<AiTone>("friendly");
  const [prompt, setPrompt] = useState("");
  const [contextText, setContextText] = useState("");
  const [cloudConsent, setCloudConsent] = useState(false);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState<AiExecuteResponse | null>(null);

  const [memLabel, setMemLabel] = useState("");
  const [memValue, setMemValue] = useState("");

  const loadData = useCallback(async () => {
    if (!session) return;
    try {
      const [s, p, m] = await Promise.all([
        apiRequest<AiProviderStatus>("/api/v1/ai/status", { token: session.access_token }),
        apiRequest<{ preferences: AiPreferencesRecord; usage: AiUsageSummary }>("/api/v1/ai/preferences", { token: session.access_token }),
        apiRequest<{ items: AiMemoryItemRecord[] }>("/api/v1/ai/memory", { token: session.access_token }),
      ]);
      setStatus(s);
      setPrefs(p.preferences);
      setUsage(p.usage);
      setTargetLanguage(p.preferences.translationLanguage);
      setTone(p.preferences.defaultTone);
      setMemory(m.items);
    } catch {
      // Migration 0009 may not be applied yet
    }
  }, [session]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const updatePrefs = async (patch: Partial<AiPreferencesRecord>) => {
    if (!session) return;
    try {
      const res = await apiRequest<{ preferences: AiPreferencesRecord }>("/api/v1/ai/preferences", {
        method: "PATCH",
        token: session.access_token,
        body: patch,
      });
      setPrefs(res.preferences);
      toast.success("AI preferences saved.");
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save AI preferences.");
    }
  };

  const handleRun = async () => {
    if (!session || !prompt.trim()) return;
    setRunning(true);
    setResult(null);
    try {
      const res = await apiRequest<AiExecuteResponse>("/api/v1/ai/execute", {
        method: "POST",
        token: session.access_token,
        body: {
          taskType,
          prompt: prompt.trim(),
          contextText: contextText.trim() || undefined,
          targetLanguage,
          tone,
          cloudConsentGranted: cloudConsent,
        },
      });
      setResult(res);
      void loadData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "AI request failed.");
    } finally {
      setRunning(false);
    }
  };

  const handleDictate = () => {
    const win = window as unknown as {
      SpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; start(): void };
      webkitSpeechRecognition?: new () => { lang: string; onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void; start(): void };
    };
    const SR = win.SpeechRecognition ?? win.webkitSpeechRecognition;
    if (!SR) {
      toast.error("Browser speech recognition is not supported on this browser.");
      return;
    }
    const rec = new SR();
    rec.lang = "en-US";
    rec.onresult = (ev) => {
      const transcript = ev.results[0]?.[0]?.transcript ?? "";
      if (transcript) setPrompt((p) => (p ? `${p} ${transcript}` : transcript));
    };
    rec.start();
    toast.info("Listening for voice input — review before sending.");
  };

  return (
    <div className="space-y-4">
      {!configured && <ConfigurationNotice />}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold flex items-center gap-2">
            <Sparkles className="h-6 w-6" style={{ color: "var(--accent-400)" }} />
            AI Hub
          </h1>
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Provider-independent assistant, multilingual translation, writing help & strict privacy controls.
          </p>
        </div>
        <Button variant="glass" size="sm" onClick={() => void loadData()}>
          <RefreshCw className="h-4 w-4" /> Refresh
        </Button>
      </div>

      {status && (
        <GlassPanel className="flex items-start gap-3 p-4 text-xs" style={{ color: "var(--text-secondary)" }}>
          <Info className="h-5 w-5 shrink-0 mt-0.5" style={{ color: status.activeProvider === "none" ? "var(--color-warning)" : "var(--accent-400)" }} />
          <div className="space-y-1">
            <p>
              <strong style={{ color: "var(--text-primary)" }}>
                Active Provider: {status.activeProvider === "none" ? "Not configured" : status.activeProvider}
              </strong>{" "}
              {status.activeProvider === "none"
                ? "— Set GEMINI_API_KEY, OPENAI_API_KEY, or OLLAMA_BASE_URL in apps/api/.env. No mock AI responses are returned."
                : `(${status.configuredProviders.map((p) => `${p.provider}: ${p.model}`).join(", ")})`}
            </p>
            <p>{status.e2eeNote}</p>
          </div>
        </GlassPanel>
      )}

      <div className="grid gap-4 lg:grid-cols-12">
        {/* Assistant Workspace */}
        <GlassPanel className="p-5 space-y-4 lg:col-span-7">
          <div className="grid gap-3 sm:grid-cols-3 text-xs">
            <label className="space-y-1">
              <span style={{ color: "var(--text-muted)" }}>Task</span>
              <select
                value={taskType}
                onChange={(e) => setTaskType(e.target.value as AiTaskType)}
                className="w-full rounded-xl border px-3 py-2"
                style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}
              >
                {TASKS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </label>

            <label className="space-y-1">
              <span className="flex items-center gap-1" style={{ color: "var(--text-muted)" }}>
                <Languages className="h-3 w-3" /> Language
              </span>
              <select
                value={targetLanguage}
                onChange={(e) => setTargetLanguage(e.target.value)}
                className="w-full rounded-xl border px-3 py-2"
                style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}
              >
                {AI_LANGUAGES.map((l) => <option key={l.code} value={l.code}>{l.label}</option>)}
              </select>
            </label>

            <label className="space-y-1">
              <span style={{ color: "var(--text-muted)" }}>Tone</span>
              <select
                value={tone}
                onChange={(e) => setTone(e.target.value as AiTone)}
                className="w-full rounded-xl border px-3 py-2"
                style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}
              >
                {AI_TONES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </label>
          </div>

          <textarea
            rows={3}
            placeholder="Paste ONLY the specific message/text you authorize AI to process (optional context)..."
            value={contextText}
            onChange={(e) => setContextText(e.target.value)}
            className="w-full rounded-xl border p-3 text-xs"
            style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}
          />

          <div className="space-y-2">
            <Input
              placeholder="Ask Nodus AI (e.g. 'Translate this to Kannada', 'Draft a polite reply')..."
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
            />
            {prefs?.privacyMode === "ask_before_cloud" && (
              <label className="flex items-center gap-2 text-xs" style={{ color: "var(--text-secondary)" }}>
                <input type="checkbox" checked={cloudConsent} onChange={(e) => setCloudConsent(e.target.checked)} />
                I consent to sending the context above to the configured AI provider for this request.
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => void handleRun()} disabled={running || !prompt.trim()}>
                <Sparkles className="h-4 w-4" />
                {running ? "Processing..." : "Run Assistant"}
              </Button>
              <Button variant="glass" onClick={handleDictate}>
                <Mic className="h-4 w-4" /> Dictate
              </Button>
            </div>
          </div>

          {result && (
            <div className="space-y-2 rounded-xl border p-4 text-xs" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold">
                  {result.provider} · {result.model} · {result.latencyMs}ms · ~{result.estimatedTokens} tokens
                </span>
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard.writeText(result.output);
                    toast.success("Copied AI draft.");
                  }}
                  className="inline-flex cursor-pointer items-center gap-1 font-medium hover:underline"
                >
                  <Copy className="h-3.5 w-3.5" /> Copy
                </button>
              </div>
              {result.promptInjectionFlagged && (
                <div className="flex items-center gap-1.5 text-amber-400">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Possible prompt-injection pattern detected in input data and isolated as untrusted data.
                </div>
              )}
              <p className="whitespace-pre-wrap leading-relaxed text-sm">{result.output}</p>
              <p className="text-[11px]" style={{ color: "var(--text-muted)" }}>{result.disclaimer}</p>
            </div>
          )}
        </GlassPanel>

        {/* Privacy, Quotas & Opt-In Memory */}
        <div className="space-y-4 lg:col-span-5">
          <GlassPanel className="p-5 space-y-3">
            <h2 className="font-display text-base font-semibold flex items-center gap-2">
              <ShieldCheck className="h-4 w-4" style={{ color: "var(--accent-400)" }} />
              Privacy & Usage Quota
            </h2>
            {prefs && (
              <div className="space-y-3 text-xs">
                <label className="block space-y-1">
                  <span style={{ color: "var(--text-muted)" }}>AI Privacy Mode</span>
                  <select
                    value={prefs.privacyMode}
                    onChange={(e) => void updatePrefs({ privacyMode: e.target.value as AiPrivacyMode })}
                    className="w-full rounded-xl border px-3 py-2"
                    style={{ background: "var(--input-bg)", borderColor: "var(--glass-border)", color: "var(--text-primary)" }}
                  >
                    <option value="ask_before_cloud">Ask before cloud processing (recommended)</option>
                    <option value="on_device_only">On-device / self-hosted only</option>
                    <option value="cloud_enabled">Cloud AI enabled</option>
                    <option value="disabled">AI disabled</option>
                  </select>
                </label>
                <label className="flex items-center justify-between rounded-xl border p-3" style={{ borderColor: "var(--glass-border)", background: "var(--input-bg)" }}>
                  <span>Opt-in AI preference memory</span>
                  <input type="checkbox" checked={prefs.memoryEnabled} onChange={(e) => void updatePrefs({ memoryEnabled: e.target.checked })} />
                </label>
                {usage && (
                  <p style={{ color: "var(--text-muted)" }}>
                    Usage today: <strong>{usage.requestsToday} / {usage.dailyLimit}</strong> requests · ~{usage.totalTokensToday} tokens · Est. \${usage.estimatedCostUsdToday.toFixed(4)}
                  </p>
                )}
              </div>
            )}
          </GlassPanel>

          <GlassPanel className="p-5 space-y-3 text-xs">
            <h2 className="font-display text-base font-semibold">Opt-In AI Memory ({memory.length})</h2>
            <div className="flex gap-2">
              <Input placeholder="Label (e.g. Style)" value={memLabel} onChange={(e) => setMemLabel(e.target.value)} />
              <Input placeholder="Preference value" value={memValue} onChange={(e) => setMemValue(e.target.value)} />
            </div>
            <Button
              size="sm"
              variant="glass"
              disabled={!prefs?.memoryEnabled || !memLabel.trim() || !memValue.trim()}
              onClick={async () => {
                if (!session) return;
                try {
                  await apiRequest("/api/v1/ai/memory", {
                    method: "POST",
                    token: session.access_token,
                    body: { label: memLabel.trim(), value: memValue.trim() },
                  });
                  setMemLabel("");
                  setMemValue("");
                  void loadData();
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : "Could not save memory.");
                }
              }}
            >
              Add Memory
            </Button>
            {memory.map((m) => (
              <div key={m.id} className="flex items-center justify-between rounded-lg px-2.5 py-2" style={{ background: "var(--input-bg)" }}>
                <span><strong>{m.label}:</strong> {m.value}</span>
                <button
                  type="button"
                  onClick={async () => {
                    if (!session) return;
                    await apiRequest(`/api/v1/ai/memory/${m.id}`, { method: "DELETE", token: session.access_token });
                    void loadData();
                  }}
                  className="text-red-400 cursor-pointer"
                  aria-label="Delete memory"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </GlassPanel>
        </div>
      </div>
    </div>
  );
}
