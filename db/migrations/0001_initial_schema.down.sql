-- Rollback for 0001_initial_schema.sql (use ONLY in non-production resets)
DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
DROP FUNCTION IF EXISTS public.handle_new_auth_user();
DROP TABLE IF EXISTS public.audit_logs;
DROP TABLE IF EXISTS public.device_sessions;
DROP TABLE IF EXISTS public.devices;
DROP TABLE IF EXISTS public.user_settings;
DROP TABLE IF EXISTS public.profiles;
DROP FUNCTION IF EXISTS public.prevent_profile_privilege_escalation();
DROP FUNCTION IF EXISTS public.set_updated_at();
