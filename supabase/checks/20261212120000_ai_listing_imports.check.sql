-- Scenario check for 20261212120000 (run on Test; everything is rolled back by the final RAISE).
-- Test DB result 2026-12-12: dup_url unique_violation; ig_without_url check_violation; dup_media
-- unique_violation; claim_empty 0; requeue_no_video LIM:no_video; requeue queued; claimed by qa-w1
-- (processing, attempt 1); second_claim 0; complete_wrong_worker LIM:not_locked_by_worker;
-- after_complete draft_ready (rooms 3, unknown [price, area_sqm], fingerprint fp-qa); fail_retryable
-- queued; fail_final failed; stale lock reclaimed by qa-w3 (1 lock_expired log); requeue_converted
-- LIM:invalid_state; anon/authenticated: no table or function access; RLS on all 5 tables; bucket
-- private; one bot session per user. All PASS.
DO $$
DECLARE r jsonb := '{}'; j1 uuid; j2 uuid; e text; v text; n int; rec record;
BEGIN
  -- Duplicate Instagram link is refused by the unique index.
  INSERT INTO public.listing_import_jobs (source, status, source_url, source_shortcode, telegram_user_id, telegram_chat_id, property_type, deal_type)
  VALUES ('instagram', 'new', 'https://www.instagram.com/reel/QAshort01/', 'QAshort01', 900000001, 900000001, 'apartment', 'sale') RETURNING id INTO j1;
  BEGIN
    INSERT INTO public.listing_import_jobs (source, source_url, source_shortcode, telegram_user_id, telegram_chat_id)
    VALUES ('instagram', 'https://instagram.com/p/QAshort01', 'QAshort01', 900000002, 900000002);
    e := 'no error';
  EXCEPTION WHEN unique_violation THEN e := 'unique_violation'; END;
  r := r || jsonb_build_object('dup_url', e);

  -- Instagram job without a link is refused.
  BEGIN
    INSERT INTO public.listing_import_jobs (source, telegram_user_id, telegram_chat_id) VALUES ('instagram', 1, 1);
    e := 'no error';
  EXCEPTION WHEN check_violation THEN e := 'check_violation'; END;
  r := r || jsonb_build_object('ig_without_url', e);

  -- The same Telegram file is stored once per job.
  INSERT INTO public.listing_import_media (job_id, kind, origin, telegram_file_id, telegram_file_unique_id)
  VALUES (j1, 'photo', 'telegram', 'F1', 'U1');
  BEGIN
    INSERT INTO public.listing_import_media (job_id, kind, origin, telegram_file_id, telegram_file_unique_id)
    VALUES (j1, 'photo', 'telegram', 'F1b', 'U1');
    e := 'no error';
  EXCEPTION WHEN unique_violation THEN e := 'unique_violation'; END;
  r := r || jsonb_build_object('dup_media', e);

  -- Nothing queued: claim returns nothing (other queued rows on Test would break this check).
  SELECT count(*) INTO n FROM public.listing_import_claim_job('qa-w1');
  r := r || jsonb_build_object('claim_empty', n);

  -- Re-analyse without a video is refused; with a video it queues.
  BEGIN PERFORM public.listing_import_requeue(j1, 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('requeue_no_video', e);
  INSERT INTO public.listing_import_media (job_id, kind, origin, telegram_file_id, telegram_file_unique_id, size_bytes, mime)
  VALUES (j1, 'video', 'telegram', 'V1', 'UV1', 1000, 'video/mp4');
  v := public.listing_import_requeue(j1, 'qa-admin');
  r := r || jsonb_build_object('requeue', v);

  -- Claim: one worker gets it, a second claim gets nothing.
  SELECT * INTO rec FROM public.listing_import_claim_job('qa-w1');
  r := r || jsonb_build_object('claimed_status', rec.status, 'claimed_attempts', rec.attempts, 'claimed_by', rec.locked_by);
  SELECT count(*) INTO n FROM public.listing_import_claim_job('qa-w2');
  r := r || jsonb_build_object('second_claim', n);

  -- Only the lock holder may complete.
  BEGIN PERFORM public.listing_import_complete_job(j1, 'qa-w2', '{"fields":{}}'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('complete_wrong_worker', e);
  PERFORM public.listing_import_complete_job(j1, 'qa-w1',
    '{"fields":{"rooms":3},"confidence":{"rooms":0.8},"unknown_fields":["price","area_sqm"],"conflicts":[{"field":"price","values":[50000,55000]}],"extractor":"rules","fingerprint":"fp-qa"}');
  SELECT status INTO v FROM public.listing_import_jobs WHERE id = j1;
  r := r || jsonb_build_object('after_complete', v,
    'draft_unknown', (SELECT unknown_fields FROM public.listing_import_drafts WHERE job_id = j1),
    'draft_rooms', (SELECT fields->>'rooms' FROM public.listing_import_drafts WHERE job_id = j1),
    'fingerprint', (SELECT fingerprint FROM public.listing_import_jobs WHERE id = j1));

  -- Failure: retryable goes back to the queue, non-retryable fails.
  PERFORM public.listing_import_requeue(j1, 'qa-admin');
  PERFORM 1 FROM public.listing_import_claim_job('qa-w1');
  v := public.listing_import_fail_job(j1, 'qa-w1', 'ffmpeg error', true);
  r := r || jsonb_build_object('fail_retryable', v);
  PERFORM 1 FROM public.listing_import_claim_job('qa-w1');
  v := public.listing_import_fail_job(j1, 'qa-w1', 'bad video', false);
  r := r || jsonb_build_object('fail_final', v);

  -- A crashed worker's lock expires and the job is claimable again.
  PERFORM public.listing_import_requeue(j1, 'qa-admin');
  PERFORM 1 FROM public.listing_import_claim_job('qa-dead');
  UPDATE public.listing_import_jobs SET locked_at = now() - interval '1 hour' WHERE id = j1;
  SELECT * INTO rec FROM public.listing_import_claim_job('qa-w3');
  r := r || jsonb_build_object('stale_reclaimed_by', rec.locked_by,
    'lock_expired_logged', (SELECT count(*) FROM public.listing_import_logs WHERE job_id = j1 AND event = 'lock_expired'));

  -- A converted job cannot be re-queued.
  UPDATE public.listing_import_jobs SET status = 'converted', locked_by = NULL, locked_at = NULL WHERE id = j1;
  BEGIN PERFORM public.listing_import_requeue(j1, 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('requeue_converted', e);

  -- Browser roles have no access at all; the bucket is private.
  r := r || jsonb_build_object(
    'anon_select_jobs', has_table_privilege('anon', 'public.listing_import_jobs', 'SELECT'),
    'auth_select_drafts', has_table_privilege('authenticated', 'public.listing_import_drafts', 'SELECT'),
    'auth_select_sessions', has_table_privilege('authenticated', 'public.telegram_bot_sessions', 'SELECT'),
    'anon_exec_claim', has_function_privilege('anon', 'public.listing_import_claim_job(text, integer)', 'EXECUTE'),
    'auth_exec_requeue', has_function_privilege('authenticated', 'public.listing_import_requeue(uuid, text)', 'EXECUTE'),
    'rls_all', (SELECT bool_and(relrowsecurity) FROM pg_class WHERE oid IN (
      'public.listing_import_jobs'::regclass, 'public.listing_import_media'::regclass, 'public.listing_import_drafts'::regclass,
      'public.listing_import_logs'::regclass, 'public.telegram_bot_sessions'::regclass)),
    'bucket_public', (SELECT public FROM storage.buckets WHERE id = 'listing-imports'));

  -- Bot session row (one per Telegram user).
  INSERT INTO public.telegram_bot_sessions (telegram_user_id, flow, step, data) VALUES (900000001, 'listing_intake', 'type', '{}');
  BEGIN
    INSERT INTO public.telegram_bot_sessions (telegram_user_id, flow, step) VALUES (900000001, 'listing_intake', 'deal');
    e := 'no error';
  EXCEPTION WHEN unique_violation THEN e := 'unique_violation'; END;
  r := r || jsonb_build_object('one_session_per_user', e);

  RAISE EXCEPTION 'QA_RESULT %', r::text;
END $$;

-- listing_intake_append_media (album photos arrive concurrently).
-- Test DB result 2026-12-12: no_session -1; first 1; same file again 1 (not duplicated); second 2;
-- over limit -2; expired session -1; anon cannot execute. All PASS.
DO $$
DECLARE r jsonb := '{}'; n int;
BEGIN
  n := public.listing_intake_append_media(900000009, '{"file_unique_id":"A","kind":"photo"}');
  r := r || jsonb_build_object('no_session', n);
  INSERT INTO public.telegram_bot_sessions (telegram_user_id, flow, step) VALUES (900000009, 'listing_intake', 'media');
  n := public.listing_intake_append_media(900000009, '{"file_unique_id":"A","kind":"photo"}', 2);
  r := r || jsonb_build_object('first', n);
  n := public.listing_intake_append_media(900000009, '{"file_unique_id":"A","kind":"photo"}', 2);
  r := r || jsonb_build_object('same_again', n);
  n := public.listing_intake_append_media(900000009, '{"file_unique_id":"B","kind":"photo"}', 2);
  r := r || jsonb_build_object('second', n);
  n := public.listing_intake_append_media(900000009, '{"file_unique_id":"C","kind":"photo"}', 2);
  r := r || jsonb_build_object('over_limit', n);
  UPDATE public.telegram_bot_sessions SET expires_at = now() - interval '1 minute' WHERE telegram_user_id = 900000009;
  n := public.listing_intake_append_media(900000009, '{"file_unique_id":"D","kind":"photo"}', 5);
  r := r || jsonb_build_object('expired', n,
    'anon_exec', has_function_privilege('anon', 'public.listing_intake_append_media(bigint, jsonb, integer)', 'EXECUTE'));
  RAISE EXCEPTION 'QA_RESULT %', r::text;
END $$;

-- Upsert targets used by the app (PostgREST onConflict needs plain, non-partial unique indexes).
-- Test DB result 2026-12-12 (after the switch to plain unique indexes; blocks 1 and 2 re-run, same
-- results): two_forms_ok true; media_upsert ok, media_rows 2; frame_upsert ok, f1 score 0.9, frames 2;
-- draft_upsert_rooms 3; session_upsert type:0; lock_first 1, lock_second 0; property FK ON DELETE SET NULL
-- ('n'). All PASS.
DO $$
DECLARE r jsonb := '{}'; j1 uuid; j2 uuid; j3 uuid; e text; n int;
BEGIN
  -- Two questionnaire jobs (no Instagram link): NULL shortcodes do not collide.
  INSERT INTO public.listing_import_jobs (source, status, telegram_user_id, telegram_chat_id) VALUES ('telegram_form', 'draft_ready', 900000011, 900000011) RETURNING id INTO j1;
  INSERT INTO public.listing_import_jobs (source, status, telegram_user_id, telegram_chat_id) VALUES ('telegram_form', 'draft_ready', 900000011, 900000011) RETURNING id INTO j2;
  r := r || jsonb_build_object('two_forms_ok', j1 IS NOT NULL AND j2 IS NOT NULL);

  -- Telegram media: ON CONFLICT (job_id, telegram_file_unique_id) DO NOTHING (store.addJobMedia).
  INSERT INTO public.listing_import_media (job_id, kind, origin, telegram_file_id, telegram_file_unique_id)
  VALUES (j1, 'photo', 'telegram', 'F1', 'U1'), (j1, 'photo', 'telegram', 'F2', 'U2')
  ON CONFLICT (job_id, telegram_file_unique_id) DO NOTHING;
  BEGIN
    INSERT INTO public.listing_import_media (job_id, kind, origin, telegram_file_id, telegram_file_unique_id)
    VALUES (j1, 'photo', 'telegram', 'F1again', 'U1')
    ON CONFLICT (job_id, telegram_file_unique_id) DO NOTHING;
    e := 'ok';
  EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  SELECT count(*) INTO n FROM public.listing_import_media WHERE job_id = j1;
  r := r || jsonb_build_object('media_upsert', e, 'media_rows', n);
  -- The same Telegram file in another job is allowed (it is reported as a duplicate video instead).
  INSERT INTO public.listing_import_media (job_id, kind, origin, telegram_file_id, telegram_file_unique_id) VALUES (j2, 'video', 'telegram', 'V', 'U1');

  -- Worker frames: ON CONFLICT (storage_path) DO UPDATE (re-analysis overwrites f1..f3); NULL file ids do not collide.
  INSERT INTO public.listing_import_media (job_id, kind, origin, storage_path, quality_score) VALUES (j2, 'frame', 'worker', 'qa/frames/f1.jpg', 0.5);
  INSERT INTO public.listing_import_media (job_id, kind, origin, storage_path, quality_score) VALUES (j2, 'frame', 'worker', 'qa/frames/f2.jpg', 0.6);
  BEGIN
    INSERT INTO public.listing_import_media (job_id, kind, origin, storage_path, quality_score) VALUES (j2, 'frame', 'worker', 'qa/frames/f1.jpg', 0.9)
    ON CONFLICT (storage_path) DO UPDATE SET quality_score = EXCLUDED.quality_score;
    e := 'ok';
  EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('frame_upsert', e,
    'frame_f1_score', (SELECT quality_score FROM public.listing_import_media WHERE storage_path = 'qa/frames/f1.jpg'),
    'frames', (SELECT count(*) FROM public.listing_import_media WHERE job_id = j2 AND kind = 'frame'));

  -- Drafts: ON CONFLICT (job_id) (store.saveDraft, admin save).
  INSERT INTO public.listing_import_drafts (job_id, fields) VALUES (j1, '{"rooms":2}') ON CONFLICT (job_id) DO UPDATE SET fields = EXCLUDED.fields;
  INSERT INTO public.listing_import_drafts (job_id, fields) VALUES (j1, '{"rooms":3}') ON CONFLICT (job_id) DO UPDATE SET fields = EXCLUDED.fields;
  r := r || jsonb_build_object('draft_upsert_rooms', (SELECT fields->>'rooms' FROM public.listing_import_drafts WHERE job_id = j1));

  -- Bot session: ON CONFLICT (telegram_user_id) (store.startSession) resets media.
  INSERT INTO public.telegram_bot_sessions (telegram_user_id, flow, step, data, media) VALUES (900000011, 'listing_intake', 'media', '{}', '[{"file_unique_id":"X"}]');
  INSERT INTO public.telegram_bot_sessions (telegram_user_id, flow, step, data, media) VALUES (900000011, 'listing_intake', 'type', '{}', '[]')
  ON CONFLICT (telegram_user_id) DO UPDATE SET step = EXCLUDED.step, data = EXCLUDED.data, media = EXCLUDED.media;
  r := r || jsonb_build_object('session_upsert', (SELECT step || ':' || jsonb_array_length(media) FROM public.telegram_bot_sessions WHERE telegram_user_id = 900000011));

  -- Conversion lock (admin.convertImport): only one admin gets it.
  UPDATE public.listing_import_jobs SET locked_by = 'convert:admin:a', locked_at = now() WHERE id = j1 AND status IN ('new','draft_ready','failed') AND locked_by IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  r := r || jsonb_build_object('lock_first', n);
  UPDATE public.listing_import_jobs SET locked_by = 'convert:admin:b', locked_at = now() WHERE id = j1 AND status IN ('new','draft_ready','failed') AND locked_by IS NULL;
  GET DIAGNOSTICS n = ROW_COUNT;
  r := r || jsonb_build_object('lock_second', n);
  -- A converted job pointing at a property that is later deleted keeps the job (property_id SET NULL).
  r := r || jsonb_build_object('property_fk_on_delete',
    (SELECT confdeltype FROM pg_constraint WHERE conrelid = 'public.listing_import_jobs'::regclass AND contype = 'f' AND confrelid = 'public.properties'::regclass));
  RAISE EXCEPTION 'QA_RESULT %', r::text;
END $$;
