-- Rollback of 20261212120000 (AI listing imports). Removes ONLY the objects that migration
-- created; existing tables (properties, listing_submissions, customer_accounts...) are untouched.
-- WARNING: drops the import queue data (jobs, drafts, media references, logs, bot sessions).
-- Properties already created from drafts stay (they are ordinary draft/published properties).
-- The private bucket 'listing-imports' is not dropped here: empty and delete it from the
-- Supabase dashboard (Storage) if it is no longer needed.
DROP FUNCTION IF EXISTS public.listing_intake_append_media(bigint, jsonb, integer);
DROP FUNCTION IF EXISTS public.listing_import_requeue(uuid, text);
DROP FUNCTION IF EXISTS public.listing_import_fail_job(uuid, text, text, boolean);
DROP FUNCTION IF EXISTS public.listing_import_complete_job(uuid, text, jsonb);
DROP FUNCTION IF EXISTS public.listing_import_claim_job(text, integer);
DROP TABLE IF EXISTS public.telegram_bot_sessions;
DROP TABLE IF EXISTS public.listing_import_logs;
DROP TABLE IF EXISTS public.listing_import_drafts;
DROP TABLE IF EXISTS public.listing_import_media;
DROP TABLE IF EXISTS public.listing_import_jobs;
DROP FUNCTION IF EXISTS public.listing_import_touch();
