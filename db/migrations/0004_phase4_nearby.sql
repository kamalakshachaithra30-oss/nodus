-- =============================================================================
-- Nodus — Migration 0004: Phase 4 Web Nearby Communication & Trust Records
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Tables created:
--   1. public.paired_devices           (trusted peer relationships & revocation)
--   2. public.peer_pairing_requests    (short-lived one-time pairing invitations)
--   3. public.peer_connection_sessions (lightweight WebRTC session metadata)
--   4. public.direct_delivery_receipts (direct P2P ACKs reconciled w/ server)
--
-- Security:
--   - Zero permanent SDP/ICE stored indefinitely.
--   - Zero private keys or TURN secrets stored here.
--   - One-time unique nonces prevent replay attacks.
--   - RLS enabled on every table.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.paired_devices (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id              UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  local_device_id      UUID NOT NULL,
  peer_user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  peer_device_id       UUID NOT NULL,
  peer_device_name     TEXT NOT NULL,
  peer_platform        TEXT NOT NULL DEFAULT 'web',
  peer_public_key_spki TEXT,
  safety_fingerprint   TEXT NOT NULL,
  trust_status         TEXT NOT NULL DEFAULT 'trusted',
  last_connected_at    TIMESTAMPTZ,
  paired_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at           TIMESTAMPTZ,

  CONSTRAINT paired_devices_platform_chk CHECK (peer_platform IN ('web', 'pwa', 'android', 'ios', 'desktop')),
  CONSTRAINT paired_devices_trust_chk CHECK (trust_status IN ('trusted', 'blocked', 'revoked')),
  CONSTRAINT paired_devices_uniq UNIQUE (user_id, local_device_id, peer_user_id, peer_device_id)
);

CREATE INDEX IF NOT EXISTS idx_paired_devices_user_trust
  ON public.paired_devices (user_id, trust_status, paired_at DESC);
CREATE INDEX IF NOT EXISTS idx_paired_devices_peer
  ON public.paired_devices (peer_user_id, peer_device_id);

CREATE TABLE IF NOT EXISTS public.peer_pairing_requests (
  id                      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  inviter_user_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  inviter_device_id       UUID NOT NULL,
  inviter_device_name     TEXT NOT NULL,
  inviter_public_key_spki TEXT,
  inviter_fingerprint     TEXT NOT NULL,
  invitee_user_id         UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  invitee_device_id       UUID,
  invitee_device_name     TEXT,
  invitee_public_key_spki TEXT,
  invitee_fingerprint     TEXT,
  nonce                   TEXT NOT NULL UNIQUE,
  status                  TEXT NOT NULL DEFAULT 'pending',
  expires_at              TIMESTAMPTZ NOT NULL,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT pairing_req_status_chk CHECK (status IN ('pending', 'approved', 'rejected', 'expired', 'consumed'))
);

CREATE INDEX IF NOT EXISTS idx_pairing_requests_inviter
  ON public.peer_pairing_requests (inviter_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_pairing_requests_expiry
  ON public.peer_pairing_requests (expires_at)
  WHERE status = 'pending';

CREATE TABLE IF NOT EXISTS public.peer_connection_sessions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id           UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  paired_device_id  UUID REFERENCES public.paired_devices(id) ON DELETE SET NULL,
  peer_device_id    UUID NOT NULL,
  connection_type   TEXT NOT NULL DEFAULT 'webrtc_p2p',
  candidate_type    TEXT,
  rtt_ms            INT,
  bytes_sent        BIGINT NOT NULL DEFAULT 0,
  bytes_received    BIGINT NOT NULL DEFAULT 0,
  disconnect_reason TEXT,
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at          TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_peer_sessions_user_time
  ON public.peer_connection_sessions (user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.direct_delivery_receipts (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id      UUID NOT NULL,
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_user_id  UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  peer_device_id  UUID NOT NULL,
  state           TEXT NOT NULL,
  recorded_at     TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT direct_receipts_state_chk CHECK (state IN ('accepted_nearby', 'delivered', 'read')),
  CONSTRAINT direct_receipts_uniq UNIQUE (message_id, peer_device_id, state)
);

-- RLS Policies
ALTER TABLE public.paired_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.peer_pairing_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.peer_connection_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.direct_delivery_receipts ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS paired_devices_select_own ON public.paired_devices;
CREATE POLICY paired_devices_select_own ON public.paired_devices FOR SELECT
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS paired_devices_modify_own ON public.paired_devices;
CREATE POLICY paired_devices_modify_own ON public.paired_devices FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS pairing_requests_select_participant ON public.peer_pairing_requests;
CREATE POLICY pairing_requests_select_participant ON public.peer_pairing_requests FOR SELECT
  USING (auth.uid() = inviter_user_id OR auth.uid() = invitee_user_id);
DROP POLICY IF EXISTS pairing_requests_insert_inviter ON public.peer_pairing_requests;
CREATE POLICY pairing_requests_insert_inviter ON public.peer_pairing_requests FOR INSERT
  WITH CHECK (auth.uid() = inviter_user_id);

DROP POLICY IF EXISTS peer_sessions_manage_own ON public.peer_connection_sessions;
CREATE POLICY peer_sessions_manage_own ON public.peer_connection_sessions FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS direct_receipts_select_member ON public.direct_delivery_receipts;
CREATE POLICY direct_receipts_select_member ON public.direct_delivery_receipts FOR SELECT
  USING (public.is_conversation_member(conversation_id, auth.uid()));
DROP POLICY IF EXISTS direct_receipts_insert_own ON public.direct_delivery_receipts;
CREATE POLICY direct_receipts_insert_own ON public.direct_delivery_receipts FOR INSERT
  WITH CHECK (auth.uid() = sender_user_id);
