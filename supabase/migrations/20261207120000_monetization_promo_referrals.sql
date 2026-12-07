-- ==============================================================================
-- ANGREN ESTATE — Promo codes on simple pricing + referral programme
-- Requires: 20261205120000_simple_listing_pricing, 20261205130000_simple_pricing_hardening,
--           20261206120000_free_listing_no_30day_cap.
--
-- Additive and forward-compatible:
--   * no table, column or row is dropped or rewritten;
--   * mon_price_listing and mon_submit_listing_simple are NOT changed (the code that is
--     live before this migration keeps working); the promo-aware engine is a new pair
--     mon_price_listing_v2 / mon_submit_listing_v2 that calls the unchanged engine;
--   * mon_create_listing_order is replaced with a version that also reads the discount
--     from the price snapshot (old snapshots have no discount and price exactly as before);
--   * constraints are only relaxed (new allowed values), never tightened.
--
-- Business rules:
--   Promo codes
--     * percent / fixed amount / free ("free" = the applicable part costs 0);
--     * services: "listing" (base listing price) and/or "sticker" (selected stickers,
--       optionally only the sticker codes listed in promo_codes.sticker_types);
--     * validity dates, minimum order (subtotal before discount), max discount,
--       global limit (max_uses) and per-account limit (per_account_limit);
--     * validated only in the database; the promo row is locked while an application
--       is created, so parallel requests cannot exceed a limit;
--     * one code per application; the use is reserved on submission, consumed when the
--       order is paid or the free application is approved, released when the
--       application is rejected or cancelled.
--   Referrals
--     * each customer account gets one permanent referral code;
--     * an invited account is attached once, only while it is new (attach window) and
--       has no applications; self / circular / same-phone referrals are refused;
--     * opening a link or registering earns nothing. The qualifying event is the
--       invited account's listing being APPROVED by moderation (optionally: only a paid
--       listing with a minimum amount), with a Telegram-verified phone that differs from
--       the referrer's and has never qualified another referral;
--     * one reward per referral (unique), created "pending"; an admin approves (credited
--       to the balance) or rejects, and marks it paid with a payout reference;
--     * balance movements are written to an append-only ledger under a per-account lock.
-- ==============================================================================

-- 1. Settings defaults (single source of truth; stored admin values override) ---------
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
           'referral_qualify', 'approved_listing',
           'referral_min_paid_uzs', 0,
           'referral_attach_window_days', 7
         )
         || coalesce((SELECT CASE WHEN jsonb_typeof(s.value) = 'object' THEN s.value END
                      FROM public.app_settings s WHERE s.key = 'monetization_settings'), '{}'::jsonb);
$$;

REVOKE EXECUTE ON FUNCTION public.mon_settings() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_settings() TO service_role;

-- 2. Promo codes: "free" type, any catalog sticker, application-level redemptions -------
ALTER TABLE public.promo_codes DROP CONSTRAINT IF EXISTS promo_codes_discount_type_check;
ALTER TABLE public.promo_codes ADD CONSTRAINT promo_codes_discount_type_check
  CHECK (discount_type IN ('percent', 'fixed', 'fixed_amount', 'free'));

-- Sticker codes come from the admin catalog now (validated by the admin API and the engine).
ALTER TABLE public.promo_codes DROP CONSTRAINT IF EXISTS promo_codes_sticker_types_check;
ALTER TABLE public.promo_codes ADD CONSTRAINT promo_codes_sticker_types_check
  CHECK (sticker_types IS NULL OR cardinality(sticker_types) <= 50);

