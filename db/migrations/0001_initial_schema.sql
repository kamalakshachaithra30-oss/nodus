-- =============================================================================
-- Nodus — Migration 0001: Initial Phase 1 Foundation Schema
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Tables created:
--   1. public.profiles         (linked 1:1 to auth.users, zero passwords stored)
--   2. public.user_settings    (theme, accent, privacy, relay quotas, AI consent)
--   3. public.devices          (registered client devices & capabilities)
--   4. public.device_sessions  (active/revocable sessions bound to devices)
--   5. public.audit_logs       (append-only security & account events)
--
-- Security:
--   - Row Level Security (RLS) enabled on every table.
--   - Users cannot self-promote role/is_suspended via RLS or trigger.
--   - Users cannot read another user's private settings, devices, or sessions.
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "citext";
CREATE EXTENSION IF NOT EXISTS "pg_trgm";

-- Shared updated_at trigger function
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

-- -----------------------------------------------------------------------------
-- 1. profiles
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.profiles (
  id              UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  username        CITEXT NOT NULL UNIQUE,
  display_name    TEXT NOT NULL,
  bio             TEXT NOT NULL DEFAULT '',
  status_text     TEXT NOT NULL DEFAULT '',
  avatar_url      TEXT,
  role            TEXT NOT NULL DEFAULT 'user',
  account_status  TEXT NOT NULL DEFAULT 'active',
  is_discoverable BOOLEAN NOT NULL DEFAULT true,
  is_suspended    BOOLEAN NOT NULL DEFAULT false,
  last_seen_at    TIMESTAMPTZ,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at      TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT profiles_username_format_chk CHECK (username ~ '^[a-zA-Z0-9_]{3,30}$'),
  CONSTRAINT profiles_display_name_len_chk CHECK (char_length(trim(display_name)) BETWEEN 1 AND 64),
  CONSTRAINT profiles_bio_len_chk CHECK (char_length(bio) <= 280),
  CONSTRAINT profiles_status_len_chk CHECK (char_length(status_text) <= 120),
  CONSTRAINT profiles_role_chk CHECK (role IN ('user', 'moderator', 'admin')),
  CONSTRAINT profiles_account_status_chk CHECK (account_status IN ('active', 'deactivated', 'suspended'))
);

