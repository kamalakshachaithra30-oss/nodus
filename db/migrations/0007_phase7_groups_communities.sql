-- =============================================================================
-- Nodus — Migration 0007: Phase 7 Advanced Groups, Communities & Spaces
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Core invariant:
--   Every group and community channel links 1:1 to a canonical
--   `public.conversations(id)` row — ONE unified messaging engine across
--   Internet, Offline, Nearby, and Mesh!
--
-- Security:
--   - Invitation tokens are stored ONLY as SHA-256 hashes (raw token shown once).
--   - Role checks enforced by backend API + RLS policies on every table.
--   - `key_epoch` tracks membership-change epochs for future MLS (RFC 9420)
--     group E2EE rotation without falsely claiming MLS is active yet.
-- =============================================================================

-- Allow 'restricted' role on conversation_members cleanly
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'conversation_members_role_chk'
  ) THEN
    ALTER TABLE public.conversation_members DROP CONSTRAINT conversation_members_role_chk;
  END IF;
END $$;

ALTER TABLE public.conversation_members
  ADD CONSTRAINT conversation_members_role_chk
  CHECK (role IN ('owner', 'admin', 'moderator', 'member', 'restricted'));

-- -----------------------------------------------------------------------------
-- 1. communities & community_members
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.communities (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name        TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  logo_url    TEXT,
  cover_url   TEXT,
  category    TEXT NOT NULL DEFAULT 'public_interest',
  visibility  TEXT NOT NULL DEFAULT 'private',
  rules       TEXT NOT NULL DEFAULT '',
  owner_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT communities_vis_chk CHECK (visibility IN ('public', 'private', 'invite_only', 'approval_required', 'unlisted'))
);

CREATE INDEX IF NOT EXISTS idx_communities_public_search
  ON public.communities (visibility, category, created_at DESC)
  WHERE visibility = 'public';

CREATE TABLE IF NOT EXISTS public.community_members (
  community_id UUID NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  user_id      UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role         TEXT NOT NULL DEFAULT 'member',
  joined_at    TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (community_id, user_id),
  CONSTRAINT community_members_role_chk CHECK (role IN ('owner', 'admin', 'moderator', 'member', 'restricted'))
);

-- -----------------------------------------------------------------------------
-- 2. groups (metadata wrapping a `type='group'` conversation)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.groups (
  id                             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id                UUID NOT NULL UNIQUE REFERENCES public.conversations(id) ON DELETE CASCADE,
  community_id                   UUID REFERENCES public.communities(id) ON DELETE SET NULL,
  name                           TEXT NOT NULL,
  description                    TEXT NOT NULL DEFAULT '',
  avatar_url                     TEXT,
  category                       TEXT NOT NULL DEFAULT 'friends',
  custom_category                TEXT,
  visibility                     TEXT NOT NULL DEFAULT 'private',
  rules                          TEXT NOT NULL DEFAULT '',
  history_visible_to_new_members BOOLEAN NOT NULL DEFAULT false,
  key_epoch                      INT NOT NULL DEFAULT 1,
  created_by                     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at                     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at                     TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT groups_vis_chk CHECK (visibility IN ('public', 'private', 'invite_only', 'approval_required', 'unlisted'))
);

CREATE INDEX IF NOT EXISTS idx_groups_community ON public.groups (community_id);
CREATE INDEX IF NOT EXISTS idx_groups_public ON public.groups (visibility, category) WHERE visibility = 'public';

-- -----------------------------------------------------------------------------
-- 3. channels (metadata wrapping a `type='channel'` conversation in a community)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.channels (
  id                             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  community_id                   UUID NOT NULL REFERENCES public.communities(id) ON DELETE CASCADE,
  conversation_id                UUID NOT NULL UNIQUE REFERENCES public.conversations(id) ON DELETE CASCADE,
  name                           TEXT NOT NULL,
  description                    TEXT NOT NULL DEFAULT '',
  channel_type                   TEXT NOT NULL DEFAULT 'general',
  allow_attachments              BOOLEAN NOT NULL DEFAULT true,
  slow_mode_seconds              INT NOT NULL DEFAULT 0 CHECK (slow_mode_seconds BETWEEN 0 AND 3600),
  history_visible_to_new_members BOOLEAN NOT NULL DEFAULT true,
  requires_moderation            BOOLEAN NOT NULL DEFAULT false,
  min_role_to_send               TEXT NOT NULL DEFAULT 'member',
  created_at                     TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT channels_type_chk CHECK (channel_type IN ('general', 'announcement', 'readonly', 'topic', 'qa', 'events', 'media', 'voice')),
  CONSTRAINT channels_min_role_chk CHECK (min_role_to_send IN ('owner', 'admin', 'moderator', 'member', 'restricted'))
);

CREATE INDEX IF NOT EXISTS idx_channels_community ON public.channels (community_id, created_at ASC);

