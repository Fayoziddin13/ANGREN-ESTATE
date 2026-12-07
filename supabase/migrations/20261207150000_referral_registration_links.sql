-- ==============================================================================
-- ANGREN ESTATE — Referral links issued by the admin, paid per registration
-- Requires: 20261207120000_monetization_promo_referrals.
--
-- Owner decision 2026-12-07:
--   * the admin creates a referral link in «Монетизация → Рефералка» and assigns it to
--     one customer (signed in with Google or Telegram);
--   * every person who registers on the site through that link — with Google or with
--     Telegram (phone shared with the bot) — is counted for that customer;
--   * the admin sets the price of one referral; the customer earns
--     price × number of counted registrations; the admin pays it out and records it.
--
-- Safeguards kept: only a NEW account can be attached, once; self / circular /
-- same-phone referrals are refused; one reward per referred account; a Telegram visitor
-- counts only after sharing the phone with the bot; the admin can cancel a suspicious
-- registration before it is paid (ledger reversal). Every balance change is in the
-- append-only ledger under a per-account lock.
--
-- Additive: new columns with defaults, one relaxed CHECK, new functions; the functions
-- of 20261207120000 keep their signatures. No row is deleted or rewritten.
-- ==============================================================================

-- 1. Settings default: a referral counts on registration ---------------------------------
CREATE OR REPLACE FUNCTION public.mon_settings()
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT jsonb_build_object(
           'enabled', false,
           'listing_payment_enabled', true,
           'sticker_payment_enabled', true,
           'free_first_listing_enabled', true,
           'free_listing_limit', 1,
           'free_submissions_per_30_days', 3,
           'order_ttl_minutes', 2880,
           'revision_attempts', 3,
           'promo_codes_enabled', true,
           'referral_enabled', false,
           'referral_reward_uzs', 0,
           'referral_qualify', 'registration',
           'referral_min_paid_uzs', 0,
           'referral_attach_window_days', 7
         )
         || coalesce((SELECT CASE WHEN jsonb_typeof(s.value) = 'object' THEN s.value END
                      FROM public.app_settings s WHERE s.key = 'monetization_settings'), '{}'::jsonb);
$$;

REVOKE EXECUTE ON FUNCTION public.mon_settings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_settings() TO service_role;

-- 2. Links issued by the admin ------------------------------------------------------------
ALTER TABLE public.referral_codes ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
ALTER TABLE public.referral_codes ADD COLUMN IF NOT EXISTS issued_by text;
ALTER TABLE public.referral_codes ADD COLUMN IF NOT EXISTS note text;
ALTER TABLE public.referral_codes ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE public.referral_codes DROP CONSTRAINT IF EXISTS chk_referral_code_note;
ALTER TABLE public.referral_codes ADD CONSTRAINT chk_referral_code_note CHECK (note IS NULL OR length(note) <= 200);
GRANT SELECT, INSERT, UPDATE ON public.referral_codes TO service_role;

DROP TRIGGER IF EXISTS trg_referral_codes_updated_at ON public.referral_codes;
CREATE TRIGGER trg_referral_codes_updated_at BEFORE UPDATE ON public.referral_codes
  FOR EACH ROW EXECUTE FUNCTION public.mon_set_updated_at();

-- A counted registration can be cancelled before payout: a reversal entry in the ledger.
ALTER TABLE public.referral_ledger DROP CONSTRAINT IF EXISTS referral_ledger_entry_type_check;
ALTER TABLE public.referral_ledger ADD CONSTRAINT referral_ledger_entry_type_check
  CHECK (entry_type IN ('reward_approved', 'payout', 'reversal'));

