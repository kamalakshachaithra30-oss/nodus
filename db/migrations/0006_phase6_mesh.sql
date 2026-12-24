-- =============================================================================
-- Nodus — Migration 0006: Phase 6 Store-and-Forward Mesh Network Metadata
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- SECURITY INVARIANT:
--   - NEVER stores plaintext message bodies or private encryption keys!
--   - Relay bundles contain ONLY opaque ECDH-P256-AES-256-GCM ciphertext and
--     minimal routing metadata (`sender_tag`, `recipient_tag`, hop/TTL caps).
--   - RLS enabled on every table.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.mesh_protocol_versions (
  version     INT PRIMARY KEY,
  description TEXT NOT NULL,
  is_active   BOOLEAN NOT NULL DEFAULT true,
  released_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.mesh_protocol_versions (version, description, is_active)
VALUES (1, 'Nodus DTN Bundle Protocol v1 (ECDH-P256-AES-256-GCM, 4-byte BE framing)', true)
ON CONFLICT (version) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.mesh_relay_preferences (
  user_id                   UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  enabled                   BOOLEAN NOT NULL DEFAULT false,
  relay_only_when_charging  BOOLEAN NOT NULL DEFAULT false,
  relay_only_on_wifi        BOOLEAN NOT NULL DEFAULT true,
  allow_text_bundles        BOOLEAN NOT NULL DEFAULT true,
  allow_attachment_bundles  BOOLEAN NOT NULL DEFAULT false,
  max_storage_mb            INT NOT NULL DEFAULT 50 CHECK (max_storage_mb BETWEEN 0 AND 500),
  max_daily_bandwidth_mb    INT NOT NULL DEFAULT 100 CHECK (max_daily_bandwidth_mb BETWEEN 0 AND 1024),
  max_stored_bundles        INT NOT NULL DEFAULT 500 CHECK (max_stored_bundles BETWEEN 10 AND 5000),
  max_simultaneous_peers    INT NOT NULL DEFAULT 6 CHECK (max_simultaneous_peers BETWEEN 1 AND 16),
  max_ttl_hours             INT NOT NULL DEFAULT 24 CHECK (max_ttl_hours BETWEEN 1 AND 72),
  max_hops                  INT NOT NULL DEFAULT 5 CHECK (max_hops BETWEEN 1 AND 10),
  routing_strategy          TEXT NOT NULL DEFAULT 'adaptive' CHECK (routing_strategy IN ('direct_delivery', 'epidemic', 'spray_and_wait', 'adaptive')),
  updated_at                TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.mesh_bundles (
  bundle_id            UUID PRIMARY KEY,
  original_message_id  UUID NOT NULL,
  conversation_id      UUID NOT NULL,
  submitted_by_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sender_tag           TEXT NOT NULL,
  sender_device_id     UUID NOT NULL,
  recipient_tag        TEXT NOT NULL,
  recipient_device_id  UUID,
  protocol_version     INT NOT NULL REFERENCES public.mesh_protocol_versions(version),
  priority             TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('critical', 'high', 'normal', 'low')),
  kind                 TEXT NOT NULL DEFAULT 'text' CHECK (kind IN ('text', 'attachment_manifest', 'ack')),
  hop_count            INT NOT NULL DEFAULT 0 CHECK (hop_count >= 0),
  max_hops             INT NOT NULL CHECK (max_hops BETWEEN 1 AND 10),
  remaining_copies     INT NOT NULL DEFAULT 1 CHECK (remaining_copies >= 0 AND remaining_copies <= 8),
  payload_bytes        INT NOT NULL CHECK (payload_bytes > 0 AND payload_bytes <= 262144),
  encrypted_payload    JSONB NOT NULL,
  integrity_sha256     TEXT NOT NULL,
  expires_at           TIMESTAMPTZ NOT NULL,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT mesh_bundles_orig_msg_uniq UNIQUE (original_message_id, recipient_tag)
);

CREATE INDEX IF NOT EXISTS idx_mesh_bundles_recipient
  ON public.mesh_bundles (recipient_tag, expires_at DESC);
CREATE INDEX IF NOT EXISTS idx_mesh_bundles_expiry
  ON public.mesh_bundles (expires_at);

CREATE TABLE IF NOT EXISTS public.mesh_forwarding_events (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  bundle_id           UUID NOT NULL,
  original_message_id UUID NOT NULL,
  actor_user_id       UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type          TEXT NOT NULL CHECK (event_type IN ('created', 'received', 'stored_relay', 'forwarded', 'duplicate_suppressed', 'expired', 'evicted', 'delivered', 'server_synced', 'rejected')),
  from_device_tag     TEXT,
  to_device_tag       TEXT,
  hop_index           INT NOT NULL DEFAULT 0,
  transport           TEXT NOT NULL DEFAULT 'nearby_native' CHECK (transport IN ('nearby_native', 'webrtc_p2p', 'cloud_bridge', 'local')),
  reason              TEXT,
  recorded_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mesh_events_message
  ON public.mesh_forwarding_events (original_message_id, recorded_at ASC);

CREATE TABLE IF NOT EXISTS public.mesh_delivery_acknowledgements (
  ack_id              UUID PRIMARY KEY,
  bundle_id           UUID NOT NULL,
  original_message_id UUID NOT NULL,
  conversation_id     UUID NOT NULL,
  ack_type            TEXT NOT NULL CHECK (ack_type IN ('BUNDLE_RECEIVED', 'RELAY_STORED', 'BUNDLE_FORWARDED', 'RECIPIENT_PERSISTED', 'SERVER_SYNCHRONIZED', 'MESSAGE_READ')),
  from_device_tag     TEXT NOT NULL,
  recipient_tag       TEXT NOT NULL,
  recorded_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at          TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mesh_acks_message
  ON public.mesh_delivery_acknowledgements (original_message_id, recorded_at ASC);

CREATE TABLE IF NOT EXISTS public.mesh_attachment_chunks (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  attachment_id    UUID NOT NULL,
  chunk_index      INT NOT NULL CHECK (chunk_index >= 0),
  total_chunks     INT NOT NULL CHECK (total_chunks > 0),
  ciphertext_b64   TEXT NOT NULL,
  chunk_sha256     TEXT NOT NULL,
  size_bytes       INT NOT NULL CHECK (size_bytes > 0 AND size_bytes <= 65536),
  expires_at       TIMESTAMPTZ NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT mesh_att_chunk_uniq UNIQUE (attachment_id, chunk_index)
);

-- RLS Policies
ALTER TABLE public.mesh_protocol_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesh_relay_preferences ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesh_bundles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesh_forwarding_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesh_delivery_acknowledgements ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.mesh_attachment_chunks ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS mesh_proto_read_all ON public.mesh_protocol_versions;
CREATE POLICY mesh_proto_read_all ON public.mesh_protocol_versions FOR SELECT USING (true);

DROP POLICY IF EXISTS mesh_prefs_manage_own ON public.mesh_relay_preferences;
CREATE POLICY mesh_prefs_manage_own ON public.mesh_relay_preferences FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS mesh_bundles_select_own ON public.mesh_bundles;
CREATE POLICY mesh_bundles_select_own ON public.mesh_bundles FOR SELECT
  USING (auth.uid() = submitted_by_user_id OR public.is_conversation_member(conversation_id, auth.uid()));
DROP POLICY IF EXISTS mesh_bundles_insert_own ON public.mesh_bundles;
CREATE POLICY mesh_bundles_insert_own ON public.mesh_bundles FOR INSERT
  WITH CHECK (auth.uid() = submitted_by_user_id);

DROP POLICY IF EXISTS mesh_events_select_member ON public.mesh_forwarding_events;
CREATE POLICY mesh_events_select_member ON public.mesh_forwarding_events FOR SELECT
  USING (auth.uid() = actor_user_id);

DROP POLICY IF EXISTS mesh_acks_select_member ON public.mesh_delivery_acknowledgements;
CREATE POLICY mesh_acks_select_member ON public.mesh_delivery_acknowledgements FOR SELECT
  USING (public.is_conversation_member(conversation_id, auth.uid()));

DROP POLICY IF EXISTS mesh_chunks_select_auth ON public.mesh_attachment_chunks;
CREATE POLICY mesh_chunks_select_auth ON public.mesh_attachment_chunks FOR SELECT
  USING (auth.uid() IS NOT NULL);
