import { randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import {
  AiExecuteRequestSchema,
  AiFeedbackSchema,
  ApproveAiActionSchema,
  CreateAiMemorySchema,
  UpdateAiPreferencesSchema,
  type AiExecuteResponse,
} from "@nodus/shared-types";
import { AppError } from "../../lib/errors.js";
import { sendSuccess } from "../../lib/http.js";
import { validate } from "../../middleware/validate.js";
import type { AiStore } from "../../repositories/ai-store.js";
import type { MessagingStore } from "../../repositories/messaging-store.js";
import type { AiOrchestrator } from "./ai-providers.js";
import { buildSafeAiPrompt, estimateCostUsd, estimateTokens } from "./ai-safety.js";

const IdParams = z.object({ id: z.string().uuid() });

export function createAiRouter(
  aiStore: AiStore,
  orchestrator: AiOrchestrator,
  messagingStore: MessagingStore | undefined,
  authenticate: ReturnType<typeof import("../../middleware/auth.js").createAuthenticateMiddleware>
) {
  const router = Router();

  router.get("/status", authenticate, (_req, res) => {
    sendSuccess(res, orchestrator.getStatus());
  });

  router.get("/preferences", authenticate, async (req, res, next) => {
    try {
      const preferences = await aiStore.getPreferences(req.auth!.userId);
      const usage = await aiStore.getUsageSummary(req.auth!.userId, preferences.dailyRequestLimit);
      sendSuccess(res, { preferences, usage });
    } catch (err) {
      next(err);
    }
  });

  router.patch("/preferences", authenticate, validate({ body: UpdateAiPreferencesSchema }), async (req, res, next) => {
    try {
      const preferences = await aiStore.updatePreferences(req.auth!.userId, req.body);
      sendSuccess(res, { preferences });
    } catch (err) {
      next(err);
    }
  });

  router.post("/execute", authenticate, validate({ body: AiExecuteRequestSchema }), async (req, res, next) => {
    try {
      const userId = req.auth!.userId;
      const prefs = await aiStore.getPreferences(userId);

      // 1. Strict Privacy Mode enforcement (never bypass!)
      if (prefs.privacyMode === "disabled") {
        throw new AppError(403, "FORBIDDEN", "AI features are disabled in your privacy settings.");
      }

      const allowCloud =
        prefs.privacyMode === "cloud_enabled" ||
        (prefs.privacyMode === "ask_before_cloud" && Boolean(req.body.cloudConsentGranted));

      // 2. Check configured real provider (NEVER return fake mock AI responses!)
      const adapter = orchestrator.getActiveAdapter(allowCloud);
      if (!adapter) {
        if (prefs.privacyMode === "ask_before_cloud" && !req.body.cloudConsentGranted) {
          throw new AppError(
            403,
            "FORBIDDEN",
            "Explicit consent is required before sending content to a cloud AI provider."
          );
        }
        if (prefs.privacyMode === "on_device_only") {
          throw new AppError(
            403,
            "FORBIDDEN",
            "No local/self-hosted model configured and cloud fallback is blocked by 'On-device only' mode."
          );
        }
        throw new AppError(
          503,
          "SERVICE_UNAVAILABLE",
          "No AI provider configured on server. Set GEMINI_API_KEY, OPENAI_API_KEY, or OLLAMA_BASE_URL."
        );
      }

      // 3. Enforce per-user daily quota
      const usage = await aiStore.getUsageSummary(userId, prefs.dailyRequestLimit);
      if (usage.requestsToday >= prefs.dailyRequestLimit) {
        throw new AppError(429, "RATE_LIMITED", "Daily AI request quota reached.");
      }

      // 4. Permission-aware context verification (prevents cross-conversation leaks!)
      if (req.body.conversationId && messagingStore) {
        const isMember = await messagingStore.isConversationMember(req.body.conversationId, userId);
        if (!isMember) {
          throw new AppError(403, "FORBIDDEN", "You do not have access to this conversation context.");
        }
      }

      const safe = buildSafeAiPrompt({
        taskType: req.body.taskType,
        userPrompt: req.body.prompt,
        contextText: req.body.contextText,
        targetLanguage: req.body.targetLanguage ?? prefs.translationLanguage,
        tone: req.body.tone ?? prefs.defaultTone,
      });

      const started = Date.now();
      const result = await adapter.generate({ system: safe.system, user: safe.user });
      const latencyMs = Date.now() - started;

      const totalTokens = estimateTokens(safe.system + safe.user + result.text);
      const costUsd = estimateCostUsd(result.provider, totalTokens);
      const requestId = randomUUID();

      await aiStore.recordUsage({
        requestId,
        userId,
        taskType: req.body.taskType,
        provider: result.provider,
        model: result.model,
        isCloud: result.isCloud,
        estimatedTokens: totalTokens,
        estimatedCostUsd: costUsd,
        latencyMs,
        injectionFlagged: safe.injectionFlagged,
      });

      const payload: AiExecuteResponse = {
        requestId,
        taskType: req.body.taskType,
        provider: result.provider,
        model: result.model,
        isCloud: result.isCloud,
        output: result.text,
        promptInjectionFlagged: safe.injectionFlagged,
        disclaimer:
          req.body.taskType === "translate"
            ? "AI-generated translation — verify important names, dates, and official content."
            : "AI-generated suggestion — review carefully before sending or acting.",
        estimatedTokens: totalTokens,
        estimatedCostUsd: costUsd,
        latencyMs,
      };
      sendSuccess(res, payload);
    } catch (err) {
      next(err);
    }
  });

  router.get("/memory", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { items: await aiStore.listMemory(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/memory", authenticate, validate({ body: CreateAiMemorySchema }), async (req, res, next) => {
    try {
      const prefs = await aiStore.getPreferences(req.auth!.userId);
      if (!prefs.memoryEnabled) {
        throw new AppError(403, "FORBIDDEN", "Enable opt-in AI memory in preferences first.");
      }
      const item = await aiStore.addMemory(req.auth!.userId, req.body.label, req.body.value);
      sendSuccess(res, { item }, 201);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/memory/:id", authenticate, validate({ params: IdParams }), async (req, res, next) => {
    try {
      const deleted = await aiStore.deleteMemory(req.auth!.userId, String(req.params.id));
      sendSuccess(res, { deleted });
    } catch (err) {
      next(err);
    }
  });

  router.get("/drafts", authenticate, async (req, res, next) => {
    try {
      sendSuccess(res, { drafts: await aiStore.listDrafts(req.auth!.userId) });
    } catch (err) {
      next(err);
    }
  });

  router.post("/drafts/:id/decide", authenticate, validate({ params: IdParams, body: ApproveAiActionSchema }), async (req, res, next) => {
    try {
      const draft = await aiStore.updateDraftDecision(
        req.auth!.userId,
        String(req.params.id),
        req.body.decision,
        req.body.editedPayload
      );
      sendSuccess(res, { draft });
    } catch (err) {
      next(err);
    }
  });

  router.post("/feedback", authenticate, validate({ body: AiFeedbackSchema }), async (req, res, next) => {
    try {
      await aiStore.recordFeedback(req.auth!.userId, req.body.requestId, req.body.rating, req.body.note);
      sendSuccess(res, { recorded: true }, 201);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
