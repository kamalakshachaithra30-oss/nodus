import { z } from "zod";

// -----------------------------------------------------------------------------
// Phase 9: AI-Powered Communication & Smart Assistant (Provider-Independent)
// -----------------------------------------------------------------------------

export const AI_PRIVACY_MODES = [
  "disabled",
  "on_device_only",
  "ask_before_cloud",
  "cloud_enabled",
] as const;
export const AiPrivacyModeSchema = z.enum(AI_PRIVACY_MODES);
export type AiPrivacyMode = z.infer<typeof AiPrivacyModeSchema>;

export const AI_PROVIDERS = ["gemini", "openai_compatible", "ollama", "on_device", "none"] as const;
export const AiProviderKindSchema = z.enum(AI_PROVIDERS);
export type AiProviderKind = z.infer<typeof AiProviderKindSchema>;

export const AI_TONES = [
  "casual",
  "friendly",
  "professional",
  "formal",
  "polite",
  "concise",
  "persuasive",
  "humorous",
] as const;
export const AiToneSchema = z.enum(AI_TONES);
export type AiTone = z.infer<typeof AiToneSchema>;

export const AI_LANGUAGES = [
  { code: "en", label: "English" },
  { code: "hi", label: "Hindi (हिन्दी)" },
  { code: "kn", label: "Kannada (ಕನ್ನಡ)" },
  { code: "ml", label: "Malayalam (മലയാളം)" },
  { code: "ta", label: "Tamil (தமிழ்)" },
  { code: "te", label: "Telugu (తెలుగు)" },
  { code: "bn", label: "Bengali (বাংলা)" },
  { code: "mr", label: "Marathi (मराठी)" },
  { code: "ur", label: "Urdu (اردو)" },
] as const;

export const AI_TASK_TYPES = [
  "assistant_chat",
  "summarize",
  "translate",
  "smart_reply",
  "rewrite",
  "extract_tasks",
  "semantic_search",
  "transcribe",
  "meeting_summary",
] as const;
export const AiTaskTypeSchema = z.enum(AI_TASK_TYPES);
export type AiTaskType = z.infer<typeof AiTaskTypeSchema>;

export const AI_SOCKET_EVENTS = {
  REQUEST_STARTED: "ai:request_started",
  REQUEST_COMPLETED: "ai:request_completed",
  REQUEST_FAILED: "ai:request_failed",
  ACTION_DRAFTED: "ai:action_drafted",
  ACTION_APPROVED: "ai:action_approved",
  USAGE_LIMIT_REACHED: "ai:usage_limit_reached",
} as const;

export const UpdateAiPreferencesSchema = z
  .object({
    privacyMode: AiPrivacyModeSchema.optional(),
    preferredLanguage: z.string().min(2).max(16).optional(),
    translationLanguage: z.string().min(2).max(16).optional(),
    defaultTone: AiToneSchema.optional(),
    smartReplyEnabled: z.boolean().optional(),
    autoTranslateEnabled: z.boolean().optional(),
    voiceTranscriptionEnabled: z.boolean().optional(),
    liveCaptionsEnabled: z.boolean().optional(),
    meetingSummariesEnabled: z.boolean().optional(),
    memoryEnabled: z.boolean().optional(),
    dailyRequestLimit: z.number().int().min(1).max(1000).optional(),
  })
  .refine((d) => Object.keys(d).length > 0, { message: "Provide at least one preference." });

export const AiExecuteRequestSchema = z.object({
  taskType: AiTaskTypeSchema,
  prompt: z.string().trim().min(1).max(8000),
  contextText: z.string().max(32_000).optional(),
  conversationId: z.string().uuid().optional(),
  targetLanguage: z.string().min(2).max(32).optional(),
  tone: AiToneSchema.optional(),
  /** Explicit per-request consent required when privacyMode === 'ask_before_cloud' */
  cloudConsentGranted: z.boolean().default(false),
});
export type AiExecuteRequestInput = z.infer<typeof AiExecuteRequestSchema>;

export const CreateAiMemorySchema = z.object({
  label: z.string().trim().min(1).max(60),
  value: z.string().trim().min(1).max(400),
});

export const ApproveAiActionSchema = z.object({
  decision: z.enum(["approve", "reject"]),
  editedPayload: z.string().max(4000).optional(),
});

export const AiFeedbackSchema = z.object({
  requestId: z.string().uuid(),
  rating: z.enum(["helpful", "unhelpful"]),
  note: z.string().max(300).optional(),
});

export interface AiPreferencesRecord {
  userId: string;
  privacyMode: AiPrivacyMode;
  preferredLanguage: string;
  translationLanguage: string;
  defaultTone: AiTone;
  smartReplyEnabled: boolean;
  autoTranslateEnabled: boolean;
  voiceTranscriptionEnabled: boolean;
  liveCaptionsEnabled: boolean;
  meetingSummariesEnabled: boolean;
  memoryEnabled: boolean;
  dailyRequestLimit: number;
  updatedAt: string;
}

export interface AiProviderStatus {
  activeProvider: AiProviderKind;
  configuredProviders: Array<{
    provider: AiProviderKind;
    model: string;
    isCloud: boolean;
    retentionNote: string;
  }>;
  cloudConfigured: boolean;
  onDeviceBrowserNote: string;
  e2eeNote: string;
}

export interface AiExecuteResponse {
  requestId: string;
  taskType: AiTaskType;
  provider: AiProviderKind;
  model: string;
  isCloud: boolean;
  output: string;
  promptInjectionFlagged: boolean;
  disclaimer: string;
  estimatedTokens: number;
  estimatedCostUsd: number;
  latencyMs: number;
}

export interface AiMemoryItemRecord {
  id: string;
  userId: string;
  label: string;
  value: string;
  createdAt: string;
}

export interface AiActionDraftRecord {
  id: string;
  userId: string;
  actionType: "draft_message" | "draft_announcement" | "draft_poll" | "draft_event" | "draft_task";
  targetConversationId: string | null;
  payloadText: string;
  status: "pending_approval" | "approved" | "rejected" | "executed";
  createdAt: string;
}

export interface AiUsageSummary {
  requestsToday: number;
  dailyLimit: number;
  totalTokensToday: number;
  estimatedCostUsdToday: number;
}
