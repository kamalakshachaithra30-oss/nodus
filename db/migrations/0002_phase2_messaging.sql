-- =============================================================================
-- Nodus — Migration 0002: Phase 2 Real-Time Private Messaging Schema
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Tables created:
--   1. public.contacts
--   2. public.user_blocks
--   3. public.user_reports
--   4. public.conversations
--   5. public.conversation_members
--   6. public.messages
--   7. public.message_edits
--   8. public.message_receipts
--   9. public.message_reactions
--  10. public.message_bookmarks
--  11. public.notifications
--
-- Security:
--   - Row Level Security (RLS) enabled on every table.
--   - Users can read/write ONLY conversations they belong to.
--   - Unique direct_pair_key prevents duplicate 1:1 conversations.
--   - Unique (conversation_id, sender_id, client_msg_id) prevents duplicates.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. contacts
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.contacts (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  contact_id   UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  nickname     TEXT,
  status       TEXT NOT NULL DEFAULT 'pending',
  requested_by UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT contacts_not_self_chk CHECK (owner_id <> contact_id),
  CONSTRAINT contacts_status_chk CHECK (status IN ('pending', 'accepted', 'declined')),
  CONSTRAINT contacts_nickname_len_chk CHECK (nickname IS NULL OR char_length(nickname) <= 64),
  CONSTRAINT contacts_owner_contact_uniq UNIQUE (owner_id, contact_id)
);

