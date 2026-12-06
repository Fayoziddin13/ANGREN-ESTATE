-- ==============================================================================
-- ANGREN ESTATE — Free first listing without the 30-day attempt cap
-- (requires 20261205130000_simple_pricing_hardening)
--
-- Owner decision 2026-12-06: the free first listing is limited only by
-- free_listing_limit (reserved + consumed claims, lifetime) and by the phone
-- check. A rejected or cancelled application gives the free right back with no
-- 30-day cap; the setting free_submissions_per_30_days is no longer read by the
-- simple pricing engine (the Phase 1 / Phase 2 functions are unchanged).
--
-- Only mon_price_listing is replaced; its signature, grants and result shape
-- are the same as in 20261205130000. No data is changed by this migration.
-- Rollback: re-run section 3 of 20261205130000_simple_pricing_hardening.sql.
-- ==============================================================================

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
  v_codes     TEXT[] := coalesce(p_sticker_codes, '{}'::text[]);
  v_first     public.listing_tariffs%ROWTYPE;
  v_next      public.listing_tariffs%ROWTYPE;
  v_st        public.sticker_types%ROWTYPE;
  v_stickers  JSONB := '[]'::jsonb;
  v_st_total  BIGINT := 0;
  v_found     INTEGER := 0;
  v_live      INTEGER := 0;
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
        SELECT count(*) FILTER (WHERE c.state IN ('reserved', 'consumed'))
        INTO v_live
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
      IF v_live < v_limit AND NOT v_conflict THEN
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
