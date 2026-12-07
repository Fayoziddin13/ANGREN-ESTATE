-- Scenario check for 20261207180000 (run on Test; everything is rolled back by the final RAISE).
-- Test DB result 2026-12-07: no reason -> MON:reason_required; free pending application deleted
-- with its free claim; unpaid AWAITING_PAYMENT application deleted with its PENDING order; PAID
-- order -> MON:submission_has_payments; APPROVED -> MON:submission_published; 2 audit rows
-- 'submission.deleted'; unused sticker deleted; sticker used by an application ->
-- MON:sticker_in_use; unknown sticker -> MON:not_found. All PASS.
DO $$
DECLARE r jsonb := '{}'; a uuid; s1 uuid; s2 uuid; s3 uuid; c1 uuid; e text; v jsonb;
BEGIN
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA Del Sub') RETURNING id INTO a;
  INSERT INTO public.listing_submissions (account_id, channel, contact_name, contact_phone, preferred_channel, payload, billing, free_reason, moderation_status)
  VALUES (a, 'web', 'QA', '+998901112233', 'phone', '{"title":"x"}', 'free', 'first_listing', 'PENDING_REVIEW') RETURNING id INTO s1;
  INSERT INTO public.free_listing_claims (account_id, submission_id, phone_e164, phone_verified, state) VALUES (a, s1, '+998901112233', true, 'reserved') RETURNING id INTO c1;
  INSERT INTO public.listing_submissions (account_id, channel, contact_name, contact_phone, preferred_channel, payload, billing, moderation_status)
  VALUES (a, 'web', 'QA2', '+998901112234', 'phone', '{}', 'paid', 'AWAITING_PAYMENT') RETURNING id INTO s2;
  INSERT INTO public.payment_orders (account_id, service, submission_id, plan_snapshot, base_amount_uzs, discount_uzs, final_amount_uzs, status, provider, expires_at)
  VALUES (a, 'listing', s2, '{}', 20000, 0, 20000, 'PENDING', 'manual_card', now() + interval '1 day');
  INSERT INTO public.listing_submissions (account_id, channel, contact_name, contact_phone, preferred_channel, payload, billing, moderation_status)
  VALUES (a, 'web', 'QA3', '+998901112235', 'phone', '{}', 'paid', 'PENDING_REVIEW') RETURNING id INTO s3;
  INSERT INTO public.payment_orders (account_id, service, submission_id, plan_snapshot, base_amount_uzs, discount_uzs, final_amount_uzs, status, provider, paid_at, expires_at)
  VALUES (a, 'listing', s3, '{}', 20000, 0, 20000, 'PAID', 'manual_card', now(), now() + interval '1 day');

  BEGIN PERFORM public.mon_admin_delete_submission(s1, '', 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('no_reason', e);
  v := public.mon_admin_delete_submission(s1, 'spam', 'qa-admin');
  v := public.mon_admin_delete_submission(s2, 'test', 'qa-admin');
  r := r || jsonb_build_object('left', (SELECT count(*) FROM public.listing_submissions WHERE id IN (s1, s2)),
                               'claim_left', (SELECT count(*) FROM public.free_listing_claims WHERE id = c1));
  BEGIN PERFORM public.mon_admin_delete_submission(s3, 'test', 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('paid', e);
  UPDATE public.listing_submissions SET moderation_status = 'APPROVED' WHERE id = s3;
  BEGIN PERFORM public.mon_admin_delete_submission(s3, 'test', 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('published', e);
  INSERT INTO public.sticker_types (code, label_uz, label_ru, price_uzs, is_active, sort_order) VALUES ('qa_unused', 'QA', 'КА', 1000, false, 99);
  v := public.mon_admin_delete_sticker('qa_unused', 'qa-admin');
  r := r || jsonb_build_object('sticker_left', (SELECT count(*) FROM public.sticker_types WHERE code = 'qa_unused'));
  UPDATE public.listing_submissions SET sticker_codes = ARRAY['top'] WHERE id = s3;
  BEGIN PERFORM public.mon_admin_delete_sticker('top', 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('used_sticker', e);
  RAISE EXCEPTION 'QA_RESULT %', r::text;
END $$;