-- 3. Admin: issue (or re-activate) the link of one customer -------------------------------
CREATE OR REPLACE FUNCTION public.mon_referral_issue_code(p_account_id uuid, p_note text, p_actor_id text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_acc  public.customer_accounts%ROWTYPE;
  v_row  public.referral_codes%ROWTYPE;
  v_code text;
  i      integer;
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  SELECT * INTO v_acc FROM public.customer_accounts WHERE id = p_account_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:account_not_found';
  END IF;
  IF v_acc.status <> 'active' THEN
    RAISE EXCEPTION 'MON:account_blocked';
  END IF;

  SELECT * INTO v_row FROM public.referral_codes WHERE account_id = p_account_id FOR UPDATE;
  IF FOUND THEN
    UPDATE public.referral_codes
    SET is_active = true,
        issued_by = coalesce(issued_by, p_actor_id),
        note = coalesce(nullif(btrim(coalesce(p_note, '')), ''), note)
    WHERE account_id = p_account_id
    RETURNING * INTO v_row;
  ELSE
    FOR i IN 1..8 LOOP
      v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
      INSERT INTO public.referral_codes (account_id, code, issued_by, note)
      VALUES (p_account_id, v_code, p_actor_id, nullif(btrim(coalesce(p_note, '')), ''))
      ON CONFLICT DO NOTHING;
      SELECT * INTO v_row FROM public.referral_codes WHERE account_id = p_account_id;
      EXIT WHEN FOUND;
    END LOOP;
    IF v_row.code IS NULL THEN
      RAISE EXCEPTION 'MON:internal';
    END IF;
  END IF;

  PERFORM public.mon_audit('admin', p_actor_id, 'referral_code.issued', 'referral_code', v_row.code, NULL,
    jsonb_build_object('account_id', p_account_id, 'note', v_row.note));
  RETURN to_jsonb(v_row);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_issue_code(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_issue_code(uuid, text, text) TO service_role;

-- Admin: switch a link off / on (an inactive link attaches nobody; history is kept).
CREATE OR REPLACE FUNCTION public.mon_referral_set_code_active(p_account_id uuid, p_active boolean, p_actor_id text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_row public.referral_codes%ROWTYPE;
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  UPDATE public.referral_codes SET is_active = coalesce(p_active, false)
  WHERE account_id = p_account_id
  RETURNING * INTO v_row;
  IF v_row.code IS NULL THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  PERFORM public.mon_audit('admin', p_actor_id,
    CASE WHEN v_row.is_active THEN 'referral_code.activated' ELSE 'referral_code.deactivated' END,
    'referral_code', v_row.code, NULL, jsonb_build_object('account_id', p_account_id));
  RETURN to_jsonb(v_row);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_set_code_active(uuid, boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_set_code_active(uuid, boolean, text) TO service_role;

-- 4. Count a registration (Google, or Telegram with the phone shared with the bot) --------
CREATE OR REPLACE FUNCTION public.mon_referral_qualify_registration(p_account_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_settings jsonb := public.mon_settings();
  v_amount   bigint := greatest(coalesce((v_settings ->> 'referral_reward_uzs')::bigint, 0), 0);
  v_ref      public.referrals%ROWTYPE;
  v_google   boolean;
  v_telegram boolean;
  v_reject   text;
  v_reward   uuid;
  v_balance  bigint;
BEGIN
  IF NOT coalesce((v_settings ->> 'referral_enabled')::boolean, false)
     OR coalesce(v_settings ->> 'referral_qualify', 'registration') <> 'registration' THEN
    RETURN jsonb_build_object('status', 'skipped');
  END IF;
  SELECT * INTO v_ref FROM public.referrals
  WHERE referred_account_id = p_account_id AND status = 'registered' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'none');
  END IF;

  -- Registered = a Google sign-in, or a Telegram account whose phone Telegram verified.
  SELECT coalesce(bool_or(i.provider = 'google'), false),
         coalesce(bool_or(i.provider = 'telegram' AND i.phone_verified AND i.phone_e164 IS NOT NULL), false)
  INTO v_google, v_telegram
  FROM public.customer_identities i WHERE i.account_id = p_account_id;
  IF NOT v_google AND NOT v_telegram THEN
    RETURN jsonb_build_object('status', 'waiting');
  END IF;

  IF EXISTS (SELECT 1 FROM public.customer_identities a
             JOIN public.customer_identities b ON b.phone_e164 = a.phone_e164
             WHERE a.account_id = p_account_id AND b.account_id = v_ref.referrer_account_id AND a.phone_e164 IS NOT NULL) THEN
    v_reject := 'same_phone_as_referrer';
  ELSIF EXISTS (SELECT 1 FROM public.referrals r
                JOIN public.customer_identities i ON i.account_id = r.referred_account_id
                WHERE r.status = 'qualified' AND r.id <> v_ref.id AND i.phone_e164 IS NOT NULL
                  AND i.phone_e164 IN (SELECT x.phone_e164 FROM public.customer_identities x
                                       WHERE x.account_id = p_account_id AND x.phone_e164 IS NOT NULL)) THEN
    v_reject := 'phone_already_rewarded';
  ELSIF NOT EXISTS (SELECT 1 FROM public.customer_accounts a WHERE a.id = v_ref.referrer_account_id AND a.status = 'active') THEN
    v_reject := 'referrer_inactive';
  ELSIF NOT EXISTS (SELECT 1 FROM public.customer_accounts a WHERE a.id = p_account_id AND a.status = 'active') THEN
    v_reject := 'account_blocked';
  END IF;

  IF v_reject IS NOT NULL THEN
    UPDATE public.referrals SET status = 'rejected', status_reason = v_reject WHERE id = v_ref.id;
    PERFORM public.mon_audit('system', NULL, 'referral.rejected', 'referral', v_ref.id::text, NULL,
      jsonb_build_object('reason', v_reject));
    RETURN jsonb_build_object('status', 'rejected', 'reason', v_reject);
  END IF;

  UPDATE public.referrals SET status = 'qualified', qualified_at = now(), status_reason = NULL WHERE id = v_ref.id;

  IF v_amount > 0 THEN
    INSERT INTO public.referral_rewards (referral_id, account_id, amount_uzs, status, rule_snapshot, decided_by, decided_at)
    VALUES (v_ref.id, v_ref.referrer_account_id, v_amount, 'approved',
            jsonb_build_object('qualify', 'registration', 'reward_uzs', v_amount,
                               'provider', CASE WHEN v_telegram THEN 'telegram' ELSE 'google' END),
            'system', now())
    ON CONFLICT (referral_id) DO NOTHING
    RETURNING id INTO v_reward;
    IF v_reward IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('referral_balance:' || v_ref.referrer_account_id::text, 0));
      SELECT l.balance_after_uzs INTO v_balance FROM public.referral_ledger l
      WHERE l.account_id = v_ref.referrer_account_id ORDER BY l.id DESC LIMIT 1;
      INSERT INTO public.referral_ledger (account_id, reward_id, entry_type, amount_uzs, balance_after_uzs, actor_id, note)
      VALUES (v_ref.referrer_account_id, v_reward, 'reward_approved', v_amount, coalesce(v_balance, 0) + v_amount,
              'system', 'registration');
    END IF;
  END IF;

  PERFORM public.mon_audit('system', NULL, 'referral.qualified', 'referral', v_ref.id::text, NULL,
    jsonb_build_object('rule', 'registration', 'reward_uzs', v_amount,
                       'provider', CASE WHEN v_telegram THEN 'telegram' ELSE 'google' END));
  RETURN jsonb_build_object('status', 'qualified', 'reward_uzs', v_amount);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_qualify_registration(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_qualify_registration(uuid) TO service_role;

-- 5. Attach: only through an ACTIVE link; counts at once when the account is registered ----
CREATE OR REPLACE FUNCTION public.mon_referral_attach(p_account_id uuid, p_code text, p_channel text, p_ip_hash text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_settings jsonb := public.mon_settings();
  v_window   integer := greatest(coalesce((v_settings ->> 'referral_attach_window_days')::integer, 7), 1);
  v_code     text := upper(btrim(coalesce(p_code, '')));
  v_acc      public.customer_accounts%ROWTYPE;
  v_rc       public.referral_codes%ROWTYPE;
  v_referrer public.customer_accounts%ROWTYPE;
  v_existing public.referrals%ROWTYPE;
  v_id       uuid;
  v_count    jsonb;
BEGIN
  IF NOT coalesce((v_settings ->> 'referral_enabled')::boolean, false) THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'disabled');
  END IF;
  IF v_code !~ '^[A-Z0-9]{6,12}$' THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'invalid_code');
  END IF;

  SELECT * INTO v_acc FROM public.customer_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:account_not_found';
  END IF;
  IF v_acc.status <> 'active' THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'account_blocked');
  END IF;

  SELECT * INTO v_rc FROM public.referral_codes WHERE code = v_code AND is_active;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'invalid_code');
  END IF;
  IF v_rc.account_id = p_account_id THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'self_referral');
  END IF;

  SELECT * INTO v_existing FROM public.referrals WHERE referred_account_id = p_account_id;
  IF FOUND THEN
    IF v_existing.referrer_account_id = v_rc.account_id THEN
      -- Same link again (e.g. the phone was shared with the bot meanwhile): try to count it now.
      v_count := public.mon_referral_qualify_registration(p_account_id);
      RETURN jsonb_build_object('status', 'attached', 'reason', 'already_referred', 'referral_id', v_existing.id, 'count', v_count);
    END IF;
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'already_referred', 'referral_id', v_existing.id);
  END IF;
  IF EXISTS (SELECT 1 FROM public.referrals r WHERE r.referrer_account_id = p_account_id AND r.referred_account_id = v_rc.account_id) THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'circular');
  END IF;
  IF v_acc.created_at < now() - make_interval(days => v_window) THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'account_too_old');
  END IF;
  IF EXISTS (SELECT 1 FROM public.listing_submissions s WHERE s.account_id = p_account_id) THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'existing_customer');
  END IF;

  SELECT * INTO v_referrer FROM public.customer_accounts WHERE id = v_rc.account_id;
  IF NOT FOUND OR v_referrer.status <> 'active' THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'referrer_inactive');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.customer_identities a
    JOIN public.customer_identities b ON b.phone_e164 = a.phone_e164
    WHERE a.account_id = p_account_id AND b.account_id = v_rc.account_id AND a.phone_e164 IS NOT NULL
  ) THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'self_referral');
  END IF;

  INSERT INTO public.referrals (referrer_account_id, referred_account_id, code, channel, ip_hash)
  VALUES (v_rc.account_id, p_account_id, v_code,
          CASE WHEN p_channel IN ('web', 'telegram', 'bot') THEN p_channel ELSE 'web' END, p_ip_hash)
  ON CONFLICT (referred_account_id) DO NOTHING
  RETURNING id INTO v_id;
  IF v_id IS NULL THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'already_referred');
  END IF;

  PERFORM public.mon_audit('customer', p_account_id::text, 'referral.attached', 'referral', v_id::text, NULL,
    jsonb_build_object('referrer', v_rc.account_id, 'code', v_code, 'channel', p_channel), NULL, p_ip_hash);
  v_count := public.mon_referral_qualify_registration(p_account_id);
  RETURN jsonb_build_object('status', 'attached', 'referral_id', v_id, 'count', v_count);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_attach(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_attach(uuid, text, text, text) TO service_role;

-- The bot remembers /start ref_<code> only for an active link.
CREATE OR REPLACE FUNCTION public.mon_referral_capture_telegram(p_telegram_user_id bigint, p_code text)
RETURNS boolean
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_code text := upper(btrim(coalesce(p_code, '')));
BEGIN
  IF p_telegram_user_id IS NULL OR p_telegram_user_id <= 0 OR v_code !~ '^[A-Z0-9]{6,12}$' THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.referral_codes WHERE code = v_code AND is_active) THEN
    RETURN false;
  END IF;
  INSERT INTO public.referral_pending_telegram (telegram_user_id, code) VALUES (p_telegram_user_id, v_code)
  ON CONFLICT (telegram_user_id) DO NOTHING;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_capture_telegram(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_capture_telegram(bigint, text) TO service_role;

-- 6. Listing-based rule only when the admin chose it ---------------------------------------
CREATE OR REPLACE FUNCTION public.mon_referral_on_listing_approved(p_submission_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_settings jsonb := public.mon_settings();
  v_rule     text := coalesce(v_settings ->> 'referral_qualify', 'registration');
  v_min      bigint := greatest(coalesce((v_settings ->> 'referral_min_paid_uzs')::bigint, 0), 0);
  v_amount   bigint := greatest(coalesce((v_settings ->> 'referral_reward_uzs')::bigint, 0), 0);
  v_sub      public.listing_submissions%ROWTYPE;
  v_ref      public.referrals%ROWTYPE;
  v_paid     bigint;
  v_phone    text;
  v_reject   text;
BEGIN
  IF NOT coalesce((v_settings ->> 'referral_enabled')::boolean, false) OR v_rule = 'registration' THEN
    RETURN; -- the registration rule is counted when the invited person registers
  END IF;
  SELECT * INTO v_sub FROM public.listing_submissions WHERE id = p_submission_id;
  IF NOT FOUND OR v_sub.moderation_status <> 'APPROVED' THEN
    RETURN;
  END IF;
  SELECT * INTO v_ref FROM public.referrals
  WHERE referred_account_id = v_sub.account_id AND status = 'registered' FOR UPDATE;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF v_rule = 'paid_listing' THEN
    SELECT max(o.final_amount_uzs) INTO v_paid FROM public.payment_orders o
    WHERE o.submission_id = v_sub.id AND o.status = 'PAID';
    IF v_paid IS NULL OR v_paid < greatest(v_min, 1) THEN
      RETURN;
    END IF;
  END IF;

  SELECT i.phone_e164 INTO v_phone FROM public.customer_identities i
  WHERE i.account_id = v_sub.account_id AND i.provider = 'telegram' AND i.phone_verified AND i.phone_e164 IS NOT NULL
  ORDER BY i.updated_at DESC LIMIT 1;
  IF v_phone IS NULL THEN
    RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM public.customer_identities i
             WHERE i.account_id = v_ref.referrer_account_id AND i.phone_e164 IN (v_phone, v_sub.contact_phone)) THEN
    v_reject := 'same_phone_as_referrer';
  ELSIF EXISTS (SELECT 1 FROM public.referrals r
                JOIN public.customer_identities i ON i.account_id = r.referred_account_id
                WHERE r.status = 'qualified' AND r.id <> v_ref.id AND i.phone_e164 = v_phone) THEN
    v_reject := 'phone_already_rewarded';
  ELSIF NOT EXISTS (SELECT 1 FROM public.customer_accounts a WHERE a.id = v_ref.referrer_account_id AND a.status = 'active') THEN
    v_reject := 'referrer_inactive';
  END IF;

  IF v_reject IS NOT NULL THEN
    UPDATE public.referrals SET status = 'rejected', status_reason = v_reject WHERE id = v_ref.id;
    PERFORM public.mon_audit('system', NULL, 'referral.rejected', 'referral', v_ref.id::text, NULL,
      jsonb_build_object('reason', v_reject, 'submission_id', v_sub.id));
    RETURN;
  END IF;

  UPDATE public.referrals
  SET status = 'qualified', qualified_at = now(), qualifying_submission_id = v_sub.id, status_reason = NULL
  WHERE id = v_ref.id;

  IF v_amount > 0 THEN
    INSERT INTO public.referral_rewards (referral_id, account_id, amount_uzs, status, rule_snapshot)
    VALUES (v_ref.id, v_ref.referrer_account_id, v_amount, 'pending',
            jsonb_build_object('qualify', v_rule, 'min_paid_uzs', v_min, 'reward_uzs', v_amount,
                               'submission_id', v_sub.id, 'paid_uzs', v_paid))
    ON CONFLICT (referral_id) DO NOTHING;
  END IF;

  PERFORM public.mon_audit('system', NULL, 'referral.qualified', 'referral', v_ref.id::text, NULL,
    jsonb_build_object('submission_id', v_sub.id, 'reward_uzs', v_amount, 'rule', v_rule));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_on_listing_approved(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_on_listing_approved(uuid) TO service_role;

-- 7. Rewards: cancelling a counted (approved, unpaid) registration reverses the balance ----
CREATE OR REPLACE FUNCTION public.mon_referral_decide_reward(
  p_reward_id  uuid,
  p_action     text,
  p_note       text,
  p_payout_ref text,
  p_actor_id   text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_reward  public.referral_rewards%ROWTYPE;
  v_balance bigint;
  v_new     text;
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  SELECT * INTO v_reward FROM public.referral_rewards WHERE id = p_reward_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('referral_balance:' || v_reward.account_id::text, 0));
  SELECT l.balance_after_uzs INTO v_balance FROM public.referral_ledger l
  WHERE l.account_id = v_reward.account_id ORDER BY l.id DESC LIMIT 1;
  v_balance := coalesce(v_balance, 0);

  IF p_action = 'approve' THEN
    IF v_reward.status <> 'pending' THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    v_new := 'approved';
    UPDATE public.referral_rewards
    SET status = v_new, decided_by = p_actor_id, decided_at = now(), decision_note = nullif(btrim(coalesce(p_note, '')), '')
    WHERE id = v_reward.id;
    INSERT INTO public.referral_ledger (account_id, reward_id, entry_type, amount_uzs, balance_after_uzs, actor_id, note)
    VALUES (v_reward.account_id, v_reward.id, 'reward_approved', v_reward.amount_uzs, v_balance + v_reward.amount_uzs,
            p_actor_id, nullif(btrim(coalesce(p_note, '')), ''));
  ELSIF p_action = 'reject' THEN
    IF v_reward.status NOT IN ('pending', 'approved') THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF coalesce(btrim(p_note), '') = '' THEN
      RAISE EXCEPTION 'MON:reason_required';
    END IF;
    IF v_reward.status = 'approved' THEN
      IF v_balance < v_reward.amount_uzs THEN
        RAISE EXCEPTION 'MON:invalid_state';
      END IF;
      INSERT INTO public.referral_ledger (account_id, reward_id, entry_type, amount_uzs, balance_after_uzs, actor_id, note)
      VALUES (v_reward.account_id, v_reward.id, 'reversal', -v_reward.amount_uzs, v_balance - v_reward.amount_uzs,
              p_actor_id, btrim(p_note));
    END IF;
    v_new := 'rejected';
    UPDATE public.referral_rewards
    SET status = v_new, decided_by = p_actor_id, decided_at = now(), decision_note = btrim(p_note)
    WHERE id = v_reward.id;
    UPDATE public.referrals SET status = 'rejected', status_reason = 'admin: ' || left(btrim(p_note), 180)
    WHERE id = v_reward.referral_id;
  ELSIF p_action = 'pay' THEN
    IF v_reward.status <> 'approved' THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF coalesce(btrim(p_payout_ref), '') = '' THEN
      RAISE EXCEPTION 'MON:reference_required';
    END IF;
    IF v_balance < v_reward.amount_uzs THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    v_new := 'paid';
    UPDATE public.referral_rewards
    SET status = v_new, paid_by = p_actor_id, paid_at = now(), payout_ref = btrim(p_payout_ref)
    WHERE id = v_reward.id;
    INSERT INTO public.referral_ledger (account_id, reward_id, entry_type, amount_uzs, balance_after_uzs, actor_id, note)
    VALUES (v_reward.account_id, v_reward.id, 'payout', -v_reward.amount_uzs, v_balance - v_reward.amount_uzs,
            p_actor_id, btrim(p_payout_ref));
  ELSE
    RAISE EXCEPTION 'MON:invalid_action';
  END IF;

  PERFORM public.mon_audit('admin', p_actor_id, 'referral_reward.' || p_action, 'referral_reward', v_reward.id::text,
    jsonb_build_object('status', v_reward.status),
    jsonb_build_object('status', v_new, 'amount', v_reward.amount_uzs, 'payout_ref', nullif(btrim(coalesce(p_payout_ref, '')), '')),
    p_note);
  RETURN jsonb_build_object('reward_id', v_reward.id, 'status', v_new);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_decide_reward(uuid, text, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_decide_reward(uuid, text, text, text, text) TO service_role;

-- 8. Admin pays the whole balance of one customer (price × counted registrations) ---------
CREATE OR REPLACE FUNCTION public.mon_referral_pay_account(p_account_id uuid, p_payout_ref text, p_actor_id text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_reward  public.referral_rewards%ROWTYPE;
  v_balance bigint;
  v_count   integer := 0;
  v_total   bigint := 0;
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  IF coalesce(btrim(p_payout_ref), '') = '' THEN
    RAISE EXCEPTION 'MON:reference_required';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtextextended('referral_balance:' || p_account_id::text, 0));
  SELECT l.balance_after_uzs INTO v_balance FROM public.referral_ledger l
  WHERE l.account_id = p_account_id ORDER BY l.id DESC LIMIT 1;
  v_balance := coalesce(v_balance, 0);

  FOR v_reward IN
    SELECT * FROM public.referral_rewards
    WHERE account_id = p_account_id AND status = 'approved'
    ORDER BY created_at
    FOR UPDATE
  LOOP
    IF v_balance < v_reward.amount_uzs THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    v_balance := v_balance - v_reward.amount_uzs;
    UPDATE public.referral_rewards
    SET status = 'paid', paid_by = p_actor_id, paid_at = now(), payout_ref = btrim(p_payout_ref)
    WHERE id = v_reward.id;
    INSERT INTO public.referral_ledger (account_id, reward_id, entry_type, amount_uzs, balance_after_uzs, actor_id, note)
    VALUES (p_account_id, v_reward.id, 'payout', -v_reward.amount_uzs, v_balance, p_actor_id, btrim(p_payout_ref));
    v_count := v_count + 1;
    v_total := v_total + v_reward.amount_uzs;
  END LOOP;

  IF v_count = 0 THEN
    RAISE EXCEPTION 'MON:invalid_state';
  END IF;

  PERFORM public.mon_audit('admin', p_actor_id, 'referral.payout', 'customer_account', p_account_id::text, NULL,
    jsonb_build_object('rewards', v_count, 'amount', v_total, 'payout_ref', btrim(p_payout_ref)));
  RETURN jsonb_build_object('paid_rewards', v_count, 'paid_uzs', v_total, 'balance_uzs', v_balance);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_pay_account(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_pay_account(uuid, text, text) TO service_role;
