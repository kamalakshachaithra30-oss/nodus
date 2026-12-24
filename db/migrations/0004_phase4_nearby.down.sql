-- Rollback for 0004_phase4_nearby.sql
DROP TABLE IF EXISTS public.direct_delivery_receipts;
DROP TABLE IF EXISTS public.peer_connection_sessions;
DROP TABLE IF EXISTS public.peer_pairing_requests;
DROP TABLE IF EXISTS public.paired_devices;
