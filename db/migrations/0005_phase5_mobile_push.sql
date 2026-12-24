-- =============================================================================
-- Nodus — Migration 0005: Phase 5 Mobile Push Notification Tokens
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Security:
--   - Stores push delivery tokens ONLY (Expo / FCM / APNs) — zero message bodies.
--   - Bound to both user_id and device_id with cascading delete on revoke/logout.
--   - RLS enforced so users manage only their own device tokens.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.push_tokens (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_id   UUID NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  provider    TEXT NOT NULL,
  token       TEXT NOT NULL,
  app_version TEXT NOT NULL DEFAULT '0.5.0',
  enabled     BOOLEAN NOT NULL DEFAULT true,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT push_tokens_provider_chk CHECK (provider IN ('expo', 'fcm', 'apns')),
  CONSTRAINT push_tokens_device_provider_uniq UNIQUE (device_id, provider)
);

CREATE INDEX IF NOT EXISTS idx_push_tokens_user_enabled
  ON public.push_tokens (user_id, enabled)
  WHERE enabled = true;

ALTER TABLE public.push_tokens ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS push_tokens_manage_own ON public.push_tokens;
CREATE POLICY push_tokens_manage_own ON public.push_tokens FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