-- -----------------------------------------------------------------------------
-- 4. invitations (hashed token ONLY!), join requests, bans, moderation
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.group_invitations (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id   UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  created_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  max_uses   INT CHECK (max_uses IS NULL OR max_uses >= 1),
  uses_count INT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.group_join_requests (
  id          UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id    UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  note        TEXT NOT NULL DEFAULT '',
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  reviewed_at TIMESTAMPTZ,

  CONSTRAINT group_join_req_uniq UNIQUE (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.group_bans (
  group_id   UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  banned_by  UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  reason     TEXT NOT NULL,
  expires_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (group_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.moderation_actions (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id          UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  actor_user_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_user_id    UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  target_message_id UUID,
  action_type       TEXT NOT NULL,
  reason            TEXT NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_mod_actions_group ON public.moderation_actions (group_id, created_at DESC);

-- Track MLS/key-epoch transitions cleanly whenever group membership changes
CREATE TABLE IF NOT EXISTS public.group_member_key_epochs (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id   UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  epoch      INT NOT NULL,
  reason     TEXT NOT NULL,
  actor_id   UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT group_epoch_uniq UNIQUE (group_id, epoch)
);

-- -----------------------------------------------------------------------------
-- 5. Polls & Events
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.polls (
  id             UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id       UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  question       TEXT NOT NULL,
  allow_multiple BOOLEAN NOT NULL DEFAULT false,
  is_anonymous   BOOLEAN NOT NULL DEFAULT false,
  closes_at      TIMESTAMPTZ,
  created_by     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.poll_options (
  id      UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  poll_id UUID NOT NULL REFERENCES public.polls(id) ON DELETE CASCADE,
  text    TEXT NOT NULL,
  pos     INT NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS public.poll_votes (
  poll_id    UUID NOT NULL REFERENCES public.polls(id) ON DELETE CASCADE,
  option_id  UUID NOT NULL REFERENCES public.poll_options(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (poll_id, option_id, user_id)
);

CREATE TABLE IF NOT EXISTS public.group_events (
  id               UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  group_id         UUID NOT NULL REFERENCES public.groups(id) ON DELETE CASCADE,
  title            TEXT NOT NULL,
  description      TEXT NOT NULL DEFAULT '',
  starts_at        TIMESTAMPTZ NOT NULL,
  ends_at          TIMESTAMPTZ,
  location_or_link TEXT NOT NULL DEFAULT '',
  created_by       UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.event_rsvps (
  event_id   UUID NOT NULL REFERENCES public.group_events(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  status     TEXT NOT NULL CHECK (status IN ('going', 'maybe', 'declined')),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (event_id, user_id)
);

-- -----------------------------------------------------------------------------
-- Row Level Security (RLS) on every Phase 7 table
-- -----------------------------------------------------------------------------
ALTER TABLE public.communities ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.community_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.channels ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_join_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_bans ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.moderation_actions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_member_key_epochs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.polls ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poll_options ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.poll_votes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.group_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.event_rsvps ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS communities_select_vis ON public.communities;
CREATE POLICY communities_select_vis ON public.communities FOR SELECT
  USING (
    visibility = 'public'
    OR owner_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.community_members cm WHERE cm.community_id = id AND cm.user_id = auth.uid())
  );

DROP POLICY IF EXISTS community_members_select_member ON public.community_members;
CREATE POLICY community_members_select_member ON public.community_members FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (SELECT 1 FROM public.community_members cm WHERE cm.community_id = community_id AND cm.user_id = auth.uid())
  );

DROP POLICY IF EXISTS groups_select_member_or_public ON public.groups;
CREATE POLICY groups_select_member_or_public ON public.groups FOR SELECT
  USING (
    visibility = 'public'
    OR public.is_conversation_member(conversation_id, auth.uid())
  );

DROP POLICY IF EXISTS channels_select_community_member ON public.channels;
CREATE POLICY channels_select_community_member ON public.channels FOR SELECT
  USING (
    EXISTS (SELECT 1 FROM public.community_members cm WHERE cm.community_id = community_id AND cm.user_id = auth.uid())
  );

DROP POLICY IF EXISTS group_invites_select_member ON public.group_invitations;
CREATE POLICY group_invites_select_member ON public.group_invitations FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.groups g
      WHERE g.id = group_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS group_join_req_select ON public.group_join_requests;
CREATE POLICY group_join_req_select ON public.group_join_requests FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.groups g
      WHERE g.id = group_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS group_bans_select_member ON public.group_bans;
CREATE POLICY group_bans_select_member ON public.group_bans FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.groups g
      WHERE g.id = group_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS mod_actions_select_member ON public.moderation_actions;
CREATE POLICY mod_actions_select_member ON public.moderation_actions FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.groups g
      WHERE g.id = group_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS group_epochs_select_member ON public.group_member_key_epochs;
CREATE POLICY group_epochs_select_member ON public.group_member_key_epochs FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.groups g
      WHERE g.id = group_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS polls_select_member ON public.polls;
CREATE POLICY polls_select_member ON public.polls FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.groups g
      WHERE g.id = group_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS poll_options_select_member ON public.poll_options;
CREATE POLICY poll_options_select_member ON public.poll_options FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.polls p
      JOIN public.groups g ON g.id = p.group_id
      WHERE p.id = poll_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS poll_votes_select_member ON public.poll_votes;
CREATE POLICY poll_votes_select_member ON public.poll_votes FOR SELECT
  USING (
    user_id = auth.uid()
    OR EXISTS (
      SELECT 1 FROM public.polls p
      JOIN public.groups g ON g.id = p.group_id
      WHERE p.id = poll_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS group_events_select_member ON public.group_events;
CREATE POLICY group_events_select_member ON public.group_events FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.groups g
      WHERE g.id = group_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );

DROP POLICY IF EXISTS event_rsvps_select_member ON public.event_rsvps;
CREATE POLICY event_rsvps_select_member ON public.event_rsvps FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.group_events e
      JOIN public.groups g ON g.id = e.group_id
      WHERE e.id = event_id AND public.is_conversation_member(g.conversation_id, auth.uid())
    )
  );
