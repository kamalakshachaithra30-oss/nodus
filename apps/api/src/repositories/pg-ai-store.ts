import type pg from "pg";
import type {
  AiActionDraftRecord,
  AiMemoryItemRecord,
  AiPreferencesRecord,
  AiPrivacyMode,
  AiTone,
  AiUsageSummary,
} from "@nodus/shared-types";
import { AppError } from "../lib/errors.js";
import type { AiStore, AiUsageLogInput } from "./ai-store.js";

function mapPrefs(userId: string, r?: Record<string, unknown>): AiPreferencesRecord {
  return {
    userId,
    privacyMode: (r?.privacy_mode as AiPrivacyMode) ?? "ask_before_cloud",
    preferredLanguage: String(r?.preferred_language ?? "en"),
    translationLanguage: String(r?.translation_language ?? "en"),
    defaultTone: (r?.default_tone as AiTone) ?? "friendly",
    smartReplyEnabled: r?.smart_reply_enabled !== undefined ? Boolean(r.smart_reply_enabled) : true,
    autoTranslateEnabled: Boolean(r?.auto_translate_enabled ?? false),
    voiceTranscriptionEnabled: r?.voice_transcription_enabled !== undefined ? Boolean(r.voice_transcription_enabled) : true,
    liveCaptionsEnabled: Boolean(r?.live_captions_enabled ?? false),
    meetingSummariesEnabled: Boolean(r?.meeting_summaries_enabled ?? false),
    memoryEnabled: Boolean(r?.memory_enabled ?? false),
    dailyRequestLimit: Number(r?.daily_request_limit ?? 50),
    updatedAt: r?.updated_at ? new Date(String(r.updated_at)).toISOString() : new Date().toISOString(),
  };
}

export class PostgresAiStore implements AiStore {
  constructor(private readonly pool: pg.Pool | null) {}

  private getPool(): pg.Pool {
    if (!this.pool) {
      throw new AppError(503, "SERVICE_UNAVAILABLE", "Database connection is not configured.");
    }
    return this.pool;
  }

  async getPreferences(userId: string): Promise<AiPreferencesRecord> {
    const res = await this.getPool().query(`SELECT * FROM public.ai_user_preferences WHERE user_id = $1`, [userId]);
    return mapPrefs(userId, res.rows[0]);
  }

  async updatePreferences(
    userId: string,
    patch: Partial<Omit<AiPreferencesRecord, "userId" | "updatedAt">>
  ): Promise<AiPreferencesRecord> {
    const cur = await this.getPreferences(userId);
    const m = { ...cur, ...patch };
    const res = await this.getPool().query(
      `INSERT INTO public.ai_user_preferences (
         user_id, privacy_mode, preferred_language, translation_language, default_tone,
         smart_reply_enabled, auto_translate_enabled, voice_transcription_enabled,
         live_captions_enabled, meeting_summaries_enabled, memory_enabled, daily_request_limit, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,now())
       ON CONFLICT (user_id) DO UPDATE SET
         privacy_mode = EXCLUDED.privacy_mode,
         preferred_language = EXCLUDED.preferred_language,
         translation_language = EXCLUDED.translation_language,
         default_tone = EXCLUDED.default_tone,
         smart_reply_enabled = EXCLUDED.smart_reply_enabled,
         auto_translate_enabled = EXCLUDED.auto_translate_enabled,
         voice_transcription_enabled = EXCLUDED.voice_transcription_enabled,
         live_captions_enabled = EXCLUDED.live_captions_enabled,
         meeting_summaries_enabled = EXCLUDED.meeting_summaries_enabled,
         memory_enabled = EXCLUDED.memory_enabled,
         daily_request_limit = EXCLUDED.daily_request_limit,
         updated_at = now()
       RETURNING *`,
      [
        userId,
        m.privacyMode,
        m.preferredLanguage,
        m.translationLanguage,
        m.defaultTone,
        m.smartReplyEnabled,
        m.autoTranslateEnabled,
        m.voiceTranscriptionEnabled,
        m.liveCaptionsEnabled,
        m.meetingSummariesEnabled,
        m.memoryEnabled,
        m.dailyRequestLimit,
      ]
    );
    return mapPrefs(userId, res.rows[0]);
  }

