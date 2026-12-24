-- =============================================================================
-- Nodus — Migration 0003: Phase 3 Offline Sync Revisions & Ordering Sequence
-- Compatible with PostgreSQL 16+ and Supabase PostgreSQL
--
-- Changes:
--   - Adds server_seq (BIGSERIAL) for authoritative delta sync checkpoints
--   - Adds updated_at (TIMESTAMPTZ) + rev (INT) for edit/delete/pin sync deltas
--   - Adds trigger incrementing rev and touching updated_at on every mutation
--   - Adds indexes supporting fast incremental delta pull queries
-- =============================================================================

ALTER TABLE public.messages
  ADD COLUMN IF NOT EXISTS server_seq BIGSERIAL NOT NULL,
  ADD COLUMN IF NOT EXISTS rev INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT now();

CREATE INDEX IF NOT EXISTS idx_messages_server_seq
  ON public.messages (server_seq ASC);

CREATE INDEX IF NOT EXISTS idx_messages_sync_delta
  ON public.messages (conversation_id, updated_at ASC, server_seq ASC);

CREATE OR REPLACE FUNCTION public.bump_message_revision()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.rev = COALESCE(OLD.rev, 1) + 1;
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_messages_bump_rev ON public.messages;
CREATE TRIGGER trg_messages_bump_rev
  BEFORE UPDATE ON public.messages
  FOR EACH ROW EXECUTE FUNCTION public.bump_message_revision();