-- A free (0 so'm) application has no order, so a redemption can belong to an application.
ALTER TABLE public.promo_redemptions ALTER COLUMN order_id DROP NOT NULL;
ALTER TABLE public.promo_redemptions
  ADD COLUMN IF NOT EXISTS submission_id uuid REFERENCES public.listing_submissions (id) ON DELETE RESTRICT;
ALTER TABLE public.promo_redemptions DROP CONSTRAINT IF EXISTS chk_promo_redemption_target;
ALTER TABLE public.promo_redemptions ADD CONSTRAINT chk_promo_redemption_target
  CHECK (order_id IS NOT NULL OR submission_id IS NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS uq_promo_redemptions_submission
  ON public.promo_redemptions (submission_id) WHERE submission_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_promo_redemptions_account_state
  ON public.promo_redemptions (account_id, promo_code_id, state);

-- An application can be free because a promo code covers the whole amount.
ALTER TABLE public.listing_submissions DROP CONSTRAINT IF EXISTS listing_submissions_free_reason_check;
ALTER TABLE public.listing_submissions ADD CONSTRAINT listing_submissions_free_reason_check
  CHECK (free_reason IN ('first_listing', 'payments_disabled', 'promo_code'));

-- 3. Pricing engine with promo code (wraps the unchanged mon_price_listing) -------------
CREATE OR REPLACE FUNCTION public.mon_price_listing_v2(
  p_account_id    uuid,
  p_contact_phone text,
  p_sticker_codes text[],
  p_lock          boolean DEFAULT false,
  p_promo_code    text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_settings   jsonb := public.mon_settings();
  v_price      jsonb;
  v_code       text := upper(btrim(coalesce(p_promo_code, '')));
  v_promo      public.promo_codes%ROWTYPE;
  v_err        text;
  v_base       bigint;
  v_subtotal   bigint;
  v_applicable bigint := 0;
  v_discount   bigint := 0;
  v_used       integer;
  v_line       jsonb;
BEGIN
  v_price := public.mon_price_listing(p_account_id, p_contact_phone, p_sticker_codes, p_lock);
  IF NOT coalesce((v_price ->> 'enabled')::boolean, false) THEN
    RETURN v_price;
  END IF;

  v_base := coalesce((v_price ->> 'base_uzs')::bigint, 0);
  v_subtotal := coalesce((v_price ->> 'total_uzs')::bigint, 0);

  IF v_code <> '' THEN
    IF NOT coalesce((v_settings ->> 'promo_codes_enabled')::boolean, true) THEN
      v_err := 'invalid';
    ELSIF v_code !~ '^[A-Z0-9_-]{3,32}$' THEN
      v_err := 'invalid';
    ELSE
      IF p_lock THEN
        -- Serialises every application that uses this code: limits cannot be exceeded in parallel.
        SELECT * INTO v_promo FROM public.promo_codes WHERE code = v_code FOR UPDATE;
      ELSE
        SELECT * INTO v_promo FROM public.promo_codes WHERE code = v_code;
      END IF;

      IF NOT FOUND OR NOT v_promo.is_active THEN
        v_err := 'invalid';
      ELSIF v_promo.starts_at IS NOT NULL AND now() < v_promo.starts_at THEN
        v_err := 'not_started';
      ELSIF v_promo.ends_at IS NOT NULL AND now() >= v_promo.ends_at THEN
        v_err := 'expired';
      ELSE
        IF 'listing' = ANY (v_promo.services) THEN
          v_applicable := v_applicable + v_base;
        END IF;
        IF 'sticker' = ANY (v_promo.services) THEN
          FOR v_line IN SELECT * FROM jsonb_array_elements(coalesce(v_price -> 'stickers', '[]'::jsonb)) LOOP
            IF v_promo.sticker_types IS NULL OR cardinality(v_promo.sticker_types) = 0
               OR (v_line ->> 'code') = ANY (v_promo.sticker_types) THEN
              v_applicable := v_applicable + coalesce((v_line ->> 'price_uzs')::bigint, 0);
            END IF;
          END LOOP;
        END IF;

        IF v_applicable <= 0 THEN
          v_err := 'not_applicable';
        ELSIF v_subtotal < v_promo.min_order_uzs THEN
          v_err := 'min_order';
        ELSE
          IF v_promo.max_uses IS NOT NULL THEN
            SELECT count(*) INTO v_used FROM public.promo_redemptions r
            WHERE r.promo_code_id = v_promo.id AND r.state IN ('reserved', 'consumed');
            IF v_used >= v_promo.max_uses THEN
              v_err := 'limit_reached';
            END IF;
          END IF;
          IF v_err IS NULL AND p_account_id IS NOT NULL THEN
            SELECT count(*) INTO v_used FROM public.promo_redemptions r
            WHERE r.promo_code_id = v_promo.id AND r.account_id = p_account_id AND r.state IN ('reserved', 'consumed');
            IF v_used >= v_promo.per_account_limit THEN
              v_err := 'already_used';
            END IF;
          END IF;
          IF v_err IS NULL THEN
            v_discount := CASE v_promo.discount_type
                            WHEN 'percent' THEN (v_applicable * v_promo.discount_value) / 100
                            WHEN 'free' THEN v_applicable
                            ELSE least(v_promo.discount_value, v_applicable)
                          END;
            IF v_promo.max_discount_uzs IS NOT NULL THEN
              v_discount := least(v_discount, v_promo.max_discount_uzs);
            END IF;
            v_discount := greatest(least(v_discount, v_subtotal), 0);
            IF v_discount <= 0 THEN
              v_err := 'not_applicable';
              v_discount := 0;
            END IF;
          END IF;
        END IF;
      END IF;
    END IF;
  END IF;

  RETURN v_price || jsonb_build_object(
    'subtotal_uzs', v_subtotal,
    'discount_uzs', v_discount,
    'total_uzs', v_subtotal - v_discount,
    'promo', CASE WHEN v_discount > 0 THEN jsonb_build_object(
               'id', v_promo.id, 'code', v_promo.code, 'discount_type', v_promo.discount_type,
               'discount_value', v_promo.discount_value, 'services', to_jsonb(v_promo.services),
               'discount_uzs', v_discount) END,
    'promo_code', nullif(v_code, ''),
    'promo_error', v_err
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_price_listing_v2(uuid, text, text[], boolean, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_price_listing_v2(uuid, text, text[], boolean, text) TO service_role;

-- 4. Payment order from the snapshot, now with the promo discount -----------------------
--    Snapshots written before this migration have no subtotal/discount: same result as before.
CREATE OR REPLACE FUNCTION public.mon_create_listing_order(p_submission_id uuid)
RETURNS public.payment_orders
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_sub      public.listing_submissions%ROWTYPE;
  v_snap     jsonb;
  v_total    bigint;
  v_subtotal bigint;
  v_discount bigint;
  v_promo_id uuid;
  v_method   public.payment_methods%ROWTYPE;
  v_order    public.payment_orders%ROWTYPE;
  v_item_id  uuid;
  v_line     jsonb;
  v_ttl      integer := greatest(coalesce((public.mon_settings() ->> 'order_ttl_minutes')::integer, 2880), 5);
BEGIN
  SELECT * INTO v_sub FROM public.listing_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND OR v_sub.price_snapshot IS NULL THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  v_snap := v_sub.price_snapshot;
  v_total := (v_snap ->> 'total_uzs')::bigint;
  v_subtotal := coalesce((v_snap ->> 'subtotal_uzs')::bigint, v_total);
  v_discount := coalesce((v_snap ->> 'discount_uzs')::bigint, 0);
  IF v_total IS NULL OR v_total <= 0 OR v_subtotal - v_discount <> v_total OR v_discount < 0 THEN
    RAISE EXCEPTION 'MON:invalid_state';
  END IF;
  IF v_discount > 0 THEN
    v_promo_id := nullif(v_snap -> 'promo' ->> 'id', '')::uuid;
  END IF;

  -- A paid order needs payment details the admin has switched on.
  SELECT * INTO v_method FROM public.payment_methods WHERE is_active AND kind = 'manual_card';
  IF NOT FOUND OR NOT v_method.accepting THEN
    RAISE EXCEPTION 'MON:payments_closed';
  END IF;

  INSERT INTO public.payment_orders
    (account_id, service, order_kind, submission_id, plan_snapshot, base_amount_uzs, discount_uzs, final_amount_uzs,
     promo_code_id, discount_source, expires_at, payment_method_id, payment_snapshot)
  VALUES
    (v_sub.account_id, 'listing', 'single', v_sub.id, v_snap, v_subtotal, v_discount, v_total,
     v_promo_id, CASE WHEN v_discount > 0 THEN 'promo_code' END,
     now() + make_interval(mins => v_ttl), v_method.id,
     jsonb_build_object('payment_method_id', v_method.id, 'card_number', v_method.card_number,
                        'holder_name', v_method.holder_name, 'bank_name', v_method.bank_name,
                        'instructions', v_method.instructions, 'captured_at', now()))
  RETURNING * INTO v_order;

  INSERT INTO public.payment_order_items
    (order_id, item_type, unit_price_uzs, line_total_uzs, plan_snapshot, activation_status)
  VALUES
    (v_order.id, 'listing', (v_snap ->> 'base_uzs')::bigint, (v_snap ->> 'base_uzs')::bigint,
     jsonb_build_object('code', v_snap ->> 'base_code', 'label_uz', v_snap ->> 'base_label_uz',
                        'label_ru', v_snap ->> 'base_label_ru', 'free_reason', v_snap ->> 'free_reason'),
     'pending_payment');

  FOR v_line IN SELECT * FROM jsonb_array_elements(coalesce(v_snap -> 'stickers', '[]'::jsonb)) LOOP
    INSERT INTO public.payment_order_items
      (order_id, item_type, sticker_type, unit_price_uzs, line_total_uzs, plan_snapshot, activation_status)
    VALUES
      (v_order.id, 'listing_sticker', v_line ->> 'code', (v_line ->> 'price_uzs')::bigint, (v_line ->> 'price_uzs')::bigint,
       jsonb_build_object('code', v_line ->> 'code', 'label_uz', v_line ->> 'label_uz', 'label_ru', v_line ->> 'label_ru'),
       'pending_payment')
    RETURNING id INTO v_item_id;
    UPDATE public.listing_stickers
    SET order_id = v_order.id, order_item_id = v_item_id, updated_at = now()
    WHERE submission_id = v_sub.id AND sticker_code = v_line ->> 'code';
  END LOOP;

  PERFORM public.mon_audit('customer', v_sub.account_id::text, 'order.created', 'payment_order', v_order.id::text, NULL,
    jsonb_build_object('service', 'listing', 'submission_id', v_sub.id, 'base', v_snap ->> 'base_uzs',
                       'stickers', v_snap -> 'stickers', 'subtotal', v_subtotal, 'discount', v_discount,
                       'promo_code', v_snap -> 'promo' ->> 'code', 'final', v_total,
                       'card_last4', right(v_method.card_number, 4)));
  RETURN v_order;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_create_listing_order(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_create_listing_order(uuid) TO service_role;

-- 5. Submit an application with an optional promo code (all platforms) -----------------
CREATE OR REPLACE FUNCTION public.mon_submit_listing_v2(
  p_account_id        uuid,
  p_identity_id       uuid,
  p_channel           text,
  p_contact_name      text,
  p_contact_phone     text,
  p_phone_verified    boolean,
  p_preferred_channel text,
  p_payload           jsonb,
  p_photos            text[],
  p_sticker_codes     text[],
  p_promo_code        text,
  p_idempotency_key   text,
  p_ip_hash           text
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_account  public.customer_accounts%ROWTYPE;
  v_existing public.listing_submissions%ROWTYPE;
  v_sub      public.listing_submissions%ROWTYPE;
  v_order    public.payment_orders%ROWTYPE;
  v_price    jsonb;
  v_total    bigint;
  v_discount bigint;
  v_line     jsonb;
  v_flags    jsonb := '{}'::jsonb;
  v_reason   text;
BEGIN
  -- One request at a time per account: two parallel requests cannot both take a free right.
  SELECT * INTO v_account FROM public.customer_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:account_not_found';
  END IF;
  IF v_account.status <> 'active' THEN
    RAISE EXCEPTION 'MON:account_blocked';
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO v_existing FROM public.listing_submissions
    WHERE account_id = p_account_id AND idempotency_key = p_idempotency_key;
    IF FOUND THEN
      RETURN jsonb_build_object(
        'submission_id', v_existing.id, 'billing', v_existing.billing, 'free_reason', v_existing.free_reason,
        'moderation_status', v_existing.moderation_status, 'idempotent', true,
        'total_uzs', (v_existing.price_snapshot ->> 'total_uzs')::bigint, 'price', v_existing.price_snapshot,
        'order_id', (SELECT o.id FROM public.payment_orders o WHERE o.submission_id = v_existing.id
                     ORDER BY o.created_at DESC LIMIT 1));
    END IF;
  END IF;

  v_price := public.mon_price_listing_v2(p_account_id, p_contact_phone, p_sticker_codes, true, p_promo_code);
  IF NOT coalesce((v_price ->> 'enabled')::boolean, false) THEN
    RAISE EXCEPTION 'MON:monetization_disabled';
  END IF;
  -- A code the customer typed must apply; otherwise nothing is saved (no silent full price).
  IF v_price ->> 'promo_error' IS NOT NULL THEN
    RAISE EXCEPTION 'MON:promo_%', v_price ->> 'promo_error';
  END IF;
  v_total := (v_price ->> 'total_uzs')::bigint;
  v_discount := coalesce((v_price ->> 'discount_uzs')::bigint, 0);
  IF coalesce((v_price ->> 'phone_conflict')::boolean, false) THEN
    v_flags := v_flags || jsonb_build_object('phone_conflict', true);
  END IF;
  v_reason := CASE
                WHEN v_price ->> 'free_reason' IS NOT NULL THEN v_price ->> 'free_reason'
                WHEN v_total = 0 AND v_discount > 0 THEN 'promo_code'
              END;

  INSERT INTO public.listing_submissions
    (account_id, identity_id, channel, contact_name, contact_phone, phone_verified, preferred_channel,
     payload, photos, billing, free_reason, moderation_status, flags, idempotency_key, ip_hash, submitted_at,
     listing_tier, sticker_codes, price_snapshot)
  VALUES
    (p_account_id, p_identity_id, coalesce(p_channel, 'web'), btrim(p_contact_name), p_contact_phone,
     coalesce(p_phone_verified, false), coalesce(p_preferred_channel, 'phone'),
     coalesce(p_payload, '{}'::jsonb), coalesce(p_photos, '{}'),
     CASE WHEN v_total > 0 THEN 'paid' ELSE 'free' END,
     v_reason,
     CASE WHEN v_total > 0 THEN 'AWAITING_PAYMENT' ELSE 'PENDING_REVIEW' END,
     v_flags, p_idempotency_key, p_ip_hash,
     CASE WHEN v_total > 0 THEN NULL ELSE now() END,
     'standard',
     ARRAY(SELECT e.v ->> 'code' FROM jsonb_array_elements(v_price -> 'stickers') AS e(v)),
     v_price)
  RETURNING * INTO v_sub;

  -- The free right is only RESERVED here; it is consumed when the listing is approved.
  IF v_price ->> 'free_reason' = 'first_listing' THEN
    INSERT INTO public.free_listing_claims (account_id, submission_id, phone_e164, phone_verified, state)
    VALUES (p_account_id, v_sub.id, p_contact_phone, coalesce(p_phone_verified, false), 'reserved');
    PERFORM public.mon_audit('customer', p_account_id::text, 'free_claim.reserved', 'listing_submission', v_sub.id::text);
  END IF;

  -- The promo use is reserved for this application (limits count it from now on).
  IF v_discount > 0 THEN
    INSERT INTO public.promo_redemptions (promo_code_id, submission_id, account_id, discount_uzs, state)
    VALUES ((v_price -> 'promo' ->> 'id')::uuid, v_sub.id, p_account_id, v_discount, 'reserved');
    PERFORM public.mon_audit('customer', p_account_id::text, 'promo.reserved', 'promo_code', v_price -> 'promo' ->> 'id',
      NULL, jsonb_build_object('submission_id', v_sub.id, 'code', v_price -> 'promo' ->> 'code', 'discount', v_discount));
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_price -> 'stickers') LOOP
    INSERT INTO public.listing_stickers (submission_id, account_id, sticker_code, label_uz, label_ru, price_uzs, source, status)
    VALUES (v_sub.id, p_account_id, v_line ->> 'code', v_line ->> 'label_uz', v_line ->> 'label_ru',
            (v_line ->> 'price_uzs')::bigint, 'order', 'pending');
  END LOOP;

  PERFORM public.mon_audit('customer', p_account_id::text, 'submission.created', 'listing_submission', v_sub.id::text,
    NULL, jsonb_build_object('billing', v_sub.billing, 'status', v_sub.moderation_status, 'total', v_total,
                             'base', v_price ->> 'base_uzs', 'stickers', v_sub.sticker_codes,
                             'discount', v_discount, 'promo_code', v_price -> 'promo' ->> 'code', 'flags', v_flags),
    NULL, p_ip_hash);

  -- Paid: one order with line items (fails, and nothing is saved, if no card is switched on).
  IF v_total > 0 THEN
    v_order := public.mon_create_listing_order(v_sub.id);
  END IF;

  RETURN jsonb_build_object(
    'submission_id', v_sub.id, 'billing', v_sub.billing, 'free_reason', v_sub.free_reason,
    'moderation_status', v_sub.moderation_status, 'idempotent', false,
    'total_uzs', v_total, 'discount_uzs', v_discount, 'price', v_price, 'order_id', v_order.id,
    'phone_conflict', coalesce((v_price ->> 'phone_conflict')::boolean, false));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_submit_listing_v2(uuid, uuid, text, text, text, boolean, text, jsonb, text[], text[], text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_submit_listing_v2(uuid, uuid, text, text, text, boolean, text, jsonb, text[], text[], text, text, text) TO service_role;

-- 6. Referral tables -------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.referral_codes (
  account_id uuid PRIMARY KEY REFERENCES public.customer_accounts (id) ON DELETE RESTRICT,
  code       text NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9]{6,12}$'),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.referrals (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_account_id      uuid NOT NULL REFERENCES public.customer_accounts (id) ON DELETE RESTRICT,
  referred_account_id      uuid NOT NULL UNIQUE REFERENCES public.customer_accounts (id) ON DELETE RESTRICT,
  code                     text NOT NULL,
  channel                  text NOT NULL DEFAULT 'web' CHECK (channel IN ('web', 'telegram', 'bot')),
  status                   text NOT NULL DEFAULT 'registered' CHECK (status IN ('registered', 'qualified', 'rejected')),
  status_reason            text,
  qualifying_submission_id uuid REFERENCES public.listing_submissions (id) ON DELETE RESTRICT,
  ip_hash                  text,
  created_at               timestamptz NOT NULL DEFAULT now(),
  qualified_at             timestamptz,
  updated_at               timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_referral_not_self CHECK (referrer_account_id <> referred_account_id)
);
CREATE INDEX IF NOT EXISTS idx_referrals_referrer ON public.referrals (referrer_account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referrals_status ON public.referrals (status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_referrals_submission ON public.referrals (qualifying_submission_id) WHERE qualifying_submission_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.referral_rewards (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  referral_id   uuid NOT NULL UNIQUE REFERENCES public.referrals (id) ON DELETE RESTRICT,
  account_id    uuid NOT NULL REFERENCES public.customer_accounts (id) ON DELETE RESTRICT,
  amount_uzs    bigint NOT NULL CHECK (amount_uzs > 0 AND amount_uzs <= 100000000),
  status        text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'paid')),
  rule_snapshot jsonb NOT NULL DEFAULT '{}'::jsonb,
  decided_by    text,
  decided_at    timestamptz,
  decision_note text,
  paid_by       text,
  paid_at       timestamptz,
  payout_ref    text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chk_referral_reward_paid CHECK (status <> 'paid' OR (paid_at IS NOT NULL AND coalesce(btrim(payout_ref), '') <> ''))
);
CREATE INDEX IF NOT EXISTS idx_referral_rewards_account ON public.referral_rewards (account_id, status);
CREATE INDEX IF NOT EXISTS idx_referral_rewards_status ON public.referral_rewards (status, created_at DESC);

-- Append-only balance ledger: + when a reward is approved, − when it is paid out.
CREATE TABLE IF NOT EXISTS public.referral_ledger (
  id                bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id        uuid NOT NULL REFERENCES public.customer_accounts (id) ON DELETE RESTRICT,
  reward_id         uuid NOT NULL REFERENCES public.referral_rewards (id) ON DELETE RESTRICT,
  entry_type        text NOT NULL CHECK (entry_type IN ('reward_approved', 'payout')),
  amount_uzs        bigint NOT NULL CHECK (amount_uzs <> 0),
  balance_after_uzs bigint NOT NULL CHECK (balance_after_uzs >= 0),
  actor_id          text,
  note              text,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT uq_referral_ledger_reward_entry UNIQUE (reward_id, entry_type)
);
CREATE INDEX IF NOT EXISTS idx_referral_ledger_account ON public.referral_ledger (account_id, id DESC);

-- A /start ref_<code> in the bot before the visitor has an account (attached after contact share).
CREATE TABLE IF NOT EXISTS public.referral_pending_telegram (
  telegram_user_id bigint PRIMARY KEY CHECK (telegram_user_id > 0),
  code             text NOT NULL CHECK (code ~ '^[A-Z0-9]{6,12}$'),
  created_at       timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_referrals_updated_at ON public.referrals;
CREATE TRIGGER trg_referrals_updated_at BEFORE UPDATE ON public.referrals
  FOR EACH ROW EXECUTE FUNCTION public.mon_set_updated_at();
DROP TRIGGER IF EXISTS trg_referral_rewards_updated_at ON public.referral_rewards;
CREATE TRIGGER trg_referral_rewards_updated_at BEFORE UPDATE ON public.referral_rewards
  FOR EACH ROW EXECUTE FUNCTION public.mon_set_updated_at();
DROP TRIGGER IF EXISTS trg_referral_ledger_append_only ON public.referral_ledger;
CREATE TRIGGER trg_referral_ledger_append_only BEFORE UPDATE OR DELETE ON public.referral_ledger
  FOR EACH ROW EXECUTE FUNCTION public.mon_audit_append_only();
DROP TRIGGER IF EXISTS trg_referral_ledger_no_truncate ON public.referral_ledger;
CREATE TRIGGER trg_referral_ledger_no_truncate BEFORE TRUNCATE ON public.referral_ledger
  FOR EACH STATEMENT EXECUTE FUNCTION public.mon_audit_append_only();

ALTER TABLE public.referral_codes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referrals ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_rewards ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.referral_pending_telegram ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.referral_codes, public.referrals, public.referral_rewards, public.referral_ledger,
  public.referral_pending_telegram FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.referral_codes TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.referrals TO service_role;
GRANT SELECT, INSERT, UPDATE ON public.referral_rewards TO service_role;
GRANT SELECT, INSERT ON public.referral_ledger TO service_role;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.referral_pending_telegram TO service_role;

-- 7. Referral functions -----------------------------------------------------------------
-- The account's permanent referral code (created on first request).
CREATE OR REPLACE FUNCTION public.mon_referral_code(p_account_id uuid)
RETURNS text
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_code text;
  i      integer;
BEGIN
  SELECT code INTO v_code FROM public.referral_codes WHERE account_id = p_account_id;
  IF FOUND THEN
    RETURN v_code;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.customer_accounts WHERE id = p_account_id) THEN
    RAISE EXCEPTION 'MON:account_not_found';
  END IF;
  FOR i IN 1..8 LOOP
    v_code := upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));
    INSERT INTO public.referral_codes (account_id, code) VALUES (p_account_id, v_code)
    ON CONFLICT DO NOTHING;
    SELECT code INTO v_code FROM public.referral_codes WHERE account_id = p_account_id;
    IF FOUND THEN
      RETURN v_code;
    END IF;
  END LOOP;
  RAISE EXCEPTION 'MON:internal';
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_code(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_code(uuid) TO service_role;

-- Attach a new account to the referrer behind p_code. Refusals are answers, not errors:
-- the client forgets the stored code either way. Nothing is credited here.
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

  SELECT * INTO v_rc FROM public.referral_codes WHERE code = v_code;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'invalid_code');
  END IF;
  IF v_rc.account_id = p_account_id THEN
    RETURN jsonb_build_object('status', 'not_eligible', 'reason', 'self_referral');
  END IF;

  SELECT * INTO v_existing FROM public.referrals WHERE referred_account_id = p_account_id;
  IF FOUND THEN
    RETURN jsonb_build_object('status', CASE WHEN v_existing.referrer_account_id = v_rc.account_id THEN 'attached' ELSE 'not_eligible' END,
                              'reason', 'already_referred', 'referral_id', v_existing.id);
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
  -- The same person with a second account: any shared phone number refuses the referral.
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
  RETURN jsonb_build_object('status', 'attached', 'referral_id', v_id);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_attach(uuid, text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_attach(uuid, text, text, text) TO service_role;

-- Bot: remember /start ref_<code> until the visitor shares the contact (an account exists then).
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
  IF NOT EXISTS (SELECT 1 FROM public.referral_codes WHERE code = v_code) THEN
    RETURN false;
  END IF;
  INSERT INTO public.referral_pending_telegram (telegram_user_id, code) VALUES (p_telegram_user_id, v_code)
  ON CONFLICT (telegram_user_id) DO NOTHING;
  RETURN true;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_capture_telegram(bigint, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_capture_telegram(bigint, text) TO service_role;

CREATE OR REPLACE FUNCTION public.mon_referral_attach_pending_telegram(p_telegram_user_id bigint, p_account_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_code text;
BEGIN
  DELETE FROM public.referral_pending_telegram WHERE telegram_user_id = p_telegram_user_id
  RETURNING code INTO v_code;
  IF v_code IS NULL THEN
    RETURN jsonb_build_object('status', 'none');
  END IF;
  RETURN public.mon_referral_attach(p_account_id, v_code, 'bot', NULL);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_referral_attach_pending_telegram(bigint, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_referral_attach_pending_telegram(bigint, uuid) TO service_role;

-- Qualifying event: the invited account's listing is approved by moderation.
CREATE OR REPLACE FUNCTION public.mon_referral_on_listing_approved(p_submission_id uuid)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_settings jsonb := public.mon_settings();
  v_rule     text := coalesce(v_settings ->> 'referral_qualify', 'approved_listing');
  v_min      bigint := greatest(coalesce((v_settings ->> 'referral_min_paid_uzs')::bigint, 0), 0);
  v_amount   bigint := greatest(coalesce((v_settings ->> 'referral_reward_uzs')::bigint, 0), 0);
  v_sub      public.listing_submissions%ROWTYPE;
  v_ref      public.referrals%ROWTYPE;
  v_paid     bigint;
  v_phone    text;
  v_reject   text;
BEGIN
  IF NOT coalesce((v_settings ->> 'referral_enabled')::boolean, false) THEN
    RETURN;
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
      RETURN; -- not qualifying (yet): a later paid listing may qualify
    END IF;
  END IF;

  SELECT i.phone_e164 INTO v_phone FROM public.customer_identities i
  WHERE i.account_id = v_sub.account_id AND i.provider = 'telegram' AND i.phone_verified AND i.phone_e164 IS NOT NULL
  ORDER BY i.updated_at DESC LIMIT 1;
  IF v_phone IS NULL THEN
    RETURN; -- no Telegram-verified phone: not a qualifying (real) customer yet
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

-- Admin: approve / reject a pending reward, or mark an approved reward as paid out.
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

  -- Every balance change of one account is serialised.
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
    IF v_reward.status <> 'pending' THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF coalesce(btrim(p_note), '') = '' THEN
      RAISE EXCEPTION 'MON:reason_required';
    END IF;
    v_new := 'rejected';
    UPDATE public.referral_rewards
    SET status = v_new, decided_by = p_actor_id, decided_at = now(), decision_note = btrim(p_note)
    WHERE id = v_reward.id;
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

-- 8. Lifecycle triggers (promo use and referral qualification follow the application) ---
CREATE OR REPLACE FUNCTION public.trg_listing_submission_promo_referral()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.moderation_status IS NOT DISTINCT FROM OLD.moderation_status THEN
    RETURN NEW;
  END IF;
  IF NEW.moderation_status = 'APPROVED' THEN
    UPDATE public.promo_redemptions SET state = 'consumed', settled_at = now()
    WHERE submission_id = NEW.id AND state = 'reserved';
    PERFORM public.mon_referral_on_listing_approved(NEW.id);
  ELSIF NEW.moderation_status IN ('REJECTED', 'CANCELLED_BY_USER') THEN
    UPDATE public.promo_redemptions SET state = 'released', settled_at = now()
    WHERE submission_id = NEW.id AND state IN ('reserved', 'consumed');
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_listing_submission_promo_referral() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_listing_submission_promo_referral ON public.listing_submissions;
CREATE TRIGGER trg_listing_submission_promo_referral
  AFTER UPDATE OF moderation_status ON public.listing_submissions
  FOR EACH ROW EXECUTE FUNCTION public.trg_listing_submission_promo_referral();

CREATE OR REPLACE FUNCTION public.trg_payment_orders_promo_paid()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.status = 'PAID' AND OLD.status IS DISTINCT FROM 'PAID' AND NEW.submission_id IS NOT NULL THEN
    UPDATE public.promo_redemptions SET state = 'consumed', settled_at = now()
    WHERE submission_id = NEW.submission_id AND state = 'reserved';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_payment_orders_promo_paid() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_payment_orders_promo_paid ON public.payment_orders;
CREATE TRIGGER trg_payment_orders_promo_paid
  AFTER UPDATE OF status ON public.payment_orders
  FOR EACH ROW EXECUTE FUNCTION public.trg_payment_orders_promo_paid();
