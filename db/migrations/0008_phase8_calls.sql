-- =============================================================================
-- Nodus — Migration 0008: Phase 8 Voice & Video Communication
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Security & Privacy:
--   - Zero audio/video streams or recordings stored here!
--   - Every call references the canonical `public.conversations(id)`.
--   - RLS enabled on every table; users view only their own calls & settings.
-- =============================================================================

CREATE TABLE IF NOT EXISTS public.call_sessions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id   UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  call_type         TEXT NOT NULL CHECK (call_type IN ('direct', 'group', 'channel')),
  media_kind        TEXT NOT NULL CHECK (media_kind IN ('audio', 'video')),
  route             TEXT NOT NULL DEFAULT 'internet_webrtc' CHECK (route IN ('internet_webrtc', 'nearby_local', 'sfu_livekit')),
  initiator_user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  peer_user_id      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  state             TEXT NOT NULL CHECK (state IN ('IDLE','INITIATING','RINGING','ACCEPTED','CONNECTING','CONNECTED','RECONNECTING','ON_HOLD','ENDING','ENDED','DECLINED','MISSED','BUSY','FAILED','EXPIRED')),
  started_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  connected_at      TIMESTAMPTZ,
  ended_at          TIMESTAMPTZ,
  duration_sec      INT,
  end_reason        TEXT
);

CREATE INDEX IF NOT EXISTS idx_call_sessions_conv ON public.call_sessions (conversation_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_call_sessions_initiator ON public.call_sessions (initiator_user_id, started_at DESC);
CREATE INDEX IF NOT EXISTS idx_call_sessions_peer ON public.call_sessions (peer_user_id, started_at DESC);

CREATE TABLE IF NOT EXISTS public.call_participants (
  call_id        UUID NOT NULL REFERENCES public.call_sessions(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role           TEXT NOT NULL DEFAULT 'participant' CHECK (role IN ('host', 'moderator', 'participant')),
  joined_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at        TIMESTAMPTZ,
  hidden_by_user BOOLEAN NOT NULL DEFAULT false,

  PRIMARY KEY (call_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.call_events (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  call_id     UUID NOT NULL REFERENCES public.call_sessions(id) ON DELETE CASCADE,
  actor_id    UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  event_type  TEXT NOT NULL,
  metadata    JSONB NOT NULL DEFAULT '{}'::jsonb,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_call_events_call ON public.call_events (call_id, recorded_at ASC);

CREATE TABLE IF NOT EXISTS public.call_privacy_settings (
  user_id                 UUID PRIMARY KEY REFERENCES public.profiles(id) ON DELETE CASCADE,
  allow_calls_from        TEXT NOT NULL DEFAULT 'everyone' CHECK (allow_calls_from IN ('everyone', 'contacts', 'conversation_members', 'nobody')),
  allow_group_calls       BOOLEAN NOT NULL DEFAULT true,
  allow_community_calls   BOOLEAN NOT NULL DEFAULT true,
  silence_unknown_callers BOOLEAN NOT NULL DEFAULT false,
  do_not_disturb          BOOLEAN NOT NULL DEFAULT false,
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.group_call_rooms (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  call_session_id UUID NOT NULL REFERENCES public.call_sessions(id) ON DELETE CASCADE,
  title           TEXT NOT NULL DEFAULT 'Group Call',
  media_kind      TEXT NOT NULL CHECK (media_kind IN ('audio', 'video')),
  host_user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  locked          BOOLEAN NOT NULL DEFAULT false,
  status          TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'ended')),
  sfu_provider    TEXT NOT NULL DEFAULT 'livekit',
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  ended_at        TIMESTAMPTZ
);

CREATE INDEX IF NOT EXISTS idx_group_call_rooms_conv_active
  ON public.group_call_rooms (conversation_id, status)
  WHERE status = 'active';

-- RLS Policies
ALTER TABLE public.call_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.call_participants ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.call_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.call_privacy_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_call_rooms ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS call_sessions_select_own ON public.call_sessions;
CREATE POLICY call_sessions_select_own ON public.call_sessions FOR SELECT
  USING (
    initiator_user_id = auth.uid()
    OR peer_user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.call_participants cp WHERE cp.call_id = id AND cp.user_id = auth.uid())
  );

DROP POLICY IF EXISTS call_participants_select_own ON public.call_participants;
CREATE POLICY call_participants_select_own ON public.call_participants FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.call_sessions cs WHERE cs.id = call_id AND cs.initiator_user_id = auth.uid())
  );

DROP POLICY IF EXISTS call_events_select_participant ON public.call_events;
CREATE POLICY call_events_select_participant ON public.call_events FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.call_participants cp
      WHERE cp.call_id = call_id AND cp.user_id = auth.uid()
    )
  );

DROP POLICY IF EXISTS call_privacy_manage_own ON public.call_privacy_settings;
CREATE POLICY call_privacy_manage_own ON public.call_privacy_settings FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

DROP POLICY IF EXISTS group_call_rooms_select_member ON public.group_call_rooms;
CREATE POLICY group_call_rooms_select_member ON public.group_call_rooms FOR SELECT
  USING (public.is_conversation_member(conversation_id, auth.uid()));
