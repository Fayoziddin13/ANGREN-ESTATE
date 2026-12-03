-- ==============================================================================
-- ANGREN ESTATE — PHASE 2 (Migration B): Monetization Schema & Business Rule Fixes
-- Strictly additive & non-destructive. Keeps existing tables, columns, & data.
-- ==============================================================================

-- 1. Support all 4 statuses: top, tez_sotiladi, yaxshi_taklif, narxi_tushirildi
ALTER TABLE public.pricing_plans DROP CONSTRAINT IF EXISTS pricing_plans_sticker_type_check;
ALTER TABLE public.pricing_plans ADD CONSTRAINT pricing_plans_sticker_type_check
  CHECK (sticker_type = ANY (ARRAY['top'::text, 'tez_sotiladi'::text, 'yaxshi_taklif'::text, 'narxi_tushirildi'::text]));

ALTER TABLE public.promo_codes DROP CONSTRAINT IF EXISTS promo_codes_sticker_types_check;
ALTER TABLE public.promo_codes ADD CONSTRAINT promo_codes_sticker_types_check
  CHECK (sticker_types IS NULL OR sticker_types <@ ARRAY['top'::text, 'tez_sotiladi'::text, 'yaxshi_taklif'::text, 'narxi_tushirildi'::text]);

ALTER TABLE public.property_boosts DROP CONSTRAINT IF EXISTS property_boosts_sticker_type_check;
ALTER TABLE public.property_boosts ADD CONSTRAINT property_boosts_sticker_type_check
  CHECK (sticker_type = ANY (ARRAY['top'::text, 'tez_sotiladi'::text, 'yaxshi_taklif'::text, 'narxi_tushirildi'::text]));

-- 2. Daily pricing metadata on pricing_plans + approved tariffs (Standard 50k, Premium 120k, daily statuses 3/7/30)
ALTER TABLE public.pricing_plans
  ADD COLUMN IF NOT EXISTS daily_price_uzs BIGINT CHECK (daily_price_uzs IS NULL OR daily_price_uzs > 0),
  ADD COLUMN IF NOT EXISTS allowed_days INTEGER[] DEFAULT ARRAY[3, 7, 30],
  ADD COLUMN IF NOT EXISTS perks JSONB DEFAULT '[]'::jsonb;

-- Deactivate stale standard price if it differs from approved 50,000 UZS, then ensure canonical Standard & Premium exist
UPDATE public.pricing_plans
SET is_active = false
WHERE is_active = true
  AND service = 'listing'
  AND listing_tier = 'standard'
  AND price_uzs <> 50000;

INSERT INTO public.pricing_plans (service, listing_tier, sticker_type, duration_days, price_uzs, daily_price_uzs, is_active, sort_order, perks)
SELECT 'listing', 'standard', NULL, NULL, 50000, NULL, true, 1, '["Standart e''lon joylashtirish"]'::jsonb
WHERE NOT EXISTS (
  SELECT 1 FROM public.pricing_plans WHERE is_active = true AND service = 'listing' AND listing_tier = 'standard'
);

UPDATE public.pricing_plans
SET is_active = false
WHERE is_active = true
  AND service = 'listing'
  AND listing_tier = 'premium'
  AND price_uzs <> 120000;

INSERT INTO public.pricing_plans (service, listing_tier, sticker_type, duration_days, price_uzs, daily_price_uzs, is_active, sort_order, perks)
SELECT 'listing', 'premium', NULL, NULL, 120000, NULL, true, 2,
  '["Premium belgisi", "Kengaytirilgan rasm va ta''rif imkoniyati", "Admin boshqaradigan bonus funksiyalar"]'::jsonb
WHERE NOT EXISTS (
  SELECT 1 FROM public.pricing_plans WHERE is_active = true AND service = 'listing' AND listing_tier = 'premium'
);

