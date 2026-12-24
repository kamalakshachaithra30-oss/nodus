# AI_ARCHITECTURE.md — Nodus

> **Phase:** 9 — AI-Powered Communication & Smart Assistant  
> **Core Principle:** Provider-independent backend orchestration, strict consent & privacy modes, zero fake AI responses, zero backend secrets exposed to clients.

```mermaid
flowchart LR
    UI["Web /ai + Mobile /ai"] --> API["POST /api/v1/ai/execute"]
    API --> PRIV["1. Privacy Mode & Consent Gate"]
    PRIV --> QUOTA["2. Daily Request Quota Check"]
    QUOTA --> AUTH["3. Conversation Membership Check"]
    AUTH --> SAFE["4. XML Prompt-Injection Guard (<untrusted_data>)"]
    SAFE --> ORCH["5. AiOrchestrator (Backend Only)"]
    ORCH --> G["Google Gemini Adapter"]
    ORCH --> O["OpenAI-Compatible Adapter"]
    ORCH --> L["Self-Hosted Ollama Adapter"]
```

## 1. Provider Abstraction (`apps/api/src/modules/ai/ai-providers.ts`)
- **Google Gemini:** `GEMINI_API_KEY`, `GEMINI_MODEL` (default `gemini-2.0-flash`).
- **OpenAI-Compatible:** `OPENAI_API_KEY`, `OPENAI_BASE_URL`, `OPENAI_MODEL` (supports OpenAI, Groq, Together, vLLM, LM Studio).
- **Self-Hosted Ollama:** `OLLAMA_BASE_URL`, `OLLAMA_MODEL` (`isCloud: false`).
- **On-Device Detection:** Browser Web Speech (`SpeechRecognition`) is feature-detected honestly; Android Gemini Nano / ML Kit GenAI and iOS Apple Foundation Models require runtime hardware checks in compiled native dev builds.

## 2. Privacy Modes & Consent Enforcement
| Mode | Cloud Allowed? | Default? |
|---|---|---|
| `disabled` | Never (`403`) | No |
| `on_device_only` | Never (`403` unless local/self-hosted configured) | No |
| `ask_before_cloud` | Only with explicit `cloudConsentGranted: true` per request | **Yes** |
| `cloud_enabled` | Yes, up to daily quota | No |

## 3. Prompt-Injection Defense & Tool Approval
- User messages, transcripts, and document text are wrapped in `<untrusted_data>` XML delimiters with closing-tag sanitization (`[redacted-tag]`).
- Obvious injection phrases set `promptInjectionFlagged: true`.
- Real security lives in server-side membership checks, daily quotas, and explicit draft approval (`ai_action_drafts`: `pending_approval` → `approved`/`rejected`). AI **never** sends messages automatically.

## 4. Honest Language Support & Limitations
- Languages selectable: English, Hindi, Kannada, Malayalam, Tamil, Telugu, Bengali, Marathi, Urdu (`AI_LANGUAGES`). Accuracy varies by configured provider & dialect; **not human-benchmarked yet**.
- Live call captions, diarization, meeting summaries, and semantic vector embeddings require configured speech/embedding providers and explicit participant consent (never silently recorded).
