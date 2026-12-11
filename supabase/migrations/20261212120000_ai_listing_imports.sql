-- =============================================================================
-- 20261212120000 — Telegram listing intake + Instagram Reels AI import
-- =============================================================================
-- New, self-contained tables (nothing existing is altered):
--   listing_import_jobs    one application from the bot (questionnaire or Instagram link)
--   listing_import_media   Telegram photos / videos (file_id only) and frames cut by the worker
--   listing_import_drafts  the AI-filled property draft: fields, confidence, unknown, conflicts
--   listing_import_logs    every state change and error
--   telegram_bot_sessions  the bot's step-by-step questionnaire state (serverless = stateless)
-- Only the server (service role) can touch them: RLS on, no policies, grants revoked from
-- anon/authenticated. The AI never publishes: converting a draft creates a property with
-- status 'draft' in the application code; publishing stays a manual admin action.
-- Rollback: supabase/rollback/20261212120000_ai_listing_imports.down.sql

CREATE TABLE IF NOT EXISTS public.listing_import_jobs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source            text NOT NULL CHECK (source IN ('telegram_form', 'instagram')),
  status            text NOT NULL DEFAULT 'new'
                    CHECK (status IN ('new', 'queued', 'processing', 'draft_ready', 'failed', 'rejected', 'converted')),
  source_url        text CHECK (source_url IS NULL OR length(source_url) <= 500),
  source_shortcode  text CHECK (source_shortcode IS NULL OR source_shortcode ~ '^[A-Za-z0-9_-]{5,64}$'),
  telegram_user_id  bigint NOT NULL,
  telegram_chat_id  bigint NOT NULL,
  telegram_username text,
  telegram_name     text,
  account_id        uuid REFERENCES public.customer_accounts(id) ON DELETE SET NULL,
  contact_phone     text,
  phone_verified    boolean NOT NULL DEFAULT false,
  language          text NOT NULL DEFAULT 'uz' CHECK (language IN ('uz', 'ru')),
  deal_type         text CHECK (deal_type IN ('sale', 'rent')),
  property_type     text CHECK (property_type IN ('apartment', 'house_yard', 'land', 'commercial', 'new_build', 'other')),
  user_data         jsonb NOT NULL DEFAULT '{}'::jsonb,
  user_location     jsonb,
  attempts          integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts      integer NOT NULL DEFAULT 3 CHECK (max_attempts BETWEEN 1 AND 10),
  last_error        text,
  locked_by         text,
  locked_at         timestamptz,
  fingerprint       text,
  duplicate_of      uuid REFERENCES public.listing_import_jobs(id) ON DELETE SET NULL,
  property_id       varchar REFERENCES public.properties(id) ON DELETE SET NULL,
  admin_note        text,
  reviewed_by       text,
  reviewed_at       timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT listing_import_jobs_instagram_url CHECK (source <> 'instagram' OR (source_url IS NOT NULL AND source_shortcode IS NOT NULL))
);

-- One job per Instagram post/reel, whoever sends it: a repeated link is never processed twice.
-- (Plain unique indexes: NULLs stay distinct, and PostgREST upserts can target them.)
CREATE UNIQUE INDEX IF NOT EXISTS listing_import_jobs_shortcode_uq
  ON public.listing_import_jobs (source_shortcode);
