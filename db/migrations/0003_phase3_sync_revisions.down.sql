-- Rollback for 0003_phase3_sync_revisions.sql
DROP TRIGGER IF EXISTS trg_messages_bump_rev ON public.messages;
DROP FUNCTION IF EXISTS public.bump_message_revision();
DROP INDEX IF EXISTS public.idx_messages_sync_delta;
DROP INDEX IF EXISTS public.idx_messages_server_seq;
ALTER TABLE public.messages
  DROP COLUMN IF EXISTS updated_at,
  DROP COLUMN IF EXISTS rev,
  DROP COLUMN IF EXISTS server_seq;