-- Deactivate stale pre-Phase-2 fixed sticker packages & mismatched 1-day sticker plans,
-- then seed canonical 1-day unit daily rate plans (duration_days = 1, allowed_days = {3, 7, 30}).
UPDATE public.pricing_plans
SET is_active = false
WHERE is_active = true
  AND service = 'sticker'
  AND (
    duration_days <> 1
    OR (sticker_type = 'top' AND price_uzs <> 10000)
    OR (sticker_type = 'tez_sotiladi' AND price_uzs <> 5000)
    OR (sticker_type = 'yaxshi_taklif' AND price_uzs <> 6000)
    OR (sticker_type = 'narxi_tushirildi' AND price_uzs <> 4000)
  );

INSERT INTO public.pricing_plans (service, listing_tier, sticker_type, duration_days, price_uzs, daily_price_uzs, allowed_days, is_active, sort_order)
SELECT v.service, NULL, v.sticker_type, 1, v.daily_price_uzs, v.daily_price_uzs, ARRAY[3, 7, 30], true, v.sort_order
FROM (VALUES
  ('sticker', 'top', 10000::bigint, 10),
  ('sticker', 'tez_sotiladi', 5000::bigint, 11),
  ('sticker', 'yaxshi_taklif', 6000::bigint, 12),
  ('sticker', 'narxi_tushirildi', 4000::bigint, 13)
) AS v(service, sticker_type, daily_price_uzs, sort_order)
WHERE NOT EXISTS (
  SELECT 1 FROM public.pricing_plans p
  WHERE p.is_active = true AND p.service = v.service AND p.sticker_type = v.sticker_type AND p.duration_days = 1
);

-- 3. Multi-service cart: payment_order_items + payment_orders extensions
ALTER TABLE public.payment_orders
  ADD COLUMN IF NOT EXISTS free_claim_id UUID REFERENCES public.free_listing_claims(id) ON DELETE RESTRICT,
  ADD COLUMN IF NOT EXISTS order_kind TEXT NOT NULL DEFAULT 'single',
  ADD COLUMN IF NOT EXISTS parent_property_id VARCHAR REFERENCES public.properties(id) ON DELETE SET NULL;

ALTER TABLE public.payment_orders DROP CONSTRAINT IF EXISTS payment_orders_service_check;
ALTER TABLE public.payment_orders ADD CONSTRAINT payment_orders_service_check
  CHECK (service = ANY (ARRAY['listing'::text, 'sticker'::text, 'bundle'::text, 'renewal'::text, 'repost'::text]));

ALTER TABLE public.payment_orders DROP CONSTRAINT IF EXISTS payment_orders_status_check;
ALTER TABLE public.payment_orders ADD CONSTRAINT payment_orders_status_check
  CHECK (status = ANY (ARRAY['PENDING'::text, 'RECEIPT_SUBMITTED'::text, 'UNDER_REVIEW'::text, 'INFO_REQUESTED'::text, 'PAID'::text, 'REJECTED'::text, 'FAILED'::text, 'CANCELLED'::text, 'REFUNDED'::text]));

ALTER TABLE public.payment_orders DROP CONSTRAINT IF EXISTS payment_orders_base_amount_uzs_check;
ALTER TABLE public.payment_orders ADD CONSTRAINT payment_orders_base_amount_uzs_check
  CHECK (base_amount_uzs >= 0);

ALTER TABLE public.payment_orders DROP CONSTRAINT IF EXISTS payment_orders_final_amount_uzs_check;
ALTER TABLE public.payment_orders ADD CONSTRAINT payment_orders_final_amount_uzs_check
  CHECK (final_amount_uzs >= 0);

ALTER TABLE public.payment_orders DROP CONSTRAINT IF EXISTS chk_order_target;
ALTER TABLE public.payment_orders ADD CONSTRAINT chk_order_target
  CHECK (
    (service = 'listing' AND submission_id IS NOT NULL AND boost_id IS NULL)
    OR (service = 'sticker' AND (boost_id IS NOT NULL OR parent_property_id IS NOT NULL))
    OR (service IN ('bundle', 'renewal', 'repost') AND (submission_id IS NOT NULL OR parent_property_id IS NOT NULL))
  );

