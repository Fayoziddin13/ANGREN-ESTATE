-- ==============================================================================
-- ANGREN ESTATE — Simple pricing hardening (requires 20261205120000_simple_listing_pricing)
-- 1. Catalog rows can never be deleted, not even by the API role (deactivate instead).
-- 2. An order's price / card snapshot and amounts are immutable once created
--    (enforced in the database, not only by the absence of write paths).
-- 3. mon_price_listing returns free_first = false (not NULL) for paid listings.
-- No data is changed by this migration.
-- ==============================================================================

-- 1. No deletes on the catalog and on listing stickers (history is kept, rows are deactivated).
REVOKE DELETE, TRUNCATE ON public.sticker_types, public.listing_tariffs, public.listing_stickers FROM service_role;

-- 2. Immutable snapshots and amounts.
CREATE OR REPLACE FUNCTION public.trg_payment_orders_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.base_amount_uzs IS DISTINCT FROM OLD.base_amount_uzs
     OR NEW.discount_uzs IS DISTINCT FROM OLD.discount_uzs
     OR NEW.final_amount_uzs IS DISTINCT FROM OLD.final_amount_uzs
     OR NEW.account_id IS DISTINCT FROM OLD.account_id
     OR NEW.plan_snapshot IS DISTINCT FROM OLD.plan_snapshot
     OR (OLD.payment_snapshot IS NOT NULL AND NEW.payment_snapshot IS DISTINCT FROM OLD.payment_snapshot) THEN
    RAISE EXCEPTION 'MON:snapshot_immutable';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_payment_orders_immutable() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_payment_orders_immutable ON public.payment_orders;
CREATE TRIGGER trg_payment_orders_immutable
  BEFORE UPDATE ON public.payment_orders
  FOR EACH ROW EXECUTE FUNCTION public.trg_payment_orders_immutable();

CREATE OR REPLACE FUNCTION public.trg_payment_order_items_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.item_type IS DISTINCT FROM OLD.item_type
     OR NEW.sticker_type IS DISTINCT FROM OLD.sticker_type
     OR NEW.listing_tier IS DISTINCT FROM OLD.listing_tier
     OR NEW.unit_price_uzs IS DISTINCT FROM OLD.unit_price_uzs
     OR NEW.line_total_uzs IS DISTINCT FROM OLD.line_total_uzs
     OR NEW.daily_price_uzs IS DISTINCT FROM OLD.daily_price_uzs
     OR NEW.duration_days IS DISTINCT FROM OLD.duration_days
     OR NEW.plan_snapshot IS DISTINCT FROM OLD.plan_snapshot THEN
    RAISE EXCEPTION 'MON:snapshot_immutable';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_payment_order_items_immutable() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_payment_order_items_immutable ON public.payment_order_items;
CREATE TRIGGER trg_payment_order_items_immutable
  BEFORE UPDATE ON public.payment_order_items
  FOR EACH ROW EXECUTE FUNCTION public.trg_payment_order_items_immutable();

CREATE OR REPLACE FUNCTION public.trg_listing_submissions_price_immutable()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF OLD.price_snapshot IS NOT NULL
     AND (NEW.price_snapshot IS DISTINCT FROM OLD.price_snapshot OR NEW.sticker_codes IS DISTINCT FROM OLD.sticker_codes) THEN
    RAISE EXCEPTION 'MON:snapshot_immutable';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.trg_listing_submissions_price_immutable() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_listing_submissions_price_immutable ON public.listing_submissions;
CREATE TRIGGER trg_listing_submissions_price_immutable
  BEFORE UPDATE OF price_snapshot, sticker_codes ON public.listing_submissions
  FOR EACH ROW EXECUTE FUNCTION public.trg_listing_submissions_price_immutable();

-- 3. Pricing engine: free_first is always a boolean.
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
    'free_first', coalesce(v_reason = 'first_listing', false),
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