CREATE INDEX IF NOT EXISTS listing_import_jobs_status_idx ON public.listing_import_jobs (status, created_at DESC);
CREATE INDEX IF NOT EXISTS listing_import_jobs_user_idx ON public.listing_import_jobs (telegram_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS listing_import_jobs_fingerprint_idx ON public.listing_import_jobs (fingerprint) WHERE fingerprint IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.listing_import_media (
  id                      uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  job_id                  uuid NOT NULL REFERENCES public.listing_import_jobs(id) ON DELETE CASCADE,
  kind                    text NOT NULL CHECK (kind IN ('video', 'photo', 'frame')),
  origin                  text NOT NULL CHECK (origin IN ('telegram', 'worker')),
  telegram_file_id        text,
  telegram_file_unique_id text,
  thumb_file_id           text,
  storage_path            text,
  mime                    text,
  size_bytes              bigint CHECK (size_bytes IS NULL OR size_bytes >= 0),
  duration_sec            numeric CHECK (duration_sec IS NULL OR duration_sec >= 0),
  width                   integer,
  height                  integer,
  content_sha256          text CHECK (content_sha256 IS NULL OR content_sha256 ~ '^[0-9a-f]{64}$'),
  frame_time_sec          numeric,
  quality_score           numeric,
  selected                boolean NOT NULL DEFAULT false,
  removed                 boolean NOT NULL DEFAULT false,
  sort_order              integer NOT NULL DEFAULT 0,
  created_at              timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT listing_import_media_has_source CHECK (telegram_file_id IS NOT NULL OR storage_path IS NOT NULL)
);

-- Telegram re-delivers updates: the same file is stored once per job.
CREATE UNIQUE INDEX IF NOT EXISTS listing_import_media_job_file_uq
  ON public.listing_import_media (job_id, telegram_file_unique_id);
CREATE UNIQUE INDEX IF NOT EXISTS listing_import_media_storage_uq
  ON public.listing_import_media (storage_path);
CREATE INDEX IF NOT EXISTS listing_import_media_file_idx
  ON public.listing_import_media (telegram_file_unique_id) WHERE telegram_file_unique_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS listing_import_media_sha_idx
  ON public.listing_import_media (content_sha256) WHERE content_sha256 IS NOT NULL;
CREATE INDEX IF NOT EXISTS listing_import_media_job_idx ON public.listing_import_media (job_id, sort_order);

CREATE TABLE IF NOT EXISTS public.listing_import_drafts (
  job_id              uuid PRIMARY KEY REFERENCES public.listing_import_jobs(id) ON DELETE CASCADE,
  fields              jsonb NOT NULL DEFAULT '{}'::jsonb,
  confidence          jsonb NOT NULL DEFAULT '{}'::jsonb,
  field_sources       jsonb NOT NULL DEFAULT '{}'::jsonb,
  unknown_fields      text[] NOT NULL DEFAULT '{}',
  conflicts           jsonb NOT NULL DEFAULT '[]'::jsonb,
  transcript          text,
  source_text         text,
  extractor           text,
  transcriber         text,
  possible_duplicates jsonb NOT NULL DEFAULT '[]'::jsonb,
  admin_edited        boolean NOT NULL DEFAULT false,
  version             integer NOT NULL DEFAULT 1,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.listing_import_logs (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  job_id     uuid REFERENCES public.listing_import_jobs(id) ON DELETE CASCADE,
  level      text NOT NULL DEFAULT 'info' CHECK (level IN ('info', 'warn', 'error')),
  event      text NOT NULL,
  message    text,
  details    jsonb,
  actor      text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS listing_import_logs_job_idx ON public.listing_import_logs (job_id, created_at DESC);

CREATE TABLE IF NOT EXISTS public.telegram_bot_sessions (
  telegram_user_id bigint PRIMARY KEY,
  flow             text NOT NULL CHECK (flow IN ('listing_intake')),
  step             text NOT NULL,
  data             jsonb NOT NULL DEFAULT '{}'::jsonb,
  media            jsonb NOT NULL DEFAULT '[]'::jsonb,
  job_id           uuid REFERENCES public.listing_import_jobs(id) ON DELETE SET NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
);

-- ------------------------------------------------------------- triggers ---
CREATE OR REPLACE FUNCTION public.listing_import_touch()
RETURNS trigger LANGUAGE plpgsql SET search_path = public AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS listing_import_jobs_touch ON public.listing_import_jobs;
CREATE TRIGGER listing_import_jobs_touch BEFORE UPDATE ON public.listing_import_jobs
  FOR EACH ROW EXECUTE FUNCTION public.listing_import_touch();
DROP TRIGGER IF EXISTS listing_import_drafts_touch ON public.listing_import_drafts;
CREATE TRIGGER listing_import_drafts_touch BEFORE UPDATE ON public.listing_import_drafts
  FOR EACH ROW EXECUTE FUNCTION public.listing_import_touch();

-- ------------------------------------------------------- worker queue ---
-- Claim the oldest queued job (concurrent workers never get the same one). Jobs stuck in
-- 'processing' longer than p_stale_minutes (a crashed worker) go back to the queue first,
-- or to 'failed' when they have used all attempts.
CREATE OR REPLACE FUNCTION public.listing_import_claim_job(p_worker text, p_stale_minutes integer DEFAULT 20)
RETURNS SETOF public.listing_import_jobs
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_job public.listing_import_jobs;
BEGIN
  IF p_worker IS NULL OR length(trim(p_worker)) = 0 THEN
    RAISE EXCEPTION 'LIM:worker_required';
  END IF;

  WITH stale AS (
    UPDATE public.listing_import_jobs
       SET status = CASE WHEN attempts >= max_attempts THEN 'failed' ELSE 'queued' END,
           locked_by = NULL, locked_at = NULL,
           last_error = 'worker lock expired'
     WHERE status = 'processing'
       AND locked_at < now() - make_interval(mins => GREATEST(p_stale_minutes, 1))
    RETURNING id, status
  )
  INSERT INTO public.listing_import_logs (job_id, level, event, message, actor)
  SELECT id, 'warn', 'lock_expired', 'processing lock expired; job ' || status, 'system' FROM stale;

  SELECT * INTO v_job
    FROM public.listing_import_jobs
   WHERE status = 'queued' AND attempts < max_attempts
   ORDER BY created_at
   LIMIT 1
   FOR UPDATE SKIP LOCKED;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  UPDATE public.listing_import_jobs
     SET status = 'processing', locked_by = p_worker, locked_at = now(), attempts = attempts + 1
   WHERE id = v_job.id
  RETURNING * INTO v_job;

  INSERT INTO public.listing_import_logs (job_id, event, message, actor)
  VALUES (v_job.id, 'claimed', 'attempt ' || v_job.attempts, p_worker);
  RETURN NEXT v_job;
END;
$$;

-- Store the worker's draft. Only the worker holding the lock can complete the job.
CREATE OR REPLACE FUNCTION public.listing_import_complete_job(p_job_id uuid, p_worker text, p_draft jsonb)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_status text;
  v_locked_by text;
BEGIN
  SELECT status, locked_by INTO v_status, v_locked_by FROM public.listing_import_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LIM:not_found'; END IF;
  IF v_status <> 'processing' OR v_locked_by IS DISTINCT FROM p_worker THEN
    RAISE EXCEPTION 'LIM:not_locked_by_worker';
  END IF;
  IF p_draft IS NULL OR jsonb_typeof(p_draft) <> 'object' THEN RAISE EXCEPTION 'LIM:invalid_draft'; END IF;

  INSERT INTO public.listing_import_drafts AS d (
    job_id, fields, confidence, field_sources, unknown_fields, conflicts, transcript, source_text,
    extractor, transcriber, possible_duplicates
  ) VALUES (
    p_job_id,
    COALESCE(p_draft->'fields', '{}'::jsonb),
    COALESCE(p_draft->'confidence', '{}'::jsonb),
    COALESCE(p_draft->'field_sources', '{}'::jsonb),
    COALESCE(ARRAY(SELECT jsonb_array_elements_text(p_draft->'unknown_fields')), '{}'),
    COALESCE(p_draft->'conflicts', '[]'::jsonb),
    p_draft->>'transcript',
    p_draft->>'source_text',
    p_draft->>'extractor',
    p_draft->>'transcriber',
    COALESCE(p_draft->'possible_duplicates', '[]'::jsonb)
  )
  ON CONFLICT (job_id) DO UPDATE SET
    fields = EXCLUDED.fields, confidence = EXCLUDED.confidence, field_sources = EXCLUDED.field_sources,
    unknown_fields = EXCLUDED.unknown_fields, conflicts = EXCLUDED.conflicts, transcript = EXCLUDED.transcript,
    source_text = EXCLUDED.source_text, extractor = EXCLUDED.extractor, transcriber = EXCLUDED.transcriber,
    possible_duplicates = EXCLUDED.possible_duplicates, version = d.version + 1;

  UPDATE public.listing_import_jobs
     SET status = 'draft_ready', locked_by = NULL, locked_at = NULL, last_error = NULL,
         fingerprint = COALESCE(NULLIF(p_draft->>'fingerprint', ''), fingerprint),
         duplicate_of = COALESCE(NULLIF(p_draft->>'duplicate_of', '')::uuid, duplicate_of)
   WHERE id = p_job_id;

  INSERT INTO public.listing_import_logs (job_id, event, message, actor)
  VALUES (p_job_id, 'draft_ready', COALESCE(p_draft->>'extractor', 'worker'), p_worker);
END;
$$;

-- A failed attempt goes back to the queue while attempts remain, otherwise to 'failed'.
CREATE OR REPLACE FUNCTION public.listing_import_fail_job(p_job_id uuid, p_worker text, p_error text, p_retryable boolean DEFAULT true)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_job public.listing_import_jobs;
  v_next text;
BEGIN
  SELECT * INTO v_job FROM public.listing_import_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LIM:not_found'; END IF;
  IF v_job.status <> 'processing' OR v_job.locked_by IS DISTINCT FROM p_worker THEN
    RAISE EXCEPTION 'LIM:not_locked_by_worker';
  END IF;
  v_next := CASE WHEN p_retryable AND v_job.attempts < v_job.max_attempts THEN 'queued' ELSE 'failed' END;
  UPDATE public.listing_import_jobs
     SET status = v_next, locked_by = NULL, locked_at = NULL, last_error = left(COALESCE(p_error, 'unknown error'), 1000)
   WHERE id = p_job_id;
  INSERT INTO public.listing_import_logs (job_id, level, event, message, actor)
  VALUES (p_job_id, 'error', 'attempt_failed', left(COALESCE(p_error, 'unknown error'), 1000) || ' -> ' || v_next, p_worker);
  RETURN v_next;
END;
$$;

-- Admin «re-analyse»: back to the queue with a fresh attempt budget (only with a video to analyse).
CREATE OR REPLACE FUNCTION public.listing_import_requeue(p_job_id uuid, p_actor text)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_status text;
BEGIN
  SELECT status INTO v_status FROM public.listing_import_jobs WHERE id = p_job_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'LIM:not_found'; END IF;
  IF v_status NOT IN ('new', 'draft_ready', 'failed', 'queued') THEN RAISE EXCEPTION 'LIM:invalid_state'; END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.listing_import_media WHERE job_id = p_job_id AND kind = 'video' AND NOT removed
  ) THEN
    RAISE EXCEPTION 'LIM:no_video';
  END IF;
  UPDATE public.listing_import_jobs
     SET status = 'queued', attempts = 0, last_error = NULL, locked_by = NULL, locked_at = NULL
   WHERE id = p_job_id;
  INSERT INTO public.listing_import_logs (job_id, event, message, actor)
  VALUES (p_job_id, 'requeued', 'from ' || v_status, p_actor);
  RETURN 'queued';
END;
$$;

-- Photos / videos of the questionnaire arrive as separate, concurrent webhook calls (albums):
-- append them atomically to the session (no lost files, no duplicates, at most p_max).
-- Returns the new count, -1 when there is no active session, -2 when the limit is reached.
CREATE OR REPLACE FUNCTION public.listing_intake_append_media(p_user bigint, p_media jsonb, p_max integer DEFAULT 12)
RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE
  v_list jsonb;
BEGIN
  IF p_media IS NULL OR jsonb_typeof(p_media) <> 'object' OR COALESCE(p_media->>'file_unique_id', '') = '' THEN
    RAISE EXCEPTION 'LIM:invalid_media';
  END IF;
  SELECT media INTO v_list FROM public.telegram_bot_sessions
   WHERE telegram_user_id = p_user AND expires_at > now() FOR UPDATE;
  IF NOT FOUND THEN RETURN -1; END IF;
  v_list := COALESCE(v_list, '[]'::jsonb);
  IF EXISTS (SELECT 1 FROM jsonb_array_elements(v_list) m WHERE m->>'file_unique_id' = p_media->>'file_unique_id') THEN
    RETURN jsonb_array_length(v_list);
  END IF;
  IF jsonb_array_length(v_list) >= GREATEST(p_max, 1) THEN RETURN -2; END IF;
  v_list := v_list || jsonb_build_array(p_media);
  UPDATE public.telegram_bot_sessions
     SET media = v_list, updated_at = now(), expires_at = now() + interval '24 hours'
   WHERE telegram_user_id = p_user;
  RETURN jsonb_array_length(v_list);
END;
$$;

-- -------------------------------------------------------------- storage ---
-- Private bucket for frames cut from videos by the worker. Admins see them only through
-- short signed URLs; approved photos are copied to the public bucket on conversion.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('listing-imports', 'listing-imports', false, 5242880, ARRAY['image/jpeg', 'image/png', 'image/webp'])
ON CONFLICT (id) DO NOTHING;

-- ------------------------------------------------------------- security ---
ALTER TABLE public.listing_import_jobs   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.listing_import_media  ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.listing_import_drafts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.listing_import_logs   ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.telegram_bot_sessions ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.listing_import_jobs, public.listing_import_media, public.listing_import_drafts,
  public.listing_import_logs, public.telegram_bot_sessions
FROM PUBLIC, anon, authenticated;

GRANT SELECT, INSERT, UPDATE         ON TABLE public.listing_import_jobs   TO service_role;
GRANT SELECT, INSERT, UPDATE         ON TABLE public.listing_import_media  TO service_role;
GRANT SELECT, INSERT, UPDATE         ON TABLE public.listing_import_drafts TO service_role;
GRANT SELECT, INSERT                 ON TABLE public.listing_import_logs   TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.telegram_bot_sessions TO service_role;

REVOKE ALL ON FUNCTION public.listing_import_touch() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.listing_import_claim_job(text, integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.listing_import_complete_job(uuid, text, jsonb) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.listing_import_fail_job(uuid, text, text, boolean) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.listing_import_requeue(uuid, text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.listing_intake_append_media(bigint, jsonb, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.listing_import_claim_job(text, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.listing_import_complete_job(uuid, text, jsonb) TO service_role;
GRANT EXECUTE ON FUNCTION public.listing_import_fail_job(uuid, text, text, boolean) TO service_role;
GRANT EXECUTE ON FUNCTION public.listing_import_requeue(uuid, text) TO service_role;
GRANT EXECUTE ON FUNCTION public.listing_intake_append_media(bigint, jsonb, integer) TO service_role;
