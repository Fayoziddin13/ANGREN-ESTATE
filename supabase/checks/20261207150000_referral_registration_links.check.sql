-- Functional check of 20261207150000_referral_registration_links (TEST database only).
-- Everything runs in ONE DO block that ends with RAISE EXCEPTION, so every row it
-- creates is rolled back. The exception message carries the JSON result of each case.
--
-- Result on Test (lesaumhlzjagrcfvjqqf), 2026-12-07 — all PASS:
--   1_attach_without_link = invalid_code        (no link issued -> nothing is counted)
--   2_issue_again_same_code = true              (one link per customer)
--   3_google = attached / qualified, balance 10000
--   4_tg_unverified = waiting; 4_tg_after_phone = qualified
--     (4_balance shows 10000 only because the sub-select shares the statement snapshot;
--      the ledger below has the second reward_approved -> 20000)
--   5_same_phone = self_referral; 6_old_account = account_too_old
--   7_dup_phone = rejected:phone_already_rewarded; 7_self = self_referral; 7_twice_same = already_referred
--   8_inactive_attach = invalid_code; 8_inactive_bot_capture = false; 8_reactivated = qualified, 8_balance 30000
--   9_counts = total 4, qualified 3, rejected 1
--   10_reject_without_reason = MON:reason_required; 10_after_reject balance 20000, referral rejected
--   11_pay_without_ref = MON:reference_required; 11_pay paid_uzs 20000, balance 0, 2 rewards
--   11_pay_again = MON:invalid_state; 11_reject_paid = MON:invalid_state
--   11_ledger = reward_approved 10000/20000/30000, reversal -10000=20000, payout -10000=10000, payout -10000=0
--   12_listing_rule = attached:skipped, referral stays registered (approved_listing rule)
DO $$
DECLARE
  r jsonb := '{}'::jsonb; e text; v jsonb;
  ref uuid; g uuid; t uuid; s uuid; o uuid; x uuid; n uuid; l uuid;
  code text; rw uuid;