CREATE INDEX IF NOT EXISTS idx_profiles_username_trgm
  ON public.profiles USING GIN ((username::text) gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_profiles_discoverable
  ON public.profiles (is_discoverable, is_suspended)
  WHERE is_discoverable = true AND is_suspended = false;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Prevent non-service callers from escalating privileges on profiles
CREATE OR REPLACE FUNCTION public.prevent_profile_privilege_escalation()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND current_setting('role', true) = 'authenticated' THEN
    IF NEW.role IS DISTINCT FROM OLD.role
       OR NEW.is_suspended IS DISTINCT FROM OLD.is_suspended
       OR NEW.account_status IS DISTINCT FROM OLD.account_status THEN
      RAISE EXCEPTION 'Permission denied: cannot modify privileged profile fields';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_privileges ON public.profiles;
CREATE TRIGGER trg_profiles_guard_privileges
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.prevent_profile_privilege_escalation();

-- -----------------------------------------------------------------------------
-- 2. user_settings
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_settings (
  user_id                   UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  theme                     TEXT NOT NULL DEFAULT 'dark',
  accent_color              TEXT NOT NULL DEFAULT 'cobalt',
  reduced_motion            BOOLEAN NOT NULL DEFAULT false,
  last_seen_visibility      TEXT NOT NULL DEFAULT 'contacts',
  profile_photo_visibility  TEXT NOT NULL DEFAULT 'everyone',
  read_receipts_enabled     BOOLEAN NOT NULL DEFAULT true,
  typing_indicators_enabled BOOLEAN NOT NULL DEFAULT true,
  allow_nearby_discovery    BOOLEAN NOT NULL DEFAULT false,
  allow_mesh_relay          BOOLEAN NOT NULL DEFAULT false,
  relay_max_storage_mb      INT NOT NULL DEFAULT 50,
  relay_max_bandwidth_mb_day INT NOT NULL DEFAULT 100,
  ai_external_consent       BOOLEAN NOT NULL DEFAULT false,
  notification_prefs        JSONB NOT NULL DEFAULT '{"messages":true,"mentions":true,"security":true,"sound":true}'::jsonb,
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT user_settings_theme_chk CHECK (theme IN ('dark', 'light', 'system')),
  CONSTRAINT user_settings_accent_chk CHECK (accent_color IN ('cobalt', 'violet', 'cyan', 'emerald', 'amber', 'rose')),
  CONSTRAINT user_settings_last_seen_chk CHECK (last_seen_visibility IN ('everyone', 'contacts', 'nobody')),
  CONSTRAINT user_settings_photo_vis_chk CHECK (profile_photo_visibility IN ('everyone', 'contacts', 'nobody')),
  CONSTRAINT user_settings_relay_storage_chk CHECK (relay_max_storage_mb BETWEEN 0 AND 500),
  CONSTRAINT user_settings_relay_bw_chk CHECK (relay_max_bandwidth_mb_day BETWEEN 0 AND 1024)
);

DROP TRIGGER IF EXISTS trg_user_settings_updated_at ON public.user_settings;
CREATE TRIGGER trg_user_settings_updated_at
  BEFORE UPDATE ON public.user_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 3. devices
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.devices (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id        UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_name    TEXT NOT NULL,
  platform       TEXT NOT NULL,
  app_version    TEXT NOT NULL DEFAULT '0.1.0',
  push_token     TEXT,
  capabilities   JSONB NOT NULL DEFAULT '{"webrtc":true,"indexeddb":true,"nearbyNative":false,"meshRelay":false}'::jsonb,
  last_active_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at     TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT devices_name_len_chk CHECK (char_length(trim(device_name)) BETWEEN 1 AND 120),
  CONSTRAINT devices_platform_chk CHECK (platform IN ('web', 'pwa', 'android', 'ios', 'desktop'))
);

CREATE INDEX IF NOT EXISTS idx_devices_user_active
  ON public.devices (user_id, last_active_at DESC)
  WHERE revoked_at IS NULL;

-- -----------------------------------------------------------------------------
-- 4. device_sessions
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.device_sessions (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_id       UUID NOT NULL REFERENCES public.devices(id) ON DELETE CASCADE,
  auth_session_id TEXT UNIQUE,
  ip_prefix       INET,
  user_agent      TEXT,
  expires_at      TIMESTAMPTZ NOT NULL,
  revoked_at      TIMESTAMPTZ,
  last_seen_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_sessions_user_active
  ON public.device_sessions (user_id, last_seen_at DESC)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_sessions_device
  ON public.device_sessions (device_id)
  WHERE revoked_at IS NULL;

-- -----------------------------------------------------------------------------
-- 5. audit_logs (append-only security/account trail)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  actor_id    UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  action      TEXT NOT NULL,
  target_type TEXT,
  target_id   TEXT,
  metadata    JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip_prefix   INET,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_time
  ON public.audit_logs (actor_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_logs_action_time
  ON public.audit_logs (action, created_at DESC);

-- -----------------------------------------------------------------------------
-- Optional Supabase Auth trigger: auto-create profile + default settings
-- Runs safely with deterministic fallback username derived from UUID prefix.
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_raw_username TEXT;
  v_display_name TEXT;
  v_safe_username TEXT;
BEGIN
  v_raw_username := COALESCE(
    NEW.raw_user_meta_data ->> 'username',
    'user_' || replace(substring(NEW.id::text, 1, 8), '-', '')
  );
  v_safe_username := regexp_replace(lower(v_raw_username), '[^a-z0-9_]', '', 'g');
  IF char_length(v_safe_username) < 3 THEN
    v_safe_username := 'user_' || replace(substring(NEW.id::text, 1, 8), '-', '');
  END IF;
  IF char_length(v_safe_username) > 30 THEN
    v_safe_username := substring(v_safe_username, 1, 30);
  END IF;

  v_display_name := COALESCE(
    NULLIF(trim(NEW.raw_user_meta_data ->> 'display_name'), ''),
    NULLIF(split_part(COALESCE(NEW.email, ''), '@', 1), ''),
    'Nodus User'
  );
  v_display_name := substring(v_display_name, 1, 64);

  -- Append random suffix if requested username already exists
  IF EXISTS (SELECT 1 FROM public.profiles WHERE username = v_safe_username) THEN
    v_safe_username := substring(v_safe_username, 1, 22) || '_' || substring(replace(NEW.id::text, '-', ''), 1, 7);
  END IF;

  INSERT INTO public.profiles (id, username, display_name)
  VALUES (NEW.id, v_safe_username, v_display_name)
  ON CONFLICT (id) DO NOTHING;

  INSERT INTO public.user_settings (user_id)
  VALUES (NEW.id)
  ON CONFLICT (user_id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- -----------------------------------------------------------------------------
-- Row Level Security (RLS) Policies
-- -----------------------------------------------------------------------------
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.device_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.audit_logs ENABLE ROW LEVEL SECURITY;

-- profiles: users can read own profile, or active discoverable profiles
DROP POLICY IF EXISTS profiles_select_own_or_discoverable ON public.profiles;
CREATE POLICY profiles_select_own_or_discoverable
  ON public.profiles FOR SELECT
  USING (
    auth.uid() = id
    OR (is_discoverable = true AND is_suspended = false AND account_status = 'active')
  );

DROP POLICY IF EXISTS profiles_insert_own ON public.profiles;
CREATE POLICY profiles_insert_own
  ON public.profiles FOR INSERT
  WITH CHECK (auth.uid() = id AND role = 'user' AND is_suspended = false);

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- user_settings: strictly private to owner
DROP POLICY IF EXISTS user_settings_select_own ON public.user_settings;
CREATE POLICY user_settings_select_own
  ON public.user_settings FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS user_settings_insert_own ON public.user_settings;
CREATE POLICY user_settings_insert_own
  ON public.user_settings FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS user_settings_update_own ON public.user_settings;
CREATE POLICY user_settings_update_own
  ON public.user_settings FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- devices: strictly private to owner
DROP POLICY IF EXISTS devices_select_own ON public.devices;
CREATE POLICY devices_select_own
  ON public.devices FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS devices_insert_own ON public.devices;
CREATE POLICY devices_insert_own
  ON public.devices FOR INSERT
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS devices_update_own ON public.devices;
CREATE POLICY devices_update_own
  ON public.devices FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS devices_delete_own ON public.devices;
CREATE POLICY devices_delete_own
  ON public.devices FOR DELETE
  USING (auth.uid() = user_id);

-- device_sessions: strictly private to owner
DROP POLICY IF EXISTS device_sessions_select_own ON public.device_sessions;
CREATE POLICY device_sessions_select_own
  ON public.device_sessions FOR SELECT
  USING (auth.uid() = user_id);

DROP POLICY IF EXISTS device_sessions_update_own ON public.device_sessions;
CREATE POLICY device_sessions_update_own
  ON public.device_sessions FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- audit_logs: owners may read only their own actor entries; inserts via server role
DROP POLICY IF EXISTS audit_logs_select_own ON public.audit_logs;
CREATE POLICY audit_logs_select_own
  ON public.audit_logs FOR SELECT
  USING (auth.uid() = actor_id);