CREATE INDEX IF NOT EXISTS idx_contacts_owner_status
  ON public.contacts (owner_id, status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_contacts_contact_status
  ON public.contacts (contact_id, status);

DROP TRIGGER IF EXISTS trg_contacts_updated_at ON public.contacts;
CREATE TRIGGER trg_contacts_updated_at
  BEFORE UPDATE ON public.contacts
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 2. user_blocks
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_blocks (
  blocker_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  blocked_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  reason     TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (blocker_id, blocked_id),
  CONSTRAINT user_blocks_not_self_chk CHECK (blocker_id <> blocked_id),
  CONSTRAINT user_blocks_reason_len_chk CHECK (reason IS NULL OR char_length(reason) <= 280)
);

CREATE INDEX IF NOT EXISTS idx_user_blocks_blocked ON public.user_blocks (blocked_id);

-- -----------------------------------------------------------------------------
-- 3. user_reports
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.user_reports (
  id              UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  reporter_id     UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  target_type     TEXT NOT NULL,
  target_id       UUID NOT NULL,
  reason          TEXT NOT NULL,
  details         TEXT,
  status          TEXT NOT NULL DEFAULT 'open',
  resolved_by     UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  resolution_note TEXT,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at     TIMESTAMPTZ,

  CONSTRAINT user_reports_target_type_chk CHECK (target_type IN ('user', 'message', 'space', 'channel')),
  CONSTRAINT user_reports_status_chk CHECK (status IN ('open', 'reviewing', 'resolved', 'dismissed')),
  CONSTRAINT user_reports_reason_len_chk CHECK (char_length(trim(reason)) BETWEEN 3 AND 120),
  CONSTRAINT user_reports_details_len_chk CHECK (details IS NULL OR char_length(details) <= 1000)
);

CREATE INDEX IF NOT EXISTS idx_user_reports_status_time
  ON public.user_reports (status, created_at DESC);

-- -----------------------------------------------------------------------------
-- 4. conversations (ONE conversation across every transport!)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversations (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  type              TEXT NOT NULL,
  direct_pair_key   TEXT UNIQUE,
  title             TEXT,
  description       TEXT,
  avatar_url        TEXT,
  created_by        UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  is_e2ee           BOOLEAN NOT NULL DEFAULT false,
  workspace_enabled BOOLEAN NOT NULL DEFAULT true,
  last_message_id   UUID,
  last_message_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT conversations_type_chk CHECK (type IN ('direct', 'group', 'channel', 'saved')),
  CONSTRAINT conversations_direct_pair_chk CHECK (
    (type = 'direct' AND direct_pair_key IS NOT NULL)
    OR (type <> 'direct' AND direct_pair_key IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_conversations_last_msg
  ON public.conversations (last_message_at DESC, id DESC);

DROP TRIGGER IF EXISTS trg_conversations_updated_at ON public.conversations;
CREATE TRIGGER trg_conversations_updated_at
  BEFORE UPDATE ON public.conversations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- -----------------------------------------------------------------------------
-- 5. conversation_members
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.conversation_members (
  conversation_id      UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  user_id              UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role                 TEXT NOT NULL DEFAULT 'member',
  joined_at            TIMESTAMPTZ NOT NULL DEFAULT now(),
  left_at              TIMESTAMPTZ,
  muted_until          TIMESTAMPTZ,
  is_archived          BOOLEAN NOT NULL DEFAULT false,
  is_pinned            BOOLEAN NOT NULL DEFAULT false,
  is_marked_unread     BOOLEAN NOT NULL DEFAULT false,
  last_read_message_id UUID,
  last_read_at         TIMESTAMPTZ,
  unread_count         INT NOT NULL DEFAULT 0,
  draft_text           TEXT,
  cleared_before_at    TIMESTAMPTZ,
  hidden_at            TIMESTAMPTZ,

  PRIMARY KEY (conversation_id, user_id),
  CONSTRAINT conv_members_role_chk CHECK (role IN ('owner', 'admin', 'member')),
  CONSTRAINT conv_members_unread_chk CHECK (unread_count >= 0),
  CONSTRAINT conv_members_draft_len_chk CHECK (draft_text IS NULL OR char_length(draft_text) <= 4000)
);

CREATE INDEX IF NOT EXISTS idx_conv_members_user_inbox
  ON public.conversation_members (user_id, is_archived, is_pinned DESC)
  WHERE left_at IS NULL AND hidden_at IS NULL;

-- Security-definer helper for fast, recursion-safe RLS membership checks
CREATE OR REPLACE FUNCTION public.is_conversation_member(p_conv_id UUID, p_user_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.conversation_members cm
    WHERE cm.conversation_id = p_conv_id
      AND cm.user_id = p_user_id
      AND cm.left_at IS NULL
  );
$$;

-- -----------------------------------------------------------------------------
-- 6. messages (Single canonical timeline for Cloud, Offline, P2P & Mesh)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.messages (
  id                UUID PRIMARY KEY,
  client_msg_id     UUID NOT NULL,
  conversation_id   UUID NOT NULL REFERENCES public.conversations(id) ON DELETE CASCADE,
  sender_id         UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sender_device_id  UUID REFERENCES public.devices(id) ON DELETE SET NULL,
  message_type      TEXT NOT NULL DEFAULT 'text',
  body              TEXT,
  ciphertext        BYTEA,
  encryption_header JSONB,
  is_encrypted      BOOLEAN NOT NULL DEFAULT false,
  origin_transport  TEXT NOT NULL DEFAULT 'cloud',
  reply_to_id       UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  forwarded_from_id UUID REFERENCES public.messages(id) ON DELETE SET NULL,
  is_pinned         BOOLEAN NOT NULL DEFAULT false,
  edited_at         TIMESTAMPTZ,
  deleted_for_all_at TIMESTAMPTZ,
  deleted_for_users UUID[] NOT NULL DEFAULT '{}',
  search_vector     TSVECTOR GENERATED ALWAYS AS (
    CASE
      WHEN is_encrypted = false AND deleted_for_all_at IS NULL
        THEN to_tsvector('english', COALESCE(body, ''))
      ELSE ''::tsvector
    END
  ) STORED,
  client_created_at TIMESTAMPTZ NOT NULL,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT messages_type_chk CHECK (
    message_type IN ('text', 'image', 'video', 'audio', 'voice', 'file', 'system', 'event_card', 'task_card')
  ),
  CONSTRAINT messages_transport_chk CHECK (
    origin_transport IN ('cloud', 'webrtc_p2p', 'nearby_native', 'mesh_relay')
  ),
  CONSTRAINT messages_body_len_chk CHECK (body IS NULL OR char_length(body) <= 4000),
  CONSTRAINT messages_idempotency_uniq UNIQUE (conversation_id, sender_id, client_msg_id)
);

CREATE INDEX IF NOT EXISTS idx_messages_cursor
  ON public.messages (conversation_id, client_created_at DESC, id DESC);
CREATE INDEX IF NOT EXISTS idx_messages_pinned
  ON public.messages (conversation_id, created_at DESC)
  WHERE is_pinned = true AND deleted_for_all_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_messages_search_gin
  ON public.messages USING GIN (search_vector)
  WHERE is_encrypted = false AND deleted_for_all_at IS NULL;

-- -----------------------------------------------------------------------------
-- 7. message_edits
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.message_edits (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  message_id          UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  previous_body       TEXT,
  previous_ciphertext BYTEA,
  edited_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_message_edits_msg
  ON public.message_edits (message_id, edited_at DESC);

-- -----------------------------------------------------------------------------
-- 8. message_receipts
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.message_receipts (
  message_id         UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  device_id          UUID REFERENCES public.devices(id) ON DELETE SET NULL,
  state              TEXT NOT NULL,
  transport          TEXT NOT NULL DEFAULT 'cloud',
  verified_signature BYTEA,
  recorded_at        TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (message_id, user_id, state),
  CONSTRAINT receipts_state_chk CHECK (state IN ('relay_accepted', 'server_stored', 'delivered', 'read')),
  CONSTRAINT receipts_transport_chk CHECK (
    transport IN ('cloud', 'webrtc_p2p', 'nearby_native', 'mesh_relay')
  )
);

CREATE INDEX IF NOT EXISTS idx_message_receipts_user
  ON public.message_receipts (user_id, recorded_at DESC);

-- -----------------------------------------------------------------------------
-- 9. message_reactions
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.message_reactions (
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  emoji      TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  PRIMARY KEY (message_id, user_id, emoji),
  CONSTRAINT reactions_emoji_len_chk CHECK (char_length(emoji) BETWEEN 1 AND 16)
);

CREATE INDEX IF NOT EXISTS idx_message_reactions_msg
  ON public.message_reactions (message_id);

-- -----------------------------------------------------------------------------
-- 10. message_bookmarks
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.message_bookmarks (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  message_id UUID NOT NULL REFERENCES public.messages(id) ON DELETE CASCADE,
  note       TEXT,
  tags       TEXT[] NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),

  CONSTRAINT message_bookmarks_user_msg_uniq UNIQUE (user_id, message_id),
  CONSTRAINT message_bookmarks_note_len_chk CHECK (note IS NULL OR char_length(note) <= 280)
);

CREATE INDEX IF NOT EXISTS idx_message_bookmarks_user_time
  ON public.message_bookmarks (user_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 11. notifications
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.notifications (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  type          TEXT NOT NULL,
  title         TEXT NOT NULL,
  body          TEXT NOT NULL DEFAULT '',
  actor_id      UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  resource_type TEXT,
  resource_id   UUID,
  is_read       BOOLEAN NOT NULL DEFAULT false,
  read_at       TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON public.notifications (user_id, is_read, created_at DESC);

-- -----------------------------------------------------------------------------
-- Row Level Security (RLS) Policies
-- -----------------------------------------------------------------------------
ALTER TABLE public.contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_blocks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.user_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.conversation_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.messages ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_edits ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_reactions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.message_bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.notifications ENABLE ROW LEVEL SECURITY;

-- contacts
DROP POLICY IF EXISTS contacts_select_own ON public.contacts;
CREATE POLICY contacts_select_own ON public.contacts FOR SELECT
  USING (auth.uid() = owner_id OR auth.uid() = contact_id);
DROP POLICY IF EXISTS contacts_insert_own ON public.contacts;
CREATE POLICY contacts_insert_own ON public.contacts FOR INSERT
  WITH CHECK (auth.uid() = requested_by AND (auth.uid() = owner_id OR auth.uid() = contact_id));
DROP POLICY IF EXISTS contacts_update_own ON public.contacts;
CREATE POLICY contacts_update_own ON public.contacts FOR UPDATE
  USING (auth.uid() = owner_id OR auth.uid() = contact_id);
DROP POLICY IF EXISTS contacts_delete_own ON public.contacts;
CREATE POLICY contacts_delete_own ON public.contacts FOR DELETE
  USING (auth.uid() = owner_id OR auth.uid() = contact_id);

-- user_blocks
DROP POLICY IF EXISTS user_blocks_select_own ON public.user_blocks;
CREATE POLICY user_blocks_select_own ON public.user_blocks FOR SELECT
  USING (auth.uid() = blocker_id);
DROP POLICY IF EXISTS user_blocks_insert_own ON public.user_blocks;
CREATE POLICY user_blocks_insert_own ON public.user_blocks FOR INSERT
  WITH CHECK (auth.uid() = blocker_id);
DROP POLICY IF EXISTS user_blocks_delete_own ON public.user_blocks;
CREATE POLICY user_blocks_delete_own ON public.user_blocks FOR DELETE
  USING (auth.uid() = blocker_id);

-- user_reports
DROP POLICY IF EXISTS user_reports_insert_own ON public.user_reports;
CREATE POLICY user_reports_insert_own ON public.user_reports FOR INSERT
  WITH CHECK (auth.uid() = reporter_id);
DROP POLICY IF EXISTS user_reports_select_own ON public.user_reports;
CREATE POLICY user_reports_select_own ON public.user_reports FOR SELECT
  USING (auth.uid() = reporter_id);

-- conversations
DROP POLICY IF EXISTS conversations_select_member ON public.conversations;
CREATE POLICY conversations_select_member ON public.conversations FOR SELECT
  USING (public.is_conversation_member(id, auth.uid()));

-- conversation_members
DROP POLICY IF EXISTS conv_members_select_member ON public.conversation_members;
CREATE POLICY conv_members_select_member ON public.conversation_members FOR SELECT
  USING (public.is_conversation_member(conversation_id, auth.uid()));
DROP POLICY IF EXISTS conv_members_update_own ON public.conversation_members;
CREATE POLICY conv_members_update_own ON public.conversation_members FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- messages
DROP POLICY IF EXISTS messages_select_member ON public.messages;
CREATE POLICY messages_select_member ON public.messages FOR SELECT
  USING (
    public.is_conversation_member(conversation_id, auth.uid())
    AND NOT (auth.uid() = ANY (deleted_for_users))
  );
DROP POLICY IF EXISTS messages_insert_sender ON public.messages;
CREATE POLICY messages_insert_sender ON public.messages FOR INSERT
  WITH CHECK (
    auth.uid() = sender_id
    AND public.is_conversation_member(conversation_id, auth.uid())
  );
DROP POLICY IF EXISTS messages_update_sender ON public.messages;
CREATE POLICY messages_update_sender ON public.messages FOR UPDATE
  USING (auth.uid() = sender_id)
  WITH CHECK (auth.uid() = sender_id);

-- message_edits
DROP POLICY IF EXISTS message_edits_select_member ON public.message_edits;
CREATE POLICY message_edits_select_member ON public.message_edits FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_id
        AND public.is_conversation_member(m.conversation_id, auth.uid())
    )
  );

-- message_receipts
DROP POLICY IF EXISTS receipts_select_member ON public.message_receipts;
CREATE POLICY receipts_select_member ON public.message_receipts FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_id
        AND public.is_conversation_member(m.conversation_id, auth.uid())
    )
  );
DROP POLICY IF EXISTS receipts_insert_own ON public.message_receipts;
CREATE POLICY receipts_insert_own ON public.message_receipts FOR INSERT
  WITH CHECK (auth.uid() = user_id);

-- message_reactions
DROP POLICY IF EXISTS reactions_select_member ON public.message_reactions;
CREATE POLICY reactions_select_member ON public.message_reactions FOR SELECT
  USING (
    EXISTS (
      SELECT 1 FROM public.messages m
      WHERE m.id = message_id
        AND public.is_conversation_member(m.conversation_id, auth.uid())
    )
  );
DROP POLICY IF EXISTS reactions_manage_own ON public.message_reactions;
CREATE POLICY reactions_manage_own ON public.message_reactions FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- message_bookmarks
DROP POLICY IF EXISTS bookmarks_manage_own ON public.message_bookmarks;
CREATE POLICY bookmarks_manage_own ON public.message_bookmarks FOR ALL
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);

-- notifications
DROP POLICY IF EXISTS notifications_select_own ON public.notifications;
CREATE POLICY notifications_select_own ON public.notifications FOR SELECT
  USING (auth.uid() = user_id);
DROP POLICY IF EXISTS notifications_update_own ON public.notifications;
CREATE POLICY notifications_update_own ON public.notifications FOR UPDATE
  USING (auth.uid() = user_id)
  WITH CHECK (auth.uid() = user_id);
