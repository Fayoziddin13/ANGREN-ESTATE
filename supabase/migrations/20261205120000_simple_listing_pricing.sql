-- ==============================================================================
-- ANGREN ESTATE — Simple listing pricing (replaces Standard/Premium and daily stickers)
-- Requires: 20261129120000, 20261129121000, 20261129122000 (Phase 2 A-C).
-- Additive: no table is dropped, no historical row is deleted or rewritten.
--
-- Business rules (all prices are admin-managed data, nothing is hard-coded in the app):
--   * first listing of an account: tariff "first_listing" (0 UZS) — once per lifetime;
--   * every next listing: tariff "next_listing" (20 000 UZS);
--   * stickers TOP / ARZON / SROCHNO SOTILADI / VYGODNO: one-off price each (5 000 UZS),
--     several per listing, shown permanently while the listing is published;
--   * total = base + sum(stickers); total = 0 -> no order, no receipt, straight to moderation;
--   * total > 0 -> one payment order with line items and price + card snapshots;
--   * payment approval never publishes: the listing goes to admin moderation.
-- ==============================================================================

-- 1. Sticker catalog --------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.sticker_types (
  code           TEXT PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  label_uz       TEXT NOT NULL CHECK (length(btrim(label_uz)) BETWEEN 1 AND 60),
  label_ru       TEXT NOT NULL CHECK (length(btrim(label_ru)) BETWEEN 1 AND 60),
  description_uz TEXT CHECK (description_uz IS NULL OR length(description_uz) <= 300),
  description_ru TEXT CHECK (description_ru IS NULL OR length(description_ru) <= 300),
  price_uzs      BIGINT NOT NULL CHECK (price_uzs >= 0 AND price_uzs <= 100000000),
  is_active      BOOLEAN NOT NULL DEFAULT true,
  sort_order     INTEGER NOT NULL DEFAULT 0,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- New stickers. "top" keeps its meaning (TOP), so the existing code is reused.
INSERT INTO public.sticker_types (code, label_uz, label_ru, price_uzs, is_active, sort_order) VALUES
  ('top',              'TOP',              'TOP',              5000, true, 10),
  ('arzon',            'ARZON',            'ARZON',            5000, true, 20),
  ('srochno_sotiladi', 'SROCHNO SOTILADI', 'SROCHNO SOTILADI', 5000, true, 30),
  ('vygodno',          'VYGODNO',          'VYGODNO',          5000, true, 40)
ON CONFLICT (code) DO NOTHING;

-- Old codes are kept INACTIVE for history (orders/boosts that used them). They are NOT
-- mapped to the new names automatically: their meaning differs or is not confirmed.
INSERT INTO public.sticker_types (code, label_uz, label_ru, price_uzs, is_active, sort_order) VALUES
  ('tez_sotiladi',     'Tez sotiladi',     'Быстрая продажа',  0, false, 900),
  ('yaxshi_taklif',    'Yaxshi taklif',    'Выгодное предложение', 0, false, 910),
  ('narxi_tushirildi', 'Narxi tushirildi', 'Цена снижена',     0, false, 920)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.sticker_types ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.sticker_types FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.sticker_types TO service_role;

-- Sticker codes now reference the catalog instead of a fixed list (new stickers can be added).
ALTER TABLE public.pricing_plans DROP CONSTRAINT IF EXISTS pricing_plans_sticker_type_check;
ALTER TABLE public.pricing_plans DROP CONSTRAINT IF EXISTS pricing_plans_sticker_type_fkey;
ALTER TABLE public.pricing_plans
  ADD CONSTRAINT pricing_plans_sticker_type_fkey FOREIGN KEY (sticker_type) REFERENCES public.sticker_types(code) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE public.property_boosts DROP CONSTRAINT IF EXISTS property_boosts_sticker_type_check;
ALTER TABLE public.property_boosts DROP CONSTRAINT IF EXISTS property_boosts_sticker_type_fkey;
ALTER TABLE public.property_boosts
  ADD CONSTRAINT property_boosts_sticker_type_fkey FOREIGN KEY (sticker_type) REFERENCES public.sticker_types(code) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE public.payment_order_items DROP CONSTRAINT IF EXISTS payment_order_items_sticker_type_check;
ALTER TABLE public.payment_order_items DROP CONSTRAINT IF EXISTS payment_order_items_sticker_type_fkey;
ALTER TABLE public.payment_order_items
  ADD CONSTRAINT payment_order_items_sticker_type_fkey FOREIGN KEY (sticker_type) REFERENCES public.sticker_types(code) ON UPDATE RESTRICT ON DELETE RESTRICT;

ALTER TABLE public.payment_order_items DROP CONSTRAINT IF EXISTS payment_order_items_item_type_check;
ALTER TABLE public.payment_order_items ADD CONSTRAINT payment_order_items_item_type_check
  CHECK (item_type IN ('listing_tier', 'sticker', 'renewal', 'repost', 'listing', 'listing_sticker'));

-- 2. Listing tariffs ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.listing_tariffs (
  code       TEXT PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,31}$'),
  label_uz   TEXT NOT NULL CHECK (length(btrim(label_uz)) BETWEEN 1 AND 80),
  label_ru   TEXT NOT NULL CHECK (length(btrim(label_ru)) BETWEEN 1 AND 80),
  price_uzs  BIGINT NOT NULL CHECK (price_uzs >= 0 AND price_uzs <= 100000000),
  is_active  BOOLEAN NOT NULL DEFAULT true,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.listing_tariffs (code, label_uz, label_ru, price_uzs, is_active, sort_order) VALUES
  ('first_listing', 'Birinchi e’lon (1 martalik bepul)', 'Первое объявление (1 раз бесплатно)', 0, true, 10),
  ('next_listing',  'Keyingi e’lonlar',                  'Следующие объявления',               20000, true, 20)
ON CONFLICT (code) DO NOTHING;

ALTER TABLE public.listing_tariffs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_tariffs FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.listing_tariffs TO service_role;

-- The Standard / Premium / daily-sticker price list is retired (kept for history).
UPDATE public.pricing_plans SET is_active = false WHERE is_active;

-- 3. Snapshots ----------------------------------------------------------------------
-- What the customer chose and the prices at submission time (the order is built from it).
ALTER TABLE public.listing_submissions
  ADD COLUMN IF NOT EXISTS sticker_codes TEXT[] NOT NULL DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS price_snapshot JSONB;

-- Card details shown for this order at creation time (history; later card changes don't rewrite it).
ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS payment_snapshot JSONB;

-- 4. Stickers of a listing (permanent while published, each one stored separately) --------
CREATE TABLE IF NOT EXISTS public.listing_stickers (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  submission_id UUID REFERENCES public.listing_submissions(id) ON DELETE RESTRICT,
  account_id    UUID REFERENCES public.customer_accounts(id) ON DELETE SET NULL,
  property_id   VARCHAR REFERENCES public.properties(id) ON DELETE CASCADE,
  sticker_code  TEXT NOT NULL REFERENCES public.sticker_types(code) ON UPDATE RESTRICT ON DELETE RESTRICT,
  label_uz      TEXT NOT NULL,
  label_ru      TEXT NOT NULL,
  price_uzs     BIGINT NOT NULL DEFAULT 0 CHECK (price_uzs >= 0),
  source        TEXT NOT NULL DEFAULT 'order' CHECK (source IN ('order', 'admin')),
  order_id      UUID REFERENCES public.payment_orders(id) ON DELETE SET NULL,
  order_item_id UUID REFERENCES public.payment_order_items(id) ON DELETE SET NULL,
  status        TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'removed', 'cancelled')),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  activated_at  TIMESTAMPTZ,
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (submission_id IS NOT NULL OR property_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_listing_stickers_submission_code
  ON public.listing_stickers (submission_id, sticker_code) WHERE submission_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_listing_stickers_property_active
  ON public.listing_stickers (property_id) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS idx_listing_stickers_order_id ON public.listing_stickers (order_id) WHERE order_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_listing_stickers_order_item_id ON public.listing_stickers (order_item_id) WHERE order_item_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_listing_stickers_account_id ON public.listing_stickers (account_id) WHERE account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_listing_stickers_sticker_code ON public.listing_stickers (sticker_code);

ALTER TABLE public.listing_stickers ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_stickers FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE ON public.listing_stickers TO service_role;

-- 5. Pricing engine (the only place a listing price is computed) ----------------------
CREATE OR REPLACE FUNCTION public.mon_price_listing(
  p_account_id    UUID,
  p_contact_phone TEXT,
  p_sticker_codes TEXT[],
  p_lock          BOOLEAN DEFAULT false
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_settings  JSONB := public.mon_settings();
  v_limit     INTEGER := coalesce((v_settings ->> 'free_listing_limit')::integer, 1);
  v_per30     INTEGER := coalesce((v_settings ->> 'free_submissions_per_30_days')::integer, 3);
  v_codes     TEXT[] := coalesce(p_sticker_codes, '{}'::text[]);
  v_first     public.listing_tariffs%ROWTYPE;
  v_next      public.listing_tariffs%ROWTYPE;
  v_st        public.sticker_types%ROWTYPE;
  v_stickers  JSONB := '[]'::jsonb;
  v_st_total  BIGINT := 0;
  v_found     INTEGER := 0;
  v_live      INTEGER := 0;
  v_recent    INTEGER := 0;
  v_conflict  BOOLEAN := false;
  v_reason    TEXT;
  v_base      BIGINT;
  v_base_code TEXT;
  v_base_uz   TEXT;
  v_base_ru   TEXT;
BEGIN
  IF NOT coalesce((v_settings ->> 'enabled')::boolean, false) THEN
    RETURN jsonb_build_object('enabled', false);
  END IF;

  -- Stickers: known, active, no duplicates; prices from the catalog only.
  IF cardinality(v_codes) > 20 THEN
    RAISE EXCEPTION 'MON:validation';
  END IF;
  IF (SELECT count(DISTINCT c) FROM unnest(v_codes) AS c) <> cardinality(v_codes) THEN
    RAISE EXCEPTION 'MON:duplicate_sticker';
  END IF;
  FOR v_st IN
    SELECT * FROM public.sticker_types s
    WHERE s.code = ANY (v_codes) AND s.is_active
    ORDER BY s.sort_order, s.code
  LOOP
    v_found := v_found + 1;
    v_st_total := v_st_total + v_st.price_uzs;
    v_stickers := v_stickers || jsonb_build_array(jsonb_build_object(
      'code', v_st.code, 'label_uz', v_st.label_uz, 'label_ru', v_st.label_ru, 'price_uzs', v_st.price_uzs));
  END LOOP;
  IF v_found <> cardinality(v_codes) THEN
    RAISE EXCEPTION 'MON:invalid_sticker_type';
  END IF;
  IF v_st_total > 0 AND NOT coalesce((v_settings ->> 'sticker_payment_enabled')::boolean, true) THEN
    RAISE EXCEPTION 'MON:payments_closed';
  END IF;

  SELECT * INTO v_first FROM public.listing_tariffs WHERE code = 'first_listing';
  SELECT * INTO v_next FROM public.listing_tariffs WHERE code = 'next_listing';

  IF NOT coalesce((v_settings ->> 'listing_payment_enabled')::boolean, true) THEN
    v_reason := 'payments_disabled';
    v_base := 0;
    v_base_code := 'payments_disabled';
  ELSE
    IF coalesce(v_first.is_active, false) AND coalesce((v_settings ->> 'free_first_listing_enabled')::boolean, true) THEN
      IF p_lock AND p_contact_phone IS NOT NULL THEN
        PERFORM pg_advisory_xact_lock(hashtextextended('mon_free_phone:' || p_contact_phone, 0));
      END IF;
      IF p_account_id IS NOT NULL THEN
        SELECT count(*) FILTER (WHERE c.state IN ('reserved', 'consumed')),
               count(*) FILTER (WHERE c.created_at > now() - interval '30 days')
        INTO v_live, v_recent
        FROM public.free_listing_claims c WHERE c.account_id = p_account_id;
      END IF;
      IF p_contact_phone IS NOT NULL THEN
        SELECT EXISTS (
          SELECT 1 FROM public.free_listing_claims c
          WHERE c.phone_e164 = p_contact_phone
            AND c.account_id IS DISTINCT FROM p_account_id
            AND c.state IN ('reserved', 'consumed')
        ) INTO v_conflict;
      END IF;
      IF v_live < v_limit AND v_recent < v_per30 AND NOT v_conflict THEN
        v_reason := 'first_listing';
        v_base := v_first.price_uzs;
        v_base_code := v_first.code;
        v_base_uz := v_first.label_uz;
        v_base_ru := v_first.label_ru;
      END IF;
    END IF;
    IF v_reason IS NULL THEN
      IF v_next.code IS NULL OR NOT v_next.is_active THEN
        RAISE EXCEPTION 'MON:missing_listing_plan';
      END IF;
      v_base := v_next.price_uzs;
      v_base_code := v_next.code;
      v_base_uz := v_next.label_uz;
      v_base_ru := v_next.label_ru;
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'enabled', true,
    'ok', true,
    'free_first', v_reason = 'first_listing',
    'free_reason', v_reason,
    'phone_conflict', v_conflict,
    'free_used', v_live,
    'free_limit', v_limit,
    'base_code', v_base_code,
    'base_label_uz', v_base_uz,
    'base_label_ru', v_base_ru,
    'base_uzs', v_base,
    'stickers', v_stickers,
    'stickers_total_uzs', v_st_total,
    'total_uzs', v_base + v_st_total,
    'priced_at', now()
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_price_listing(UUID, TEXT, TEXT[], BOOLEAN) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_price_listing(UUID, TEXT, TEXT[], BOOLEAN) TO service_role;

-- 6. Payment order of a listing, built from the submission's price snapshot -------------
CREATE OR REPLACE FUNCTION public.mon_create_listing_order(p_submission_id UUID)
RETURNS public.payment_orders
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_sub     public.listing_submissions%ROWTYPE;
  v_snap    JSONB;
  v_total   BIGINT;
  v_method  public.payment_methods%ROWTYPE;
  v_order   public.payment_orders%ROWTYPE;
  v_item_id UUID;
  v_line    JSONB;
  v_ttl     INTEGER := greatest(coalesce((public.mon_settings() ->> 'order_ttl_minutes')::integer, 2880), 5);
BEGIN
  SELECT * INTO v_sub FROM public.listing_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND OR v_sub.price_snapshot IS NULL THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  v_snap := v_sub.price_snapshot;
  v_total := (v_snap ->> 'total_uzs')::bigint;
  IF v_total IS NULL OR v_total <= 0 THEN
    RAISE EXCEPTION 'MON:invalid_state';
  END IF;

  -- A paid order needs payment details the admin has switched on.
  SELECT * INTO v_method FROM public.payment_methods WHERE is_active AND kind = 'manual_card';
  IF NOT FOUND OR NOT v_method.accepting THEN
    RAISE EXCEPTION 'MON:payments_closed';
  END IF;

  INSERT INTO public.payment_orders
    (account_id, service, order_kind, submission_id, plan_snapshot, base_amount_uzs, discount_uzs, final_amount_uzs,
     expires_at, payment_method_id, payment_snapshot)
  VALUES
    (v_sub.account_id, 'listing', 'single', v_sub.id, v_snap, v_total, 0, v_total,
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
                       'stickers', v_snap -> 'stickers', 'final', v_total,
                       'card_last4', right(v_method.card_number, 4)));
  RETURN v_order;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_create_listing_order(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_create_listing_order(UUID) TO service_role;

-- 7. Submit a listing application (all platforms call this one function) --------------
CREATE OR REPLACE FUNCTION public.mon_submit_listing_simple(
  p_account_id        UUID,
  p_identity_id       UUID,
  p_channel           TEXT,
  p_contact_name      TEXT,
  p_contact_phone     TEXT,
  p_phone_verified    BOOLEAN,
  p_preferred_channel TEXT,
  p_payload           JSONB,
  p_photos            TEXT[],
  p_sticker_codes     TEXT[],
  p_idempotency_key   TEXT,
  p_ip_hash           TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_account  public.customer_accounts%ROWTYPE;
  v_existing public.listing_submissions%ROWTYPE;
  v_sub      public.listing_submissions%ROWTYPE;
  v_order    public.payment_orders%ROWTYPE;
  v_price    JSONB;
  v_total    BIGINT;
  v_line     JSONB;
  v_flags    JSONB := '{}'::jsonb;
BEGIN
  -- One request at a time per account: two parallel requests cannot both take the free right.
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

  v_price := public.mon_price_listing(p_account_id, p_contact_phone, p_sticker_codes, true);
  IF NOT coalesce((v_price ->> 'enabled')::boolean, false) THEN
    RAISE EXCEPTION 'MON:monetization_disabled';
  END IF;
  v_total := (v_price ->> 'total_uzs')::bigint;
  IF coalesce((v_price ->> 'phone_conflict')::boolean, false) THEN
    v_flags := v_flags || jsonb_build_object('phone_conflict', true);
  END IF;

  INSERT INTO public.listing_submissions
    (account_id, identity_id, channel, contact_name, contact_phone, phone_verified, preferred_channel,
     payload, photos, billing, free_reason, moderation_status, flags, idempotency_key, ip_hash, submitted_at,
     listing_tier, sticker_codes, price_snapshot)
  VALUES
    (p_account_id, p_identity_id, coalesce(p_channel, 'web'), btrim(p_contact_name), p_contact_phone,
     coalesce(p_phone_verified, false), coalesce(p_preferred_channel, 'phone'),
     coalesce(p_payload, '{}'::jsonb), coalesce(p_photos, '{}'),
     CASE WHEN v_total > 0 THEN 'paid' ELSE 'free' END,
     v_price ->> 'free_reason',
     CASE WHEN v_total > 0 THEN 'AWAITING_PAYMENT' ELSE 'PENDING_REVIEW' END,
     v_flags, p_idempotency_key, p_ip_hash,
     CASE WHEN v_total > 0 THEN NULL ELSE now() END,
     'standard',
     ARRAY(SELECT e.v ->> 'code' FROM jsonb_array_elements(v_price -> 'stickers') AS e(v)),
     v_price)
  RETURNING * INTO v_sub;

  -- The lifetime free right is only RESERVED here; it is consumed when the listing is approved.
  IF v_price ->> 'free_reason' = 'first_listing' THEN
    INSERT INTO public.free_listing_claims (account_id, submission_id, phone_e164, phone_verified, state)
    VALUES (p_account_id, v_sub.id, p_contact_phone, coalesce(p_phone_verified, false), 'reserved');
    PERFORM public.mon_audit('customer', p_account_id::text, 'free_claim.reserved', 'listing_submission', v_sub.id::text);
  END IF;

  FOR v_line IN SELECT * FROM jsonb_array_elements(v_price -> 'stickers') LOOP
    INSERT INTO public.listing_stickers (submission_id, account_id, sticker_code, label_uz, label_ru, price_uzs, source, status)
    VALUES (v_sub.id, p_account_id, v_line ->> 'code', v_line ->> 'label_uz', v_line ->> 'label_ru',
            (v_line ->> 'price_uzs')::bigint, 'order', 'pending');
  END LOOP;

  PERFORM public.mon_audit('customer', p_account_id::text, 'submission.created', 'listing_submission', v_sub.id::text,
    NULL, jsonb_build_object('billing', v_sub.billing, 'status', v_sub.moderation_status, 'total', v_total,
                             'base', v_price ->> 'base_uzs', 'stickers', v_sub.sticker_codes, 'flags', v_flags),
    NULL, p_ip_hash);

  -- Paid: one order with line items (fails, and nothing is saved, if no card is switched on).
  IF v_total > 0 THEN
    v_order := public.mon_create_listing_order(v_sub.id);
  END IF;

  RETURN jsonb_build_object(
    'submission_id', v_sub.id, 'billing', v_sub.billing, 'free_reason', v_sub.free_reason,
    'moderation_status', v_sub.moderation_status, 'idempotent', false,
    'total_uzs', v_total, 'price', v_price, 'order_id', v_order.id,
    'phone_conflict', coalesce((v_price ->> 'phone_conflict')::boolean, false));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_submit_listing_simple(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, JSONB, TEXT[], TEXT[], TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_submit_listing_simple(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, TEXT, JSONB, TEXT[], TEXT[], TEXT, TEXT) TO service_role;

-- 8. Re-open payment for a listing (e.g. after the order expired): same snapshot price ----
CREATE OR REPLACE FUNCTION public.mon_ensure_listing_order(p_submission_id uuid, p_account_id uuid, p_promo_code text)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_sub   public.listing_submissions%ROWTYPE;
  v_order public.payment_orders%ROWTYPE;
  v_quote jsonb;
BEGIN
  SELECT * INTO v_sub FROM public.listing_submissions
  WHERE id = p_submission_id AND account_id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  IF v_sub.moderation_status <> 'AWAITING_PAYMENT' THEN
    RAISE EXCEPTION 'MON:not_awaiting_payment';
  END IF;

  SELECT * INTO v_order FROM public.payment_orders
  WHERE submission_id = v_sub.id AND status IN ('PENDING', 'RECEIPT_SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED', 'REJECTED')
  ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF FOUND AND v_order.status = 'PENDING' AND v_order.expires_at <= now() THEN
    PERFORM public.mon_expire_order(v_order.id);
    v_order := NULL;
  END IF;

  IF v_order.id IS NULL THEN
    IF v_sub.price_snapshot IS NOT NULL THEN
      -- Simple pricing: the price fixed at submission time (promo codes do not apply).
      v_order := public.mon_create_listing_order(v_sub.id);
    ELSE
      v_quote := public.mon_quote(p_account_id, 'listing', NULL, NULL, p_promo_code, true, v_sub.listing_tier);
      IF NOT coalesce((v_quote ->> 'ok')::boolean, false) THEN
        RAISE EXCEPTION 'MON:%', coalesce(v_quote ->> 'reason', 'no_price');
      END IF;
      v_order := public.mon_create_order(p_account_id, 'listing', v_sub.id, NULL, v_quote);
    END IF;
  END IF;

  RETURN jsonb_build_object('order_id', v_order.id, 'status', v_order.status, 'amount', v_order.final_amount_uzs,
    'base', v_order.base_amount_uzs, 'discount', v_order.discount_uzs,
    'expires_at', v_order.expires_at, 'promo_error', v_quote ->> 'promo_error');
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_ensure_listing_order(UUID, UUID, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_ensure_listing_order(UUID, UUID, TEXT) TO service_role;

-- 9. Stickers and free right follow the application's moderation status -----------------
--    APPROVED  -> stickers active on the new property; paid lines active.
--    REJECTED / CANCELLED_BY_USER -> pending stickers cancelled; a reserved free right is
--    released (same rule as mon_moderate_submission / mon_cancel_submission already apply
--    for REJECTED; now also for a cancelled unpaid application).
CREATE OR REPLACE FUNCTION public.trg_listing_submission_stickers()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.moderation_status IS NOT DISTINCT FROM OLD.moderation_status THEN
    RETURN NEW;
  END IF;

  IF NEW.moderation_status = 'APPROVED' THEN
    UPDATE public.listing_stickers
    SET status = 'active', property_id = NEW.property_id, activated_at = now(), updated_at = now()
    WHERE submission_id = NEW.id AND status = 'pending';

    UPDATE public.payment_order_items i
    SET activation_status = 'active', starts_at = now()
    FROM public.payment_orders o
    WHERE i.order_id = o.id AND o.submission_id = NEW.id AND o.status = 'PAID'
      AND i.item_type IN ('listing', 'listing_sticker') AND i.activation_status = 'pending_publish';
  ELSIF NEW.moderation_status IN ('REJECTED', 'CANCELLED_BY_USER') THEN
    UPDATE public.listing_stickers
    SET status = 'cancelled', updated_at = now()
    WHERE submission_id = NEW.id AND status = 'pending';

    UPDATE public.free_listing_claims
    SET state = 'released', settled_at = now()
    WHERE submission_id = NEW.id AND state = 'reserved';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_listing_submission_stickers() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_listing_submission_stickers ON public.listing_submissions;
CREATE TRIGGER trg_listing_submission_stickers
  AFTER UPDATE OF moderation_status ON public.listing_submissions
  FOR EACH ROW EXECUTE FUNCTION public.trg_listing_submission_stickers();

-- 10. Admin configuration (audited; codes are permanent keys, stickers are never deleted) ----
CREATE OR REPLACE FUNCTION public.mon_admin_save_sticker_type(
  p_code           TEXT,
  p_label_uz       TEXT,
  p_label_ru       TEXT,
  p_description_uz TEXT,
  p_description_ru TEXT,
  p_price_uzs      BIGINT,
  p_is_active      BOOLEAN,
  p_sort_order     INTEGER,
  p_actor_id       TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_old public.sticker_types%ROWTYPE;
  v_new public.sticker_types%ROWTYPE;
  v_code TEXT := lower(btrim(coalesce(p_code, '')));
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  IF v_code !~ '^[a-z][a-z0-9_]{1,31}$' THEN
    RAISE EXCEPTION 'MON:validation';
  END IF;
  IF p_price_uzs IS NULL OR p_price_uzs < 0 OR p_price_uzs > 100000000 THEN
    RAISE EXCEPTION 'MON:validation';
  END IF;
  IF length(btrim(coalesce(p_label_uz, ''))) NOT BETWEEN 1 AND 60 OR length(btrim(coalesce(p_label_ru, ''))) NOT BETWEEN 1 AND 60 THEN
    RAISE EXCEPTION 'MON:validation';
  END IF;

  SELECT * INTO v_old FROM public.sticker_types WHERE code = v_code FOR UPDATE;
  INSERT INTO public.sticker_types AS s (code, label_uz, label_ru, description_uz, description_ru, price_uzs, is_active, sort_order)
  VALUES (v_code, btrim(p_label_uz), btrim(p_label_ru), nullif(btrim(coalesce(p_description_uz, '')), ''),
          nullif(btrim(coalesce(p_description_ru, '')), ''), p_price_uzs, coalesce(p_is_active, true), coalesce(p_sort_order, 0))
  ON CONFLICT (code) DO UPDATE
    SET label_uz = EXCLUDED.label_uz, label_ru = EXCLUDED.label_ru,
        description_uz = EXCLUDED.description_uz, description_ru = EXCLUDED.description_ru,
        price_uzs = EXCLUDED.price_uzs, is_active = EXCLUDED.is_active, sort_order = EXCLUDED.sort_order,
        updated_at = now()
  RETURNING * INTO v_new;

  PERFORM public.mon_audit('admin', p_actor_id, CASE WHEN v_old.code IS NULL THEN 'sticker_type.created' ELSE 'sticker_type.updated' END,
    'sticker_type', v_code,
    CASE WHEN v_old.code IS NOT NULL THEN jsonb_build_object('label_uz', v_old.label_uz, 'label_ru', v_old.label_ru,
      'price_uzs', v_old.price_uzs, 'is_active', v_old.is_active, 'sort_order', v_old.sort_order) END,
    jsonb_build_object('label_uz', v_new.label_uz, 'label_ru', v_new.label_ru, 'price_uzs', v_new.price_uzs,
      'is_active', v_new.is_active, 'sort_order', v_new.sort_order));
  RETURN to_jsonb(v_new);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_admin_save_sticker_type(TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_admin_save_sticker_type(TEXT, TEXT, TEXT, TEXT, TEXT, BIGINT, BOOLEAN, INTEGER, TEXT) TO service_role;

CREATE OR REPLACE FUNCTION public.mon_admin_save_listing_tariff(
  p_code       TEXT,
  p_label_uz   TEXT,
  p_label_ru   TEXT,
  p_price_uzs  BIGINT,
  p_is_active  BOOLEAN,
  p_sort_order INTEGER,
  p_actor_id   TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_old public.listing_tariffs%ROWTYPE;
  v_new public.listing_tariffs%ROWTYPE;
  v_code TEXT := lower(btrim(coalesce(p_code, '')));
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  IF v_code !~ '^[a-z][a-z0-9_]{1,31}$' THEN
    RAISE EXCEPTION 'MON:validation';
  END IF;
  IF p_price_uzs IS NULL OR p_price_uzs < 0 OR p_price_uzs > 100000000 THEN
    RAISE EXCEPTION 'MON:validation';
  END IF;
  IF length(btrim(coalesce(p_label_uz, ''))) NOT BETWEEN 1 AND 80 OR length(btrim(coalesce(p_label_ru, ''))) NOT BETWEEN 1 AND 80 THEN
    RAISE EXCEPTION 'MON:validation';
  END IF;

  SELECT * INTO v_old FROM public.listing_tariffs WHERE code = v_code FOR UPDATE;
  INSERT INTO public.listing_tariffs AS t (code, label_uz, label_ru, price_uzs, is_active, sort_order)
  VALUES (v_code, btrim(p_label_uz), btrim(p_label_ru), p_price_uzs, coalesce(p_is_active, true), coalesce(p_sort_order, 0))
  ON CONFLICT (code) DO UPDATE
    SET label_uz = EXCLUDED.label_uz, label_ru = EXCLUDED.label_ru, price_uzs = EXCLUDED.price_uzs,
        is_active = EXCLUDED.is_active, sort_order = EXCLUDED.sort_order, updated_at = now()
  RETURNING * INTO v_new;

  PERFORM public.mon_audit('admin', p_actor_id, CASE WHEN v_old.code IS NULL THEN 'listing_tariff.created' ELSE 'listing_tariff.updated' END,
    'listing_tariff', v_code,
    CASE WHEN v_old.code IS NOT NULL THEN jsonb_build_object('label_uz', v_old.label_uz, 'price_uzs', v_old.price_uzs,
      'is_active', v_old.is_active) END,
    jsonb_build_object('label_uz', v_new.label_uz, 'price_uzs', v_new.price_uzs, 'is_active', v_new.is_active));
  RETURN to_jsonb(v_new);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_admin_save_listing_tariff(TEXT, TEXT, TEXT, BIGINT, BOOLEAN, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_admin_save_listing_tariff(TEXT, TEXT, TEXT, BIGINT, BOOLEAN, INTEGER, TEXT) TO service_role;

-- Admin turns one sticker of a published listing on/off (no money moves; audited).
CREATE OR REPLACE FUNCTION public.mon_admin_set_property_sticker(
  p_property_id TEXT,
  p_code        TEXT,
  p_active      BOOLEAN,
  p_actor_id    TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_st   public.sticker_types%ROWTYPE;
  v_row  public.listing_stickers%ROWTYPE;
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.properties WHERE id = p_property_id) THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  SELECT * INTO v_st FROM public.sticker_types WHERE code = p_code;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:invalid_sticker_type';
  END IF;

  IF coalesce(p_active, false) THEN
    IF NOT EXISTS (SELECT 1 FROM public.listing_stickers WHERE property_id = p_property_id AND sticker_code = p_code AND status = 'active') THEN
      SELECT * INTO v_row FROM public.listing_stickers
      WHERE property_id = p_property_id AND sticker_code = p_code AND status = 'removed'
      ORDER BY updated_at DESC LIMIT 1 FOR UPDATE;
      IF FOUND THEN
        UPDATE public.listing_stickers SET status = 'active', updated_at = now() WHERE id = v_row.id;
      ELSE
        INSERT INTO public.listing_stickers (property_id, sticker_code, label_uz, label_ru, price_uzs, source, status, activated_at)
        VALUES (p_property_id, v_st.code, v_st.label_uz, v_st.label_ru, 0, 'admin', 'active', now());
      END IF;
    END IF;
  ELSE
    UPDATE public.listing_stickers SET status = 'removed', updated_at = now()
    WHERE property_id = p_property_id AND sticker_code = p_code AND status = 'active';
  END IF;

  PERFORM public.mon_audit('admin', p_actor_id, CASE WHEN coalesce(p_active, false) THEN 'property_sticker.enabled' ELSE 'property_sticker.disabled' END,
    'property', p_property_id, NULL, jsonb_build_object('sticker', p_code));
  RETURN jsonb_build_object('property_id', p_property_id, 'sticker', p_code, 'active', coalesce(p_active, false));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_admin_set_property_sticker(TEXT, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_admin_set_property_sticker(TEXT, TEXT, BOOLEAN, TEXT) TO service_role;