CREATE TABLE IF NOT EXISTS public.payment_order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES public.payment_orders(id) ON DELETE CASCADE,
  item_type TEXT NOT NULL CHECK (item_type IN ('listing_tier', 'sticker', 'renewal', 'repost')),
  listing_tier TEXT CHECK (listing_tier IS NULL OR listing_tier IN ('standard', 'premium')),
  sticker_type TEXT CHECK (sticker_type IS NULL OR sticker_type IN ('top', 'tez_sotiladi', 'yaxshi_taklif', 'narxi_tushirildi')),
  duration_days INTEGER CHECK (duration_days IS NULL OR (duration_days >= 1 AND duration_days <= 365)),
  daily_price_uzs BIGINT CHECK (daily_price_uzs IS NULL OR daily_price_uzs >= 0),
  unit_price_uzs BIGINT NOT NULL CHECK (unit_price_uzs >= 0),
  line_total_uzs BIGINT NOT NULL CHECK (line_total_uzs >= 0),
  plan_snapshot JSONB NOT NULL DEFAULT '{}'::jsonb,
  activation_status TEXT NOT NULL DEFAULT 'pending_payment'
    CHECK (activation_status IN ('pending_payment', 'pending_publish', 'active', 'cancelled_for_refund', 'expired')),
  starts_at TIMESTAMPTZ,
  ends_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_payment_order_items_order_id ON public.payment_order_items (order_id);
ALTER TABLE public.payment_order_items ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.payment_order_items FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payment_order_items TO service_role;

-- Partial unique indexes to prevent concurrent open unpaid orders / pending boosts (race condition guard!)
CREATE UNIQUE INDEX IF NOT EXISTS uq_payment_orders_open_submission
  ON public.payment_orders (submission_id)
  WHERE submission_id IS NOT NULL AND status IN ('PENDING', 'RECEIPT_SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED');

CREATE UNIQUE INDEX IF NOT EXISTS uq_property_boosts_open_target
  ON public.property_boosts (property_id, sticker_type)
  WHERE property_id IS NOT NULL AND status IN ('AWAITING_PAYMENT', 'PENDING_APPROVAL');