  async getUsageSummary(userId: string, dailyLimit: number): Promise<AiUsageSummary> {
    const res = await this.getPool().query(
      `SELECT COUNT(*)::int AS reqs, COALESCE(SUM(estimated_tokens),0)::int AS tokens, COALESCE(SUM(estimated_cost_usd),0)::float AS cost
       FROM public.ai_usage_records
       WHERE user_id = $1 AND created_at >= date_trunc('day', now())`,
      [userId]
    );
    const r = res.rows[0];
    return {
      requestsToday: Number(r?.reqs ?? 0),
      dailyLimit,
      totalTokensToday: Number(r?.tokens ?? 0),
      estimatedCostUsdToday: Number(r?.cost ?? 0),
    };
  }

  async recordUsage(input: AiUsageLogInput): Promise<void> {
    await this.getPool().query(
      `INSERT INTO public.ai_usage_records (
         request_id, user_id, task_type, provider, model, is_cloud,
         estimated_tokens, estimated_cost_usd, latency_ms, injection_flagged
       ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [
        input.requestId,
        input.userId,
        input.taskType,
        input.provider,
        input.model,
        input.isCloud,
        input.estimatedTokens,
        input.estimatedCostUsd,
        input.latencyMs,
        input.injectionFlagged,
      ]
    );
  }

  async listMemory(userId: string): Promise<AiMemoryItemRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.ai_memory_items WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      label: String(r.label),
      value: String(r.value),
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async addMemory(userId: string, label: string, value: string): Promise<AiMemoryItemRecord> {
    const res = await this.getPool().query(
      `INSERT INTO public.ai_memory_items (user_id, label, value) VALUES ($1, $2, $3) RETURNING *`,
      [userId, label, value]
    );
    const r = res.rows[0]!;
    return {
      id: String(r.id),
      userId: String(r.user_id),
      label: String(r.label),
      value: String(r.value),
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async deleteMemory(userId: string, id: string): Promise<boolean> {
    const res = await this.getPool().query(`DELETE FROM public.ai_memory_items WHERE id = $1 AND user_id = $2`, [id, userId]);
    return (res.rowCount ?? 0) > 0;
  }

  async listDrafts(userId: string): Promise<AiActionDraftRecord[]> {
    const res = await this.getPool().query(
      `SELECT * FROM public.ai_action_drafts WHERE user_id = $1 ORDER BY created_at DESC LIMIT 50`,
      [userId]
    );
    return res.rows.map((r) => ({
      id: String(r.id),
      userId: String(r.user_id),
      actionType: r.action_type as AiActionDraftRecord["actionType"],
      targetConversationId: r.target_conversation_id ? String(r.target_conversation_id) : null,
      payloadText: String(r.payload_text),
      status: r.status as AiActionDraftRecord["status"],
      createdAt: new Date(String(r.created_at)).toISOString(),
    }));
  }

  async updateDraftDecision(
    userId: string,
    draftId: string,
    decision: "approve" | "reject",
    editedPayload?: string
  ): Promise<AiActionDraftRecord> {
    const status = decision === "approve" ? "approved" : "rejected";
    const res = await this.getPool().query(
      `UPDATE public.ai_action_drafts
       SET status = $3, payload_text = COALESCE($4, payload_text)
       WHERE id = $1 AND user_id = $2 RETURNING *`,
      [draftId, userId, status, editedPayload ?? null]
    );
    const r = res.rows[0];
    if (!r) throw new AppError(404, "NOT_FOUND", "Action draft not found.");
    return {
      id: String(r.id),
      userId: String(r.user_id),
      actionType: r.action_type as AiActionDraftRecord["actionType"],
      targetConversationId: r.target_conversation_id ? String(r.target_conversation_id) : null,
      payloadText: String(r.payload_text),
      status: r.status as AiActionDraftRecord["status"],
      createdAt: new Date(String(r.created_at)).toISOString(),
    };
  }

  async recordFeedback(userId: string, requestId: string, rating: "helpful" | "unhelpful", note?: string): Promise<void> {
    await this.getPool().query(
      `INSERT INTO public.ai_feedback (user_id, request_id, rating, note) VALUES ($1,$2,$3,$4)`,
      [userId, requestId, rating, note ?? null]
    );
  }
}
