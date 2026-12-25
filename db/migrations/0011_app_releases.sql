-- =============================================================================
-- Nodus — Migration 0011: Developer App Release Manager & Android Auto-Updates
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Tables created:
--   1. public.app_releases           (immutable binary metadata per release)
--   2. public.app_release_channels   (active/previous release pointer per channel)
--   3. public.app_release_downloads  (download & install diagnostic telemetry)
--
-- Security:
--   - RLS enabled on all tables.
--   - Zero public INSERT/UPDATE/DELETE policies; all mutations & signed URLs
--     go through the authenticated Render backend with service-role creds.
--   - APK binaries live ONLY in private Supabase Storage bucket
--     `nodus-app-releases` (never stored in PostgreSQL).
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.app_releases (
  id                         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  platform                   TEXT NOT NULL DEFAULT 'android',
  channel                    TEXT NOT NULL DEFAULT 'production',
  version_name               TEXT NOT NULL,
  version_code               INT NOT NULL,
  package_id                 TEXT NOT NULL,
  title                      TEXT NOT NULL,
  release_notes              TEXT NOT NULL DEFAULT '',
  storage_bucket             TEXT NOT NULL DEFAULT 'nodus-app-releases',
  storage_path               TEXT NOT NULL,
  apk_filename               TEXT NOT NULL,
  file_size_bytes            BIGINT NOT NULL,
  sha256_hex                 TEXT,
  signing_cert_sha256        TEXT,
  min_supported_version_code INT NOT NULL DEFAULT 1,
  is_mandatory               BOOLEAN NOT NULL DEFAULT false,
  status                     TEXT NOT NULL DEFAULT 'uploading',
  validation_result          JSONB,
  download_count             BIGINT NOT NULL DEFAULT 0,
  created_by                 UUID NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  published_by               UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  published_at               TIMESTAMPTZ,
  scheduled_publish_at       TIMESTAMPTZ,
  created_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                 TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT app_releases_platform_chk CHECK (platform IN ('android')),
  CONSTRAINT app_releases_channel_chk CHECK (channel IN ('internal', 'beta', 'production')),
  CONSTRAINT app_releases_status_chk CHECK (status IN ('uploading', 'draft', 'validated', 'published', 'disabled', 'rolled_back', 'failed')),
  CONSTRAINT app_releases_version_code_chk CHECK (version_code > 0),
  CONSTRAINT app_releases_min_ver_chk CHECK (min_supported_version_code > 0),
  CONSTRAINT app_releases_file_size_chk CHECK (file_size_bytes > 0),
  CONSTRAINT app_releases_unique_ver UNIQUE (platform, channel, version_code),
  CONSTRAINT app_releases_unique_storage_path UNIQUE (storage_bucket, storage_path)
);

CREATE INDEX IF NOT EXISTS idx_app_releases_platform_channel
  ON public.app_releases (platform, channel, version_code DESC);
CREATE INDEX IF NOT EXISTS idx_app_releases_status
  ON public.app_releases (status, created_at DESC);

DROP TRIGGER IF EXISTS trg_app_releases_updated_at ON public.app_releases;
CREATE TRIGGER trg_app_releases_updated_at
  BEFORE UPDATE ON public.app_releases
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- Channel pointers allow atomic publication & rollback without deleting historical APKs
CREATE TABLE IF NOT EXISTS public.app_release_channels (
  platform            TEXT NOT NULL,
  channel             TEXT NOT NULL,
  active_release_id   UUID REFERENCES public.app_releases(id) ON DELETE SET NULL,
  previous_release_id UUID REFERENCES public.app_releases(id) ON DELETE SET NULL,
  updated_by          UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (platform, channel),
  CONSTRAINT app_release_channels_platform_chk CHECK (platform IN ('android')),
  CONSTRAINT app_release_channels_channel_chk CHECK (channel IN ('internal', 'beta', 'production'))
);

-- Seed default Android channel rows cleanly
INSERT INTO public.app_release_channels (platform, channel)
VALUES ('android', 'internal'), ('android', 'beta'), ('android', 'production')
ON CONFLICT (platform, channel) DO NOTHING;

-- Download & install diagnostic log
CREATE TABLE IF NOT EXISTS public.app_release_downloads (
  id                     UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  release_id             UUID NOT NULL REFERENCES public.app_releases(id) ON DELETE CASCADE,
  device_id              UUID,
  user_id                UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  installed_version_code INT,
  event_type             TEXT NOT NULL DEFAULT 'download_requested',
  error_message          TEXT,
  created_at             TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT app_release_downloads_event_chk CHECK (
    event_type IN ('download_requested', 'downloaded', 'checksum_failed', 'installer_launched', 'install_error')
  )
);

CREATE INDEX IF NOT EXISTS idx_app_release_downloads_release
  ON public.app_release_downloads (release_id, created_at DESC);

-- Enable RLS (service-role bypasses RLS for Render API; clients have zero direct write access)
ALTER TABLE public.app_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_release_channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.app_release_downloads ENABLE ROW LEVEL SECURITY;