BEGIN
  INSERT INTO public.app_settings (key, value) VALUES ('monetization_settings',
    '{"enabled":true,"referral_enabled":true,"referral_reward_uzs":10000,"referral_qualify":"registration"}')
  ON CONFLICT (key) DO UPDATE SET value = public.app_settings.value || EXCLUDED.value;

  INSERT INTO public.customer_accounts (display_name) VALUES ('QA Referrer') RETURNING id INTO ref;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA Google') RETURNING id INTO g;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA Tg') RETURNING id INTO t;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA Same phone') RETURNING id INTO s;
  INSERT INTO public.customer_accounts (display_name, created_at) VALUES ('QA Old', now() - interval '30 days') RETURNING id INTO o;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA Dup phone') RETURNING id INTO x;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA New') RETURNING id INTO n;
  INSERT INTO public.customer_accounts (display_name) VALUES ('QA Later') RETURNING id INTO l;
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (ref, 'telegram', '990000201', '+998900000201', true);
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, email) VALUES (g, 'google', gen_random_uuid()::text, 'qa-g@example.test');
  INSERT INTO public.customer_identities (account_id, provider, provider_subject) VALUES (t, 'telegram', '990000203');
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (s, 'telegram', '990000204', '+998900000201', true);
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, email) VALUES (o, 'google', gen_random_uuid()::text, 'qa-o@example.test');
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, phone_e164, phone_verified) VALUES (x, 'telegram', '990000206', '+998900000203', true);
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, email) VALUES (n, 'google', gen_random_uuid()::text, 'qa-n@example.test');
  INSERT INTO public.customer_identities (account_id, provider, provider_subject, email) VALUES (l, 'google', gen_random_uuid()::text, 'qa-l@example.test');

  r := r || jsonb_build_object('1_attach_without_link', public.mon_referral_attach(g, 'AB12CD34', 'web', NULL) ->> 'reason');
  code := public.mon_referral_issue_code(ref, 'QA partner', 'qa-admin') ->> 'code';
  r := r || jsonb_build_object('2_issue_again_same_code', (public.mon_referral_issue_code(ref, NULL, 'qa-admin') ->> 'code') = code);

  v := public.mon_referral_attach(g, code, 'web', NULL);
  r := r || jsonb_build_object('3_google', jsonb_build_object('status', v->>'status', 'count', v->'count'->>'status',
        'balance', (SELECT balance_after_uzs FROM public.referral_ledger WHERE account_id = ref ORDER BY id DESC LIMIT 1)));

  v := public.mon_referral_attach(t, code, 'telegram', NULL);
  r := r || jsonb_build_object('4_tg_unverified', v->'count'->>'status');
  UPDATE public.customer_identities SET phone_e164 = '+998900000203', phone_verified = true WHERE account_id = t;
  r := r || jsonb_build_object('4_tg_after_phone', public.mon_referral_qualify_registration(t) ->> 'status',
        '4_balance', (SELECT balance_after_uzs FROM public.referral_ledger WHERE account_id = ref ORDER BY id DESC LIMIT 1));

  r := r || jsonb_build_object('5_same_phone', public.mon_referral_attach(s, code, 'bot', NULL) ->> 'reason');
  r := r || jsonb_build_object('6_old_account', public.mon_referral_attach(o, code, 'web', NULL) ->> 'reason');
  v := public.mon_referral_attach(x, code, 'web', NULL);
  r := r || jsonb_build_object('7_dup_phone', (v->'count'->>'status') || ':' || coalesce(v->'count'->>'reason', ''));
  r := r || jsonb_build_object('7_self', public.mon_referral_attach(ref, code, 'web', NULL) ->> 'reason');
  r := r || jsonb_build_object('7_twice_same', public.mon_referral_attach(g, code, 'web', NULL) ->> 'reason');

  PERFORM public.mon_referral_set_code_active(ref, false, 'qa-admin');
  r := r || jsonb_build_object('8_inactive_attach', public.mon_referral_attach(n, code, 'web', NULL) ->> 'reason',
        '8_inactive_bot_capture', public.mon_referral_capture_telegram(990000299, code));
  PERFORM public.mon_referral_set_code_active(ref, true, 'qa-admin');
  v := public.mon_referral_attach(n, code, 'web', NULL);
  r := r || jsonb_build_object('8_reactivated', v->'count'->>'status',
        '8_balance', (SELECT balance_after_uzs FROM public.referral_ledger WHERE account_id = ref ORDER BY id DESC LIMIT 1));

  -- counts for the referrer: total, qualified, rejected, by provider
  r := r || jsonb_build_object('9_counts', (SELECT jsonb_build_object('total', count(*), 'qualified', count(*) FILTER (WHERE status='qualified'),
        'rejected', count(*) FILTER (WHERE status='rejected')) FROM public.referrals WHERE referrer_account_id = ref));

  SELECT w.id INTO rw FROM public.referral_rewards w JOIN public.referrals rr ON rr.id = w.referral_id WHERE rr.referred_account_id = g;
  BEGIN PERFORM public.mon_referral_decide_reward(rw, 'reject', '', NULL, 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('10_reject_without_reason', e);
  PERFORM public.mon_referral_decide_reward(rw, 'reject', 'fake account', NULL, 'qa-admin');
  r := r || jsonb_build_object('10_after_reject', jsonb_build_object(
        'balance', (SELECT balance_after_uzs FROM public.referral_ledger WHERE account_id = ref ORDER BY id DESC LIMIT 1),
        'referral', (SELECT status FROM public.referrals WHERE referred_account_id = g)));

  BEGIN PERFORM public.mon_referral_pay_account(ref, '', 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('11_pay_without_ref', e);
  v := public.mon_referral_pay_account(ref, 'P2P 07.12 #1', 'qa-admin');
  r := r || jsonb_build_object('11_pay', v);
  BEGIN PERFORM public.mon_referral_pay_account(ref, 'again', 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('11_pay_again', e);
  SELECT w.id INTO rw FROM public.referral_rewards w JOIN public.referrals rr ON rr.id = w.referral_id WHERE rr.referred_account_id = t;
  BEGIN PERFORM public.mon_referral_decide_reward(rw, 'reject', 'late', NULL, 'qa-admin'); e := 'no error'; EXCEPTION WHEN OTHERS THEN e := SQLERRM; END;
  r := r || jsonb_build_object('11_reject_paid', e);
  r := r || jsonb_build_object('11_ledger', (SELECT jsonb_agg(entry_type || ':' || amount_uzs || '=' || balance_after_uzs ORDER BY id) FROM public.referral_ledger WHERE account_id = ref));

  UPDATE public.app_settings SET value = value || '{"referral_qualify":"approved_listing"}' WHERE key = 'monetization_settings';
  v := public.mon_referral_attach(l, code, 'web', NULL);
  r := r || jsonb_build_object('12_listing_rule', (v->>'status') || ':' || (v->'count'->>'status'),
        '12_referral_status', (SELECT status FROM public.referrals WHERE referred_account_id = l));

  RAISE EXCEPTION 'QA_RESULT %', r::text;
END $$;
