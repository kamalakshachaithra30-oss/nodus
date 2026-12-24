import type { AiProviderKind, AiProviderStatus } from "@nodus/shared-types";
import type { AppEnv } from "../../config/env.js";
import { AppError } from "../../lib/errors.js";

export interface AiCompletionRequest {
  system: string;
  user: string;
  signal?: AbortSignal;
}

export interface AiCompletionResult {
  provider: AiProviderKind;
  model: string;
  isCloud: boolean;
  text: string;
}

export interface AiProviderAdapter {
  readonly kind: AiProviderKind;
  readonly model: string;
  readonly isCloud: boolean;
  readonly retentionNote: string;
  generate(req: AiCompletionRequest): Promise<AiCompletionResult>;
}

/** Google Gemini REST adapter (API key stays strictly on backend). */
class GeminiAdapter implements AiProviderAdapter {
  readonly kind = "gemini" as const;
  readonly isCloud = true;
  readonly retentionNote = "Cloud processing via Google Gemini API; retention depends on your Google AI plan/API tier.";

  constructor(private readonly apiKey: string, public readonly model: string) {}

  async generate(req: AiCompletionRequest): Promise<AiCompletionResult> {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent?key=${encodeURIComponent(this.apiKey)}`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: req.signal,
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: req.system }] },
        contents: [{ role: "user", parts: [{ text: req.user }] }],
      }),
    });
    if (!res.ok) {
      throw new AppError(502, "SERVICE_UNAVAILABLE", `Gemini provider returned HTTP ${res.status}.`);
    }
    const data = (await res.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text ?? "";
    if (!text) throw new AppError(502, "SERVICE_UNAVAILABLE", "Gemini returned an empty response.");
    return { provider: this.kind, model: this.model, isCloud: true, text };
  }
}

/** OpenAI-compatible REST adapter (OpenAI, Groq, Together, vLLM, LM Studio, etc.). */
class OpenAiCompatibleAdapter implements AiProviderAdapter {
  readonly kind = "openai_compatible" as const;
  readonly isCloud = true;
  readonly retentionNote = "Cloud processing via configured OpenAI-compatible endpoint; verify provider zero-training settings.";

  constructor(
    private readonly apiKey: string,
    private readonly baseUrl: string,
    public readonly model: string
  ) {}

  async generate(req: AiCompletionRequest): Promise<AiCompletionResult> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/chat/completions`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${this.apiKey}`,
      },
      signal: req.signal,
      body: JSON.stringify({
        model: this.model,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
      }),
    });
    if (!res.ok) {
      throw new AppError(502, "SERVICE_UNAVAILABLE", `AI provider returned HTTP ${res.status}.`);
    }
    const data = (await res.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
    };
    const text = data.choices?.[0]?.message?.content ?? "";
    if (!text) throw new AppError(502, "SERVICE_UNAVAILABLE", "AI provider returned an empty response.");
    return { provider: this.kind, model: this.model, isCloud: true, text };
  }
}

/** Self-hosted Ollama REST adapter (local private server — zero third-party cloud). */
class OllamaAdapter implements AiProviderAdapter {
  readonly kind = "ollama" as const;
  readonly isCloud = false;
  readonly retentionNote = "Self-hosted Ollama inference; data stays within your own configured network.";

  constructor(private readonly baseUrl: string, public readonly model: string) {}

  async generate(req: AiCompletionRequest): Promise<AiCompletionResult> {
    const url = `${this.baseUrl.replace(/\/+$/, "")}/api/chat`;
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: req.signal,
      body: JSON.stringify({
        model: this.model,
        stream: false,
        messages: [
          { role: "system", content: req.system },
          { role: "user", content: req.user },
        ],
      }),
    });
    if (!res.ok) {
      throw new AppError(502, "SERVICE_UNAVAILABLE", `Ollama server returned HTTP ${res.status}.`);
    }
    const data = (await res.json()) as { message?: { content?: string } };
    const text = data.message?.content ?? "";
    if (!text) throw new AppError(502, "SERVICE_UNAVAILABLE", "Ollama returned an empty response.");
    return { provider: this.kind, model: this.model, isCloud: false, text };
  }
}

export class AiOrchestrator {
  private readonly adapters: AiProviderAdapter[] = [];
  private readonly defaultKind?: AiProviderKind;

  constructor(env: AppEnv) {
    this.defaultKind = env.AI_DEFAULT_PROVIDER;
    if (env.GEMINI_API_KEY) {
      this.adapters.push(new GeminiAdapter(env.GEMINI_API_KEY, env.GEMINI_MODEL));
    }
    if (env.OPENAI_API_KEY) {
      this.adapters.push(
        new OpenAiCompatibleAdapter(env.OPENAI_API_KEY, env.OPENAI_BASE_URL, env.OPENAI_MODEL)
      );
    }
    if (env.OLLAMA_BASE_URL) {
      this.adapters.push(new OllamaAdapter(env.OLLAMA_BASE_URL, env.OLLAMA_MODEL));
    }
  }

  getActiveAdapter(allowCloud: boolean): AiProviderAdapter | null {
    const eligible = this.adapters.filter((a) => allowCloud || !a.isCloud);
    if (eligible.length === 0) return null;
    if (this.defaultKind) {
      const preferred = eligible.find((a) => a.kind === this.defaultKind);
      if (preferred) return preferred;
    }
    return eligible[0] ?? null;
  }

  getStatus(): AiProviderStatus {
    const active = this.getActiveAdapter(true);
    return {
      activeProvider: active?.kind ?? "none",
      configuredProviders: this.adapters.map((a) => ({
        provider: a.kind,
        model: a.model,
        isCloud: a.isCloud,
        retentionNote: a.retentionNote,
      })),
      cloudConfigured: this.adapters.some((a) => a.isCloud),
      onDeviceBrowserNote:
        "Browser-local AI (e.g., Gemini Nano / WebGPU) and native ML Kit GenAI / Apple Foundation Models are runtime-detected per device and never simulated when unsupported.",
      e2eeNote:
        "Cloud AI never automatically reads E2EE messages. Requests process only user-selected context after explicit consent.",
    };
  }
}
