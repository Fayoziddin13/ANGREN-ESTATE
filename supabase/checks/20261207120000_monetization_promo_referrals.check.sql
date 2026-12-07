-- Functional check of 20261207120000_monetization_promo_referrals (TEST database only).
-- Everything runs in ONE DO block that ends with RAISE EXCEPTION, so every row it
-- creates is rolled back. The exception message carries the JSON result of each case.
DO $$
DECLARE
  r jsonb := '{}'::jsonb;
  v jsonb;
  e text;
  a uuid; b uuid; c uuid; d uuid; x uuid; old_acc uuid;
  ia uuid; ib uuid; ic uuid; id_ uuid; ix uuid; iold uuid;
  code_a text;
  s1 jsonb; s2 jsonb; s3 jsonb; s4 jsonb; s5 jsonb; s6 jsonb;
  ord public.payment_orders%ROWTYPE;
  pid text := 'qa-promo-ref-prop-1';
  pid2 text := 'qa-promo-ref-prop-2';
  rid uuid;
  payload jsonb := '{"deal_type":"sale","property_type":"apartment","location":"QA","description":"QA test","currency":"USD"}';
BEGIN
  -- settings for the test (rolled back)
  INSERT INTO public.app_settings (key, value) VALUES ('monetization_settings',
    '{"enabled":true,"referral_enabled":true,"referral_reward_uzs":10000,"referral_qualify":"approved_listing"}')
  ON CONFLICT (key) DO UPDATE SET value = public.app_settings.value || EXCLUDED.value;
  PERFORM public.mon_set_payment_method('8600123412341234', 'QA HOLDER', 'Kapitalbank', 'QA', true, 'qa');

  -- accounts with Telegram-verified phones
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA A') RETURNING id INTO a;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA B') RETURNING id INTO b;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA C') RETURNING id INTO c;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA D') RETURNING id INTO d;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA X same phone as A') RETURNING id INTO x;
  INSERT INTO public.customer_accounts (display_name, created_at) VALUES ('QA old', now() - interval '60 days') RETURNING id INTO old_acc;
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (a, 'telegram', '990000101', '+998900000101', true) RETURNING id INTO ia;
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (b, 'telegram', '990000102', '+998900000102', true) RETURNING id INTO ib;
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (c, 'telegram', '990000103', '+998900000103', true) RETURNING id INTO ic;
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (d, 'telegram', '990000104', '+998900000104', true) RETURNING id INTO id_;
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (x, 'telegram', '990000105', '+998900000101', true) RETURNING id INTO ix;
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (old_acc, 'telegram', '990000106', '+998900000106', true) RETURNING id INTO iold;

  -- promo codes
  INSERT INTO public.promo_codes (code, discount_type, discount_value, services, per_account_limit) VALUES ('QAP10', 'percent', 10, ARRAY['listing','sticker'], 1);
  INSERT INTO public.promo_codes (code, discount_type, discount_value, services, max_uses) VALUES ('QAFREE1', 'free', 100, ARRAY['listing','sticker'], 1);
  INSERT INTO public.promo_codes (code, discount_type, discount_value, services, sticker_types) VALUES ('QATOPFREE', 'free', 100, ARRAY['sticker'], ARRAY['top']);
  INSERT INTO public.promo_codes (code, discount_type, discount_value, services, min_order_uzs) VALUES ('QAMIN', 'fixed', 3000, ARRAY['listing','sticker'], 100000);
  INSERT INTO public.promo_codes (code, discount_type, discount_value, services, starts_at, ends_at) VALUES ('QAEXP', 'fixed', 3000, ARRAY['listing'], now() - interval '2 days', now() - interval '1 day');
  INSERT INTO public.promo_codes (code, discount_type, discount_value, services, starts_at) VALUES ('QALATER', 'fixed', 3000, ARRAY['listing'], now() + interval '1 day');
  INSERT INTO public.promo_codes (code, discount_type, discount_value, services, max_discount_uzs) VALUES ('QAFIX', 'fixed', 30000, ARRAY['listing'], 7000);
  INSERT INTO public.promo_codes (code, discount_type, discount_value, services, is_active) VALUES ('QAOFF', 'percent', 50, ARRAY['listing'], false);

  -- R1 referral: A's code; self, B attaches, B again, X same phone, old account
  code_a := public.mon_referral_code(a);
  r := r || jsonb_build_object('R1_code_stable', code_a = public.mon_referral_code(a));
  r := r || jsonb_build_object('R1_self', public.mon_referral_attach(a, code_a, 'web', NULL) ->> 'reason');
  r := r || jsonb_build_object('R1_attach_b', public.mon_referral_attach(b, code_a, 'web', NULL) ->> 'status');
  r := r || jsonb_build_object('R1_attach_b_again', public.mon_referral_attach(b, lower(code_a), 'web', NULL) ->> 'status');
  r := r || jsonb_build_object('R1_b_other_code', public.mon_referral_attach(b, public.mon_referral_code(c), 'web', NULL) ->> 'reason');
  r := r || jsonb_build_object('R1_same_phone', public.mon_referral_attach(x, code_a, 'web', NULL) ->> 'reason');
  r := r || jsonb_build_object('R1_old_account', public.mon_referral_attach(old_acc, code_a, 'web', NULL) ->> 'reason');
  r := r || jsonb_build_object('R1_circular', public.mon_referral_attach(a, public.mon_referral_code(b), 'web', NULL) ->> 'reason');
  r := r || jsonb_build_object('R1_bad_code', public.mon_referral_attach(c, 'ZZZZZZZZ', 'web', NULL) ->> 'reason');

  -- P1 quote without promo (first listing free): 0 + top 5000
  v := public.mon_price_listing_v2(b, '+998900000102', ARRAY['top'], false, NULL);
  r := r || jsonb_build_object('P1_no_promo', jsonb_build_object('free_first', v->'free_first', 'subtotal', v->'subtotal_uzs', 'discount', v->'discount_uzs', 'total', v->'total_uzs'));

  -- P2 errors (quote only)
  r := r || jsonb_build_object('P2_invalid', public.mon_price_listing_v2(b, '+998900000102', ARRAY['top'], false, 'NOPE123') ->> 'promo_error');
  r := r || jsonb_build_object('P2_inactive', public.mon_price_listing_v2(b, '+998900000102', ARRAY['top'], false, 'QAOFF') ->> 'promo_error');
  r := r || jsonb_build_object('P2_expired', public.mon_price_listing_v2(b, '+998900000102', ARRAY['top'], false, 'qaexp') ->> 'promo_error');
  r := r || jsonb_build_object('P2_not_started', public.mon_price_listing_v2(b, '+998900000102', ARRAY['top'], false, 'QALATER') ->> 'promo_error');
  r := r || jsonb_build_object('P2_min_order', public.mon_price_listing_v2(b, '+998900000102', ARRAY['top'], false, 'QAMIN') ->> 'promo_error');
  r := r || jsonb_build_object('P2_not_applicable_sticker_only', public.mon_price_listing_v2(b, '+998900000102', ARRAY['arzon'], false, 'QATOPFREE') ->> 'promo_error');
  r := r || jsonb_build_object('P2_listing_free_base_zero', public.mon_price_listing_v2(b, '+998900000102', '{}', false, 'QAP10') ->> 'promo_error');

  -- S1 B: free first listing + TOP covered by QATOPFREE -> total 0, no order, redemption reserved
  s1 := public.mon_submit_listing_v2(b, ib, 'web', 'QA B', '+998900000102', true, 'phone', payload, '{}', ARRAY['top','arzon'], 'QATOPFREE', 'qa-key-s1-000001', NULL);
  r := r || jsonb_build_object('S1', jsonb_build_object('billing', s1->'billing', 'free_reason', s1->'free_reason', 'status', s1->'moderation_status',
        'total', s1->'total_uzs', 'discount', s1->'discount_uzs', 'order', s1->'order_id',
        'redemption', (SELECT state FROM public.promo_redemptions WHERE submission_id = (s1->>'submission_id')::uuid))) ;
  -- total = 0 + arzon 5000 because QATOPFREE covers top only -> paid 5000
  -- S1 idempotent replay
  r := r || jsonb_build_object('S1_idempotent', public.mon_submit_listing_v2(b, ib, 'web', 'QA B', '+998900000102', true, 'phone', payload, '{}', ARRAY['top','arzon'], 'QATOPFREE', 'qa-key-s1-000001', NULL) -> 'idempotent');

  -- S2 invalid promo on submit -> MON:promo_invalid and nothing saved
  BEGIN
    PERFORM public.mon_submit_listing_v2(c, ic, 'web', 'QA C', '+998900000103', true, 'phone', payload, '{}', '{}', 'NOPE123', 'qa-key-s2-000001', NULL);
    e := 'no error';
  EXCEPTION WHEN OTHERS THEN e := SQLERRM;
  END;
  r := r || jsonb_build_object('S2_invalid_submit', e, 'S2_saved', (SELECT count(*) FROM public.listing_submissions WHERE account_id = c));

  -- S3 C: free first listing, then a paid listing with QAP10 (10% of 20000 + 5000)
  s3 := public.mon_submit_listing_v2(c, ic, 'web', 'QA C', '+998900000103', true, 'phone', payload, '{}', '{}', NULL, 'qa-key-s3-000001', NULL);
  INSERT INTO public.properties (id, slug, deal_type, property_type, title_uz, title_ru, price, price_uzs, area, area_sqm, district, address, latitude, longitude, contact_phone, status)
  VALUES (pid, pid, 'sale', 'apartment', 'QA', 'QA', 1, 1, 1, 1, 'QA', 'QA', 41.0, 70.1, '+998900000103', 'draft');
  PERFORM public.mon_moderate_submission((s3->>'submission_id')::uuid, 'approve', NULL, 'qa', pid, NULL);
  s4 := public.mon_submit_listing_v2(c, ic, 'web', 'QA C', '+998900000103', true, 'phone', payload, '{}', ARRAY['top'], 'QAP10', 'qa-key-s4-000001', NULL);
  SELECT * INTO ord FROM public.payment_orders WHERE id = (s4->>'order_id')::uuid;
  r := r || jsonb_build_object('S4', jsonb_build_object('billing', s4->'billing', 'total', s4->'total_uzs', 'discount', s4->'discount_uzs',
        'order_base', ord.base_amount_uzs, 'order_discount', ord.discount_uzs, 'order_final', ord.final_amount_uzs,
        'order_promo_set', ord.promo_code_id IS NOT NULL, 'order_source', ord.discount_source,
        'card_snapshot', ord.payment_snapshot ? 'card_number',
        'redemption', (SELECT state FROM public.promo_redemptions WHERE submission_id = (s4->>'submission_id')::uuid)));
  -- per-account limit: C cannot use QAP10 again
  r := r || jsonb_build_object('S4_per_account', public.mon_price_listing_v2(c, '+998900000103', ARRAY['top'], false, 'QAP10') ->> 'promo_error');
  -- max discount cap: 30000 fixed capped at 7000
  r := r || jsonb_build_object('S4_cap', public.mon_price_listing_v2(c, '+998900000103', '{}', false, 'QAFIX') -> 'discount_uzs');
  -- snapshot immutability still enforced
  BEGIN
    UPDATE public.payment_orders SET discount_uzs = 0, final_amount_uzs = base_amount_uzs WHERE id = ord.id;
    e := 'no error';
  EXCEPTION WHEN OTHERS THEN e := SQLERRM;
  END;
  r := r || jsonb_build_object('S4_immutable', e);

  -- S5 payment approval -> PAID, redemption consumed, application to moderation (not published)
  UPDATE public.payment_orders SET status = 'RECEIPT_SUBMITTED' WHERE id = ord.id;
  INSERT INTO public.payment_receipts (order_id, account_id, storage_path, sha256, mime, size_bytes, payment_method_id, card_snapshot, state)
  VALUES (ord.id, c, c::text || '/' || ord.id::text || '/' || gen_random_uuid()::text || '.jpg', md5(random()::text) || md5(random()::text), 'image/jpeg', 100,
          ord.payment_method_id, jsonb_build_object('last4', '1234'), 'submitted');
  PERFORM public.mon_review_payment(ord.id, 'approve', NULL, 'qa');
  r := r || jsonb_build_object('S5', jsonb_build_object(
        'order', (SELECT status FROM public.payment_orders WHERE id = ord.id),
        'submission', (SELECT moderation_status FROM public.listing_submissions WHERE id = (s4->>'submission_id')::uuid),
        'property', (SELECT property_id FROM public.listing_submissions WHERE id = (s4->>'submission_id')::uuid),
        'redemption', (SELECT state FROM public.promo_redemptions WHERE submission_id = (s4->>'submission_id')::uuid)));

  -- S6 moderation rejects the paid application -> refund REQUESTED, order stays PAID, promo released
  PERFORM public.mon_moderate_submission((s4->>'submission_id')::uuid, 'reject', 'QA reject', 'qa', NULL, NULL);
  r := r || jsonb_build_object('S6', jsonb_build_object(
        'order', (SELECT status FROM public.payment_orders WHERE id = ord.id),
        'refund', (SELECT status || ':' || amount_uzs FROM public.refunds WHERE order_id = ord.id),
        'redemption', (SELECT state FROM public.promo_redemptions WHERE submission_id = (s4->>'submission_id')::uuid),
        'c_can_use_again', public.mon_price_listing_v2(c, '+998900000103', ARRAY['top'], false, 'QAP10') -> 'discount_uzs'));

  -- S7 global limit (max_uses 1): D uses QAFREE1 on a paid listing, a second account is refused
  s5 := public.mon_submit_listing_v2(d, id_, 'web', 'QA D', '+998900000104', true, 'phone', payload, '{}', ARRAY['top','arzon'], 'QAFREE1', 'qa-key-s5-000001', NULL);
  r := r || jsonb_build_object('S7_free_all', jsonb_build_object('billing', s5->'billing', 'free_reason', s5->'free_reason', 'total', s5->'total_uzs', 'discount', s5->'discount_uzs', 'order', s5->'order_id'));
  r := r || jsonb_build_object('S7_global_limit', public.mon_price_listing_v2(x, '+998900000105', ARRAY['top'], false, 'QAFREE1') ->> 'promo_error');
  -- cancelling D's application gives the use back
  PERFORM public.mon_cancel_submission((s5->>'submission_id')::uuid, d);
  r := r || jsonb_build_object('S7_after_cancel', jsonb_build_object(
        'redemption', (SELECT state FROM public.promo_redemptions WHERE submission_id = (s5->>'submission_id')::uuid),
        'quote_again', public.mon_price_listing_v2(x, '+998900000105', ARRAY['top'], false, 'QAFREE1') ->> 'promo_error'));

  -- S8 old engine untouched: v1 submit has no discount and orders exactly as before
  s6 := public.mon_submit_listing_simple(c, ic, 'web', 'QA C', '+998900000103', true, 'phone', payload, '{}', ARRAY['vygodno'], 'qa-key-s6-000001', NULL);
  SELECT * INTO ord FROM public.payment_orders WHERE id = (s6->>'order_id')::uuid;
  r := r || jsonb_build_object('S8_v1', jsonb_build_object('total', s6->'total_uzs', 'base', ord.base_amount_uzs, 'discount', ord.discount_uzs, 'final', ord.final_amount_uzs));

  -- R2 qualification: B's listing (paid 5000 for ARZON) -> pay + approve -> referral qualified, reward pending
  SELECT * INTO ord FROM public.payment_orders WHERE id = (s1->>'order_id')::uuid;
  IF ord.id IS NOT NULL THEN
    UPDATE public.payment_orders SET status = 'RECEIPT_SUBMITTED' WHERE id = ord.id;
    INSERT INTO public.payment_receipts (order_id, account_id, storage_path, sha256, mime, size_bytes, payment_method_id, card_snapshot, state)
    VALUES (ord.id, b, b::text || '/' || ord.id::text || '/' || gen_random_uuid()::text || '.png', md5(random()::text) || md5(random()::text), 'image/png', 100,
            ord.payment_method_id, jsonb_build_object('last4', '1234'), 'submitted');
    PERFORM public.mon_review_payment(ord.id, 'approve', NULL, 'qa');
  END IF;
  r := r || jsonb_build_object('R2_before_approval', (SELECT status FROM public.referrals WHERE referred_account_id = b));
  INSERT INTO public.properties (id, slug, deal_type, property_type, title_uz, title_ru, price, price_uzs, area, area_sqm, district, address, latitude, longitude, contact_phone, status)
  VALUES (pid2, pid2, 'sale', 'apartment', 'QA', 'QA', 1, 1, 1, 1, 'QA', 'QA', 41.0, 70.1, '+998900000102', 'draft');
  PERFORM public.mon_moderate_submission((s1->>'submission_id')::uuid, 'approve', NULL, 'qa', pid2, NULL);
  SELECT id INTO rid FROM public.referral_rewards WHERE referral_id = (SELECT id FROM public.referrals WHERE referred_account_id = b);
  r := r || jsonb_build_object('R2', jsonb_build_object(
        'referral', (SELECT status FROM public.referrals WHERE referred_account_id = b),
        'reward', (SELECT status || ':' || amount_uzs || ':' || (account_id = a) FROM public.referral_rewards WHERE id = rid),
        'stickers_active', (SELECT count(*) FROM public.listing_stickers WHERE submission_id = (s1->>'submission_id')::uuid AND status = 'active'),
        'promo', (SELECT state FROM public.promo_redemptions WHERE submission_id = (s1->>'submission_id')::uuid)));

  -- R3 admin decisions and ledger
  BEGIN PERFORM public.mon_referral_decide_reward(rid, 'pay', NULL, 'TX-1', 'qa'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('R3_pay_before_approve', e);
  PERFORM public.mon_referral_decide_reward(rid, 'approve', NULL, NULL, 'qa');
  BEGIN PERFORM public.mon_referral_decide_reward(rid, 'approve', NULL, NULL, 'qa'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('R3_double_approve', e);
  r := r || jsonb_build_object('R3_balance_after_approve', (SELECT balance_after_uzs FROM public.referral_ledger WHERE account_id = a ORDER BY id DESC LIMIT 1));
  BEGIN PERFORM public.mon_referral_decide_reward(rid, 'pay', NULL, '', 'qa'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('R3_pay_without_ref', e);
  PERFORM public.mon_referral_decide_reward(rid, 'pay', NULL, 'BANK-TX-42', 'qa');
  BEGIN PERFORM public.mon_referral_decide_reward(rid, 'pay', NULL, 'BANK-TX-43', 'qa'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('R3_double_pay', e);
  r := r || jsonb_build_object('R3_final', jsonb_build_object(
        'reward', (SELECT status || ':' || payout_ref FROM public.referral_rewards WHERE id = rid),
        'balance', (SELECT balance_after_uzs FROM public.referral_ledger WHERE account_id = a ORDER BY id DESC LIMIT 1),
        'entries', (SELECT count(*) FROM public.referral_ledger WHERE reward_id = rid)));
  BEGIN UPDATE public.referral_ledger SET amount_uzs = 1 WHERE reward_id = rid; e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('R3_ledger_append_only', e);
  -- a second approved listing of B never creates a second reward (one reward per referral)
  r := r || jsonb_build_object('R3_rewards_for_b', (SELECT count(*) FROM public.referral_rewards WHERE referral_id = (SELECT id FROM public.referrals WHERE referred_account_id = b)));

  -- R4 existing customer cannot be attached after the fact
  r := r || jsonb_build_object('R4_existing_customer', public.mon_referral_attach(c, code_a, 'web', NULL) ->> 'reason');

  RAISE EXCEPTION 'QA_RESULT %', r::text;
END $$;