ALTER TABLE public.property_boosts
  ADD COLUMN IF NOT EXISTS order_id UUID REFERENCES public.payment_orders(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_property_boosts_order_id
  ON public.property_boosts (order_id)
  WHERE order_id IS NOT NULL;

-- 4. Single active campaign invariant + promo code cap & campaign FK
WITH ranked_active AS (
  SELECT id, row_number() OVER (ORDER BY created_at DESC) AS rn
  FROM public.promotions
  WHERE is_active = true
)
UPDATE public.promotions p
SET is_active = false
FROM ranked_active r
WHERE p.id = r.id AND r.rn > 1;

CREATE UNIQUE INDEX IF NOT EXISTS uq_promotions_single_active
  ON public.promotions ((1))
  WHERE is_active = true;

ALTER TABLE public.promo_codes
  ADD COLUMN IF NOT EXISTS promotion_id UUID REFERENCES public.promotions(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS max_discount_uzs BIGINT CHECK (max_discount_uzs IS NULL OR max_discount_uzs > 0);

ALTER TABLE public.promo_codes DROP CONSTRAINT IF EXISTS promo_codes_discount_type_check;
ALTER TABLE public.promo_codes ADD CONSTRAINT promo_codes_discount_type_check
  CHECK (discount_type = ANY (ARRAY['percent'::text, 'fixed'::text, 'fixed_amount'::text]));

ALTER TABLE public.promo_codes DROP CONSTRAINT IF EXISTS promo_codes_services_check;
ALTER TABLE public.promo_codes ADD CONSTRAINT promo_codes_services_check
  CHECK (cardinality(services) > 0 AND services <@ ARRAY['listing'::text, 'sticker'::text, 'bundle'::text, 'renewal'::text, 'repost'::text]);

ALTER TABLE public.promotions DROP CONSTRAINT IF EXISTS promotions_discount_type_check;
ALTER TABLE public.promotions ADD CONSTRAINT promotions_discount_type_check
  CHECK (discount_type = ANY (ARRAY['percent'::text, 'fixed'::text, 'fixed_amount'::text]));

ALTER TABLE public.promotions DROP CONSTRAINT IF EXISTS promotions_services_check;
ALTER TABLE public.promotions ADD CONSTRAINT promotions_services_check
  CHECK (cardinality(services) > 0 AND services <@ ARRAY['listing'::text, 'sticker'::text, 'bundle'::text, 'renewal'::text, 'repost'::text]);

-- 5. Refunds extensions (masked destination card, temporary cipher purged on completion, failure reason & retry)
ALTER TABLE public.refunds
  ADD COLUMN IF NOT EXISTS destination_card_masked TEXT,
  ADD COLUMN IF NOT EXISTS destination_holder_name TEXT,
  ADD COLUMN IF NOT EXISTS destination_card_cipher TEXT,
  ADD COLUMN IF NOT EXISTS failure_reason TEXT,
  ADD COLUMN IF NOT EXISTS payout_method TEXT,
  ADD COLUMN IF NOT EXISTS retry_count INTEGER NOT NULL DEFAULT 0;

-- 6. Payment methods masked display column & strict service_role-only access (do not expose raw card_number via REST)
ALTER TABLE public.payment_methods
  ADD COLUMN IF NOT EXISTS card_masked TEXT GENERATED ALWAYS AS (
    left(card_number, 4) || ' **** **** ' || right(card_number, 4)
  ) STORED;

REVOKE ALL ON public.payment_methods FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.payment_methods TO service_role;

-- 7. Public properties monetization columns (properties.id is VARCHAR!) & 14-day Price History table
ALTER TABLE public.properties
  ADD COLUMN IF NOT EXISTS owner_account_id UUID REFERENCES public.customer_accounts(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS tariff_tier VARCHAR(20) NOT NULL DEFAULT 'standard',
  ADD COLUMN IF NOT EXISTS published_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS top_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS fast_sale_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS good_deal_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS price_drop_until TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS top_priority_boost INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS reposted_from_property_id VARCHAR REFERENCES public.properties(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_properties_owner_account ON public.properties (owner_account_id) WHERE owner_account_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_properties_top_until ON public.properties (top_until DESC) WHERE top_until IS NOT NULL;

GRANT SELECT (
  tariff_tier, published_until, top_until, fast_sale_until,
  good_deal_until, price_drop_until, top_priority_boost
) ON public.properties TO anon, authenticated;

CREATE TABLE IF NOT EXISTS public.property_price_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  property_id VARCHAR NOT NULL REFERENCES public.properties(id) ON DELETE CASCADE,
  currency VARCHAR(8) NOT NULL CHECK (currency IN ('UZS', 'USD')),
  previous_amount NUMERIC NOT NULL CHECK (previous_amount > 0),
  new_amount NUMERIC NOT NULL CHECK (new_amount > 0),
  change_source VARCHAR(32) NOT NULL CHECK (change_source IN ('initial_publish', 'owner_update', 'currency_sync', 'price_drop_promo')),
  changed_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_property_price_history_lookup
  ON public.property_price_history (property_id, currency, changed_at DESC);

ALTER TABLE public.property_price_history ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.property_price_history FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT ON public.property_price_history TO service_role;

-- Automatic immutable trigger recording property price changes in original currency (anti-fake 14-day history)
CREATE OR REPLACE FUNCTION public.trg_properties_price_history()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_cur TEXT := upper(coalesce(NEW.currency, 'UZS'));
  v_old_cur TEXT := CASE WHEN TG_OP = 'INSERT' THEN v_cur ELSE upper(coalesce(OLD.currency, 'UZS')) END;
  v_new_amt NUMERIC;
  v_old_amt NUMERIC;
  v_source TEXT;
BEGIN
  IF v_cur NOT IN ('UZS', 'USD') THEN
    v_cur := 'UZS';
  END IF;
  IF v_old_cur NOT IN ('UZS', 'USD') THEN
    v_old_cur := 'UZS';
  END IF;

  v_new_amt := coalesce(
    CASE WHEN v_cur = 'USD' THEN NULLIF(NEW.price_usd, 0) ELSE NULLIF(NEW.price_uzs, 0) END,
    NULLIF(NEW.price, 0)
  );

  IF NEW.status <> 'published' OR v_new_amt IS NULL OR v_new_amt <= 0 THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' OR coalesce(OLD.status, '') <> 'published' THEN
    INSERT INTO public.property_price_history (property_id, currency, previous_amount, new_amount, change_source)
    VALUES (NEW.id, v_cur, v_new_amt, v_new_amt, 'initial_publish');
    RETURN NEW;
  END IF;

  v_old_amt := coalesce(
    CASE WHEN v_old_cur = 'USD' THEN NULLIF(OLD.price_usd, 0) ELSE NULLIF(OLD.price_uzs, 0) END,
    NULLIF(OLD.price, 0)
  );

  IF v_old_amt IS NULL OR v_old_amt <= 0 THEN
    v_old_amt := v_new_amt;
  END IF;

  IF v_new_amt IS DISTINCT FROM v_old_amt OR v_cur IS DISTINCT FROM v_old_cur THEN
    v_source := CASE WHEN v_cur IS DISTINCT FROM v_old_cur THEN 'currency_sync' ELSE 'owner_update' END;
    INSERT INTO public.property_price_history (property_id, currency, previous_amount, new_amount, change_source)
    VALUES (NEW.id, v_cur, CASE WHEN v_cur = v_old_cur THEN v_old_amt ELSE v_new_amt END, v_new_amt, v_source);
  END IF;

  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_properties_price_history() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_properties_price_history_audit ON public.properties;
CREATE TRIGGER trg_properties_price_history_audit
  AFTER INSERT OR UPDATE OF price, price_uzs, price_usd, currency, status ON public.properties
  FOR EACH ROW EXECUTE FUNCTION public.trg_properties_price_history();

-- 8. Cover all 16 unindexed Foreign Keys reported by Supabase Performance Advisor
CREATE INDEX IF NOT EXISTS idx_cities_region_id ON public.cities (region_id);
CREATE INDEX IF NOT EXISTS idx_districts_city_id ON public.districts (city_id);
CREATE INDEX IF NOT EXISTS idx_favorites_property_id ON public.favorites (property_id);
CREATE INDEX IF NOT EXISTS idx_leads_property_id ON public.leads (property_id);
CREATE INDEX IF NOT EXISTS idx_leads_realtor_id ON public.leads (realtor_id);
CREATE INDEX IF NOT EXISTS idx_listing_submissions_identity_id ON public.listing_submissions (identity_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_payment_method_id ON public.payment_orders (payment_method_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_plan_id ON public.payment_orders (plan_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_promo_code_id ON public.payment_orders (promo_code_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_promotion_id ON public.payment_orders (promotion_id);
CREATE INDEX IF NOT EXISTS idx_payment_orders_free_claim_id ON public.payment_orders (free_claim_id) WHERE free_claim_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_payment_receipts_account_id ON public.payment_receipts (account_id);
CREATE INDEX IF NOT EXISTS idx_payment_receipts_payment_method_id ON public.payment_receipts (payment_method_id);
CREATE INDEX IF NOT EXISTS idx_payment_reviews_receipt_id ON public.payment_reviews (receipt_id);
CREATE INDEX IF NOT EXISTS idx_promo_redemptions_account_id ON public.promo_redemptions (account_id);
CREATE INDEX IF NOT EXISTS idx_promo_codes_promotion_id ON public.promo_codes (promotion_id) WHERE promotion_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_properties_realtor_id ON public.properties (realtor_id);
CREATE INDEX IF NOT EXISTS idx_property_boosts_submission_id ON public.property_boosts (submission_id);

-- 9. Idempotent backfill of owner_account_id & tariff_tier for previously approved submissions
UPDATE public.properties p
SET owner_account_id = ls.account_id,
    tariff_tier = coalesce(ls.listing_tier, p.tariff_tier)
FROM public.listing_submissions ls
WHERE ls.property_id = p.id
  AND ls.moderation_status = 'APPROVED'
  AND p.owner_account_id IS NULL;
