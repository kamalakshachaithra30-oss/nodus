-- =============================================================================
-- Nodus — Migration 0010: Phase 10 Privacy, Security, Trust & Digital Identity
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- SECURITY INVARIANT:
--   - ZERO private passkey credentials, plaintext TOTP secrets unencrypted,
--     or plaintext recovery codes stored in this schema!
--   - Recovery codes are stored strictly as SHA-256 hashes.
--   - RLS enforced on every table.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.user_passkeys (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  label          TEXT NOT NULL DEFAULT 'Passkey',
  credential_id  TEXT NOT NULL UNIQUE,
  public_key_b64 TEXT NOT NULL,
  sign_count     BIGINT NOT NULL DEFAULT 0,
  aaguid         TEXT,
  last_used_at   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at     TIMESTAMPTZ
);

CREATE TABLE IF NOT EXISTS public.user_mfa_methods (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  method_type      TEXT NOT NULL CHECK (method_type IN ('totp', 'passkey', 'recovery_codes')),
  label            TEXT NOT NULL,
  secret_hash_ref  TEXT, -- Reference / encrypted envelope; never plaintext password!
  enabled          BOOLEAN NOT NULL DEFAULT false,
  verified_at      TIMESTAMPTZ,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.user_recovery_codes (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  code_hash  TEXT NOT NULL,
  used_at    TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT user_recovery_codes_uniq UNIQUE (user_id, code_hash)
);

CREATE TABLE IF NOT EXISTS public.key_verification_records (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  peer_user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  peer_device_id  UUID,
  fingerprint_hex TEXT NOT NULL,
  method          TEXT NOT NULL CHECK (method IN ('qr_scan', 'safety_number', 'manual')),
  status          TEXT NOT NULL DEFAULT 'verified' CHECK (status IN ('verified', 'key_changed', 'revoked')),
  verified_at     TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT key_verif_uniq UNIQUE (user_id, peer_user_id, fingerprint_hex)
);

CREATE TABLE IF NOT EXISTS public.key_transparency_records (
  seq                BIGSERIAL PRIMARY KEY,
  user_id            UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_id          UUID,
  public_key_sha256  TEXT NOT NULL,
  event_type         TEXT NOT NULL CHECK (event_type IN ('device_registered', 'key_rotated', 'device_revoked')),
  recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_kt_user_seq ON public.key_transparency_records (user_id, seq DESC);

CREATE TABLE IF NOT EXISTS public.encrypted_backup_metadata (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id          UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  version          INT NOT NULL DEFAULT 1,
  kdf_algorithm    TEXT NOT NULL,
  cipher_algorithm TEXT NOT NULL,
  salt_base64      TEXT NOT NULL,
  size_bytes       BIGINT NOT NULL,
  sha256_hex       TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.security_events (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  event_type TEXT NOT NULL,
  risk_level TEXT NOT NULL DEFAULT 'low' CHECK (risk_level IN ('low', 'medium', 'high', 'critical')),
  outcome    TEXT NOT NULL DEFAULT 'success' CHECK (outcome IN ('success', 'blocked', 'failed')),
  summary    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sec_events_user_time ON public.security_events (user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.security_alerts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  alert_type      TEXT NOT NULL,
  severity        TEXT NOT NULL DEFAULT 'info' CHECK (severity IN ('info', 'warning', 'high')),
  message         TEXT NOT NULL,
  acknowledged_at TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.data_export_jobs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status       TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'expired')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '48 hours')
);

CREATE TABLE IF NOT EXISTS public.account_deletion_jobs (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason       TEXT,
  status       TEXT NOT NULL DEFAULT 'scheduled' CHECK (status IN ('scheduled', 'cancelled', 'completed')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scheduled_at TIMESTAMPTZ NOT NULL DEFAULT (now() + interval '7 days')
);

-- RLS Policies on EVERY Phase 10 table
ALTER TABLE public.user_passkeys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_mfa_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_recovery_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.key_verification_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.key_transparency_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.encrypted_backup_metadata ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.security_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.data_export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.account_deletion_jobs ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS passkeys_own ON public.user_passkeys;
CREATE POLICY passkeys_own ON public.user_passkeys FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS mfa_own ON public.user_mfa_methods;
CREATE POLICY mfa_own ON public.user_mfa_methods FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS rec_codes_own ON public.user_recovery_codes;
CREATE POLICY rec_codes_own ON public.user_recovery_codes FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS key_verif_own ON public.key_verification_records;
CREATE POLICY key_verif_own ON public.key_verification_records FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS kt_read_auth ON public.key_transparency_records;
CREATE POLICY kt_read_auth ON public.key_transparency_records FOR SELECT USING (auth.uid() IS NOT NULL);
DROP POLICY IF EXISTS backup_meta_own ON public.encrypted_backup_metadata;
CREATE POLICY backup_meta_own ON public.encrypted_backup_metadata FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS sec_events_own ON public.security_events;
CREATE POLICY sec_events_own ON public.security_events FOR SELECT USING (auth.uid() = user_id);
DROP POLICY IF EXISTS sec_alerts_own ON public.security_alerts;
CREATE POLICY sec_alerts_own ON public.security_alerts FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS export_jobs_own ON public.data_export_jobs;
CREATE POLICY export_jobs_own ON public.data_export_jobs FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
DROP POLICY IF EXISTS delete_jobs_own ON public.account_deletion_jobs;
CREATE POLICY delete_jobs_own ON public.account_deletion_jobs FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
