-- Rollback for 0002_phase2_messaging.sql (non-production resets only)
DROP TABLE IF EXISTS public.notifications;
DROP TABLE IF EXISTS public.message_bookmarks;
DROP TABLE IF EXISTS public.message_reactions;
DROP TABLE IF EXISTS public.message_receipts;
DROP TABLE IF EXISTS public.message_edits;
DROP TABLE IF EXISTS public.messages;
DROP FUNCTION IF EXISTS public.is_conversation_member(UUID, UUID);
DROP TABLE IF EXISTS public.conversation_members;
DROP TABLE IF EXISTS public.conversations;
DROP TABLE IF EXISTS public.user_reports;
DROP TABLE IF EXISTS public.user_blocks;
DROP TABLE IF EXISTS public.contacts;
