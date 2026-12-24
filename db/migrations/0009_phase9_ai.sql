-- =============================================================================
-- Nodus — Migration 0009: Phase 9 AI-Powered Communication & Privacy Controls
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Security & Privacy:
--   - Does NOT store full raw user prompts/responses in usage logs.
--   - Privacy mode defaults strictly to `ask_before_cloud`!
--   - RLS enforced on every table; zero cross-user leakage.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.ai_user_preferences (
  user_id                     UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  privacy_mode                TEXT NOT NULL DEFAULT 'ask_before_cloud' CHECK (privacy_mode IN ('disabled', 'on_device_only', 'ask_before_cloud', 'cloud_enabled')),
  preferred_language          TEXT NOT NULL DEFAULT 'en',
  translation_language        TEXT NOT NULL DEFAULT 'en',
  default_tone                TEXT NOT NULL DEFAULT 'friendly',
  smart_reply_enabled         BOOLEAN NOT NULL DEFAULT true,
  auto_translate_enabled      BOOLEAN NOT NULL DEFAULT false,
  voice_transcription_enabled BOOLEAN NOT NULL DEFAULT true,
  live_captions_enabled       BOOLEAN NOT NULL DEFAULT false,
  meeting_summaries_enabled   BOOLEAN NOT NULL DEFAULT false,
  memory_enabled              BOOLEAN NOT NULL DEFAULT false, -- Strictly opt-in!
  daily_request_limit         INT NOT NULL DEFAULT 50 CHECK (daily_request_limit BETWEEN 1 AND 1000),
  updated_at                  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_consents (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  scope       TEXT NOT NULL CHECK (scope IN ('cloud_processing', 'call_transcription', 'semantic_indexing', 'ai_memory')),
  granted     BOOLEAN NOT NULL DEFAULT false,
  granted_at  TIMESTAMPTZ,
  revoked_at  TIMESTAMPTZ,
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT ai_consents_uniq UNIQUE (user_id, scope)
);

CREATE TABLE IF NOT EXISTS public.ai_usage_records (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id         UUID NOT NULL UNIQUE,
  user_id            UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  task_type          TEXT NOT NULL,
  provider           TEXT NOT NULL,
  model              TEXT NOT NULL,
  is_cloud           BOOLEAN NOT NULL,
  estimated_tokens   INT NOT NULL DEFAULT 0,
  estimated_cost_usd NUMERIC(10, 6) NOT NULL DEFAULT 0,
  latency_ms         INT NOT NULL DEFAULT 0,
  injection_flagged  BOOLEAN NOT NULL DEFAULT false,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_day ON public.ai_usage_records (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.ai_memory_items (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  label      TEXT NOT NULL,
  value      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_action_drafts (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id                UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  action_type            TEXT NOT NULL,
  target_conversation_id UUID REFERENCES public.conversations(id) ON DELETE SET NULL,
  payload_text           TEXT NOT NULL,
  status                 TEXT NOT NULL DEFAULT 'pending_approval' CHECK (status IN ('pending_approval', 'approved', 'rejected', 'executed')),
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.ai_feedback (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  request_id UUID NOT NULL,
  rating     TEXT NOT NULL CHECK (rating IN ('helpful', 'unhelpful')),
  note       TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- RLS Policies
ALTER TABLE public.ai_user_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_consents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_usage_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_memory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_action_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.ai_feedback ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS ai_prefs_own ON public.ai_user_preferences;
CREATE POLICY ai_prefs_own ON public.ai_user_preferences FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS ai_consents_own ON public.ai_consents;
CREATE POLICY ai_consents_own ON public.ai_consents FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS ai_usage_own ON public.ai_usage_records;
CREATE POLICY ai_usage_own ON public.ai_usage_records FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS ai_memory_own ON public.ai_memory_items;
CREATE POLICY ai_memory_own ON public.ai_memory_items FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS ai_drafts_own ON public.ai_action_drafts;
CREATE POLICY ai_drafts_own ON public.ai_action_drafts FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS ai_feedback_own ON public.ai_feedback;
CREATE POLICY ai_feedback_own ON public.ai_feedback FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
