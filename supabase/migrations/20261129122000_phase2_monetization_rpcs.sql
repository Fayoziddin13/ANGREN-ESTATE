-- ==============================================================================
-- ANGREN ESTATE — PHASE 2 (Migration C): Transactional Monetization RPCs
-- All RPCs: SECURITY INVOKER, SET search_path = '', service_role EXECUTE ONLY.
-- ==============================================================================

-- 1. Helper: keep properties sticker deadline columns in sync with ACTIVE property_boosts
CREATE OR REPLACE FUNCTION public.mon_sync_property_timers(p_property_id TEXT)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_top   TIMESTAMPTZ;
  v_fast  TIMESTAMPTZ;
  v_good  TIMESTAMPTZ;
  v_drop  TIMESTAMPTZ;
BEGIN
  IF coalesce(p_property_id, '') = '' THEN
    RETURN;
  END IF;

  SELECT
    max(ends_at) FILTER (WHERE sticker_type = 'top'),
    max(ends_at) FILTER (WHERE sticker_type = 'tez_sotiladi'),
    max(ends_at) FILTER (WHERE sticker_type = 'yaxshi_taklif'),
    max(ends_at) FILTER (WHERE sticker_type = 'narxi_tushirildi')
  INTO v_top, v_fast, v_good, v_drop
  FROM public.property_boosts
  WHERE property_id = p_property_id
    AND status = 'ACTIVE'
    AND ends_at > now();

  UPDATE public.properties
  SET top_until = v_top,
      fast_sale_until = v_fast,
      good_deal_until = v_good,
      price_drop_until = v_drop,
      top_priority_boost = CASE WHEN v_top IS NOT NULL THEN greatest(top_priority_boost, 1) ELSE 0 END,
      updated_at = now()
  WHERE id = p_property_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_sync_property_timers(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_sync_property_timers(TEXT) TO service_role;

-- 1b. Guard mon_request_refund against zero-amount orders (refunds.amount_uzs > 0 constraint)
CREATE OR REPLACE FUNCTION public.mon_request_refund(
  p_order_id uuid, p_reason text, p_initiated_by text, p_actor_id text, p_note text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_order public.payment_orders%ROWTYPE;
  v_id    uuid;
BEGIN
  SELECT * INTO v_order FROM public.payment_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  IF v_order.status <> 'PAID' THEN
    RAISE EXCEPTION 'MON:order_not_paid';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'MON:reason_required';
  END IF;
  IF v_order.final_amount_uzs <= 0 THEN
    PERFORM public.mon_release_promo(p_order_id);
    RETURN NULL;
  END IF;

  SELECT r.id INTO v_id FROM public.refunds r WHERE r.order_id = p_order_id AND r.status <> 'FAILED';
  IF FOUND THEN
    RETURN v_id;
  END IF;

  INSERT INTO public.refunds (order_id, amount_uzs, reason, initiated_by, note)
  VALUES (p_order_id, v_order.final_amount_uzs, p_reason, p_initiated_by, p_note)
  RETURNING id INTO v_id;

  PERFORM public.mon_audit(
    CASE p_initiated_by WHEN 'admin' THEN 'admin' WHEN 'customer' THEN 'customer' ELSE 'system' END,
    p_actor_id, 'refund.requested', 'refund', v_id::text, NULL,
    jsonb_build_object('order_id', p_order_id, 'amount', v_order.final_amount_uzs), p_reason);
  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_request_refund(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_request_refund(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- 2. Fix mon_settle_refund: enforce proof on SUCCEEDED too, purge cipher, set payment_orders='REFUNDED', support FAILED retry!
CREATE OR REPLACE FUNCTION public.mon_settle_refund(
  p_refund_id UUID,
  p_status TEXT,
  p_provider_ref TEXT,
  p_note TEXT,
  p_actor_type TEXT,
  p_actor_id TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_ref public.refunds%ROWTYPE;
  v_ok  BOOLEAN;
  v_now TIMESTAMPTZ := now();
  v_prop_id TEXT;
BEGIN
  SELECT * INTO v_ref FROM public.refunds WHERE id = p_refund_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;

  v_ok := CASE v_ref.status
            WHEN 'REQUESTED' THEN p_status IN ('PROCESSING', 'SUCCEEDED', 'FAILED', 'MANUAL_REQUIRED')
            WHEN 'PROCESSING' THEN p_status IN ('SUCCEEDED', 'FAILED', 'MANUAL_REQUIRED')
            WHEN 'MANUAL_REQUIRED' THEN p_status IN ('MANUAL_CONFIRMED', 'FAILED')
            WHEN 'FAILED' THEN p_status IN ('REQUESTED', 'PROCESSING')
            ELSE false
          END;
  IF NOT v_ok THEN
    RAISE EXCEPTION 'MON:invalid_transition';
  END IF;

  IF p_status IN ('SUCCEEDED', 'MANUAL_CONFIRMED') AND coalesce(btrim(p_provider_ref), '') = '' THEN
    RAISE EXCEPTION 'MON:reference_required';
  END IF;
  IF p_status = 'FAILED' AND coalesce(btrim(p_note), '') = '' THEN
    RAISE EXCEPTION 'MON:reason_required';
  END IF;

  UPDATE public.refunds
  SET status = p_status,
      provider_ref = coalesce(nullif(btrim(p_provider_ref), ''), provider_ref),
      note = coalesce(nullif(btrim(p_note), ''), note),
      failure_reason = CASE
        WHEN p_status = 'FAILED' THEN btrim(p_note)
        WHEN p_status IN ('REQUESTED', 'PROCESSING', 'SUCCEEDED', 'MANUAL_CONFIRMED') THEN NULL
        ELSE failure_reason
      END,
      retry_count = CASE WHEN v_ref.status = 'FAILED' THEN retry_count + 1 ELSE retry_count END,
      destination_card_cipher = CASE
        WHEN p_status IN ('SUCCEEDED', 'MANUAL_CONFIRMED') THEN NULL
        ELSE destination_card_cipher
      END,
      completed_at = CASE WHEN p_status IN ('SUCCEEDED', 'MANUAL_CONFIRMED', 'FAILED') THEN v_now ELSE completed_at END
  WHERE id = p_refund_id;

  IF p_status IN ('SUCCEEDED', 'MANUAL_CONFIRMED') THEN
    UPDATE public.payment_orders
    SET status = 'REFUNDED',
        refunded_at = v_now,
        status_reason = coalesce(nullif(btrim(p_note), ''), 'refund_completed')
    WHERE id = v_ref.order_id;

    UPDATE public.payment_order_items
    SET activation_status = 'cancelled_for_refund'
    WHERE order_id = v_ref.order_id AND activation_status IN ('pending_payment', 'pending_publish', 'active');

    SELECT coalesce(b.property_id, o.parent_property_id) INTO v_prop_id
    FROM public.payment_orders o
    LEFT JOIN public.property_boosts b ON (b.id = o.boost_id OR b.order_id = o.id)
    WHERE o.id = v_ref.order_id
    LIMIT 1;

    UPDATE public.property_boosts
    SET status = 'REVOKED', admin_note = coalesce(admin_note, 'refunded')
    WHERE (
      id = (SELECT o.boost_id FROM public.payment_orders o WHERE o.id = v_ref.order_id)
      OR order_id = v_ref.order_id
    )
      AND status IN ('ACTIVE', 'PENDING_APPROVAL');

    IF v_prop_id IS NOT NULL THEN
      PERFORM public.mon_sync_property_timers(v_prop_id);
    END IF;
  END IF;

  PERFORM public.mon_audit(
    p_actor_type, p_actor_id, 'refund.' || lower(p_status), 'refund', p_refund_id::text,
    jsonb_build_object('status', v_ref.status),
    jsonb_build_object('status', p_status, 'provider_ref', p_provider_ref, 'order_id', v_ref.order_id),
    p_note
  );
  RETURN p_status;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_settle_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_settle_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- 3. Currency-aware 14-day Anti-Fake Price Drop Validation RPC
CREATE OR REPLACE FUNCTION public.mon_validate_price_drop(
  p_property_id TEXT,
  p_new_price NUMERIC,
  p_currency TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_prop public.properties%ROWTYPE;
  v_cur TEXT;
  v_old_price NUMERIC;
  v_min_14d NUMERIC;
BEGIN
  SELECT * INTO v_prop FROM public.properties WHERE id = p_property_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PROPERTY_NOT_FOUND', 'message', 'E''lon topilmadi.');
  END IF;

  v_cur := upper(coalesce(nullif(btrim(p_currency), ''), v_prop.currency, 'UZS'));
  IF v_cur <> upper(v_prop.currency) THEN
    RETURN jsonb_build_object('ok', false, 'code', 'CURRENCY_MATCH_ERR', 'message', 'Narx pasayishi e''lonning asl valyutasida bo''lishi shart.');
  END IF;

  v_old_price := coalesce(
    CASE WHEN v_cur = 'USD' THEN NULLIF(v_prop.price_usd, 0) ELSE NULLIF(v_prop.price_uzs, 0) END,
    NULLIF(v_prop.price, 0)
  );
  IF p_new_price IS NULL OR p_new_price <= 0 OR v_old_price IS NULL OR p_new_price >= v_old_price THEN
    RETURN jsonb_build_object('ok', false, 'code', 'PRICE_NOT_LOWER', 'message', 'Yangi narx avvalgi narxdan past bo''lishi shart.');
  END IF;

  SELECT min(least(h.previous_amount, h.new_amount))
  INTO v_min_14d
  FROM public.property_price_history h
  WHERE h.property_id = p_property_id
    AND h.currency = v_cur
    AND h.changed_at >= now() - interval '14 days';

  IF v_min_14d IS NOT NULL AND p_new_price >= v_min_14d THEN
    RETURN jsonb_build_object(
      'ok', false,
      'code', 'SUSPICIOUS_FAKE_PRICE_DROP',
      'message', '14 kun ichidagi sun''iy narx oshirish aniqlandi: yangi narx 14 kunlik eng past narxdan ham past bo''lishi kerak.'
    );
  END IF;

  RETURN jsonb_build_object('ok', true, 'old_price', v_old_price, 'new_price', p_new_price, 'currency', v_cur);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_validate_price_drop(TEXT, NUMERIC, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_validate_price_drop(TEXT, NUMERIC, TEXT) TO service_role;

-- 4. Upgrade mon_quote to also support 1-day daily sticker rate fallback (3/7/30 days) & max_discount_uzs cap
CREATE OR REPLACE FUNCTION public.mon_quote(
  p_account_id    UUID,
  p_service       TEXT,
  p_sticker_type  TEXT,
  p_duration_days INTEGER,
  p_promo_code    TEXT,
  p_lock          BOOLEAN DEFAULT false,
  p_listing_tier  TEXT DEFAULT 'standard'
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_plan               public.pricing_plans%ROWTYPE;
  v_promo              public.promo_codes%ROWTYPE;
  v_code               TEXT := upper(btrim(coalesce(p_promo_code, '')));
  v_tier               TEXT := CASE WHEN p_service = 'listing' THEN coalesce(p_listing_tier, 'standard') END;
  v_base               BIGINT;
  v_promo_discount     BIGINT := 0;
  v_promo_error        TEXT;
  v_promotion_id       UUID;
  v_promotion_name     TEXT;
  v_promotion_discount BIGINT := 0;
  v_discount           BIGINT := 0;
  v_source             TEXT;
  v_used               INTEGER;
  v_eff_days           INTEGER := p_duration_days;
BEGIN
  IF v_tier IS NOT NULL AND v_tier NOT IN ('standard', 'premium') THEN
    RETURN jsonb_build_object('ok', false, 'reason', 'invalid_tier');
  END IF;

  SELECT * INTO v_plan
  FROM public.pricing_plans
  WHERE is_active
    AND service = p_service
    AND listing_tier IS NOT DISTINCT FROM v_tier
    AND sticker_type IS NOT DISTINCT FROM (CASE WHEN p_service = 'sticker' THEN p_sticker_type END)
    AND duration_days IS NOT DISTINCT FROM (CASE WHEN p_service = 'sticker' THEN p_duration_days END)
  LIMIT 1;

  IF FOUND THEN
    v_base := v_plan.price_uzs;
  ELSIF p_service = 'sticker' AND p_duration_days IN (3, 7, 30) THEN
    SELECT * INTO v_plan
    FROM public.pricing_plans
    WHERE is_active
      AND service = 'sticker'
      AND sticker_type = p_sticker_type
      AND duration_days = 1
    LIMIT 1;
    IF NOT FOUND THEN
      RETURN jsonb_build_object('ok', false, 'reason', 'no_price');
    END IF;
    v_base := coalesce(v_plan.daily_price_uzs, v_plan.price_uzs) * p_duration_days;
  ELSE
    RETURN jsonb_build_object('ok', false, 'reason', 'no_price');
  END IF;

  SELECT p.id, p.name,
         CASE WHEN p.discount_type = 'percent' THEN (v_base * p.discount_value) / 100 ELSE p.discount_value END
  INTO v_promotion_id, v_promotion_name, v_promotion_discount
  FROM public.promotions p
  WHERE p.is_active AND p_service = ANY (p.services) AND now() >= p.starts_at AND now() < p.ends_at
  ORDER BY 3 DESC
  LIMIT 1;
  v_promotion_discount := coalesce(v_promotion_discount, 0);

  IF v_code <> '' THEN
    IF p_lock THEN
      SELECT * INTO v_promo FROM public.promo_codes WHERE code = v_code FOR UPDATE;
    ELSE
      SELECT * INTO v_promo FROM public.promo_codes WHERE code = v_code;
    END IF;

    IF NOT FOUND OR NOT v_promo.is_active THEN
      v_promo_error := 'invalid';
    ELSIF v_promo.starts_at IS NOT NULL AND now() < v_promo.starts_at THEN
      v_promo_error := 'not_started';
    ELSIF v_promo.ends_at IS NOT NULL AND now() >= v_promo.ends_at THEN
      v_promo_error := 'expired';
    ELSIF NOT (p_service = ANY (v_promo.services))
       OR (p_service = 'sticker' AND v_promo.sticker_types IS NOT NULL
           AND NOT (p_sticker_type = ANY (v_promo.sticker_types))) THEN
      v_promo_error := 'not_applicable';
    ELSIF v_base < v_promo.min_order_uzs THEN
      v_promo_error := 'min_order';
    ELSE
      IF v_promo.max_uses IS NOT NULL THEN
        SELECT count(*) INTO v_used FROM public.promo_redemptions r
        WHERE r.promo_code_id = v_promo.id AND r.state IN ('reserved', 'consumed');
        IF v_used >= v_promo.max_uses THEN
          v_promo_error := 'limit_reached';
        END IF;
      END IF;
      IF v_promo_error IS NULL AND p_account_id IS NOT NULL THEN
        SELECT count(*) INTO v_used FROM public.promo_redemptions r
        WHERE r.promo_code_id = v_promo.id AND r.account_id = p_account_id AND r.state IN ('reserved', 'consumed');
        IF v_used >= v_promo.per_account_limit THEN
          v_promo_error := 'already_used';
        END IF;
      END IF;
      IF v_promo_error IS NULL THEN
        v_promo_discount := CASE WHEN v_promo.discount_type IN ('percent')
                                 THEN (v_base * v_promo.discount_value) / 100
                                 ELSE v_promo.discount_value END;
        IF v_promo.discount_type = 'percent' AND v_promo.max_discount_uzs IS NOT NULL THEN
          v_promo_discount := least(v_promo_discount, v_promo.max_discount_uzs);
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_promo_discount > 0 AND v_promo_discount >= v_promotion_discount THEN
    v_discount := v_promo_discount;
    v_source := 'promo_code';
  ELSIF v_promotion_discount > 0 THEN
    v_discount := v_promotion_discount;
    v_source := 'promotion';
  END IF;
  v_discount := least(v_discount, greatest(0, v_base - 1));
  IF v_discount <= 0 THEN
    v_discount := 0;
    v_source := NULL;
  END IF;

  RETURN jsonb_build_object(
    'ok', true,
    'plan_id', v_plan.id,
    'plan', jsonb_build_object('service', v_plan.service, 'listing_tier', v_plan.listing_tier,
                               'sticker_type', p_sticker_type,
                               'duration_days', CASE WHEN p_service = 'sticker' THEN v_eff_days ELSE v_plan.duration_days END,
                               'price_uzs', v_base),
    'base', v_base,
    'discount', v_discount,
    'final', v_base - v_discount,
    'discount_source', v_source,
    'promo_code_id', CASE WHEN v_source = 'promo_code' THEN v_promo.id END,
    'promo_error', v_promo_error,
    'promo_not_applied', (v_promo_error IS NULL AND v_promo_discount > 0 AND v_source = 'promotion'),
    'promotion_id', CASE WHEN v_source = 'promotion' THEN v_promotion_id END,
    'promotion_name', CASE WHEN v_source = 'promotion' THEN v_promotion_name END
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_quote(UUID, TEXT, TEXT, INTEGER, TEXT, BOOLEAN, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_quote(UUID, TEXT, TEXT, INTEGER, TEXT, BOOLEAN, TEXT) TO service_role;

-- 4b. Keep daily_price_uzs / allowed_days synced when admin updates a 1-day sticker tariff
CREATE OR REPLACE FUNCTION public.mon_set_price(
  p_service TEXT,
  p_sticker_type TEXT,
  p_duration_days INTEGER,
  p_price_uzs BIGINT,
  p_actor_id TEXT,
  p_listing_tier TEXT DEFAULT NULL::TEXT
)
RETURNS UUID
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_old     public.pricing_plans%ROWTYPE;
  v_id      UUID;
  v_tier    TEXT := CASE WHEN p_service = 'listing' THEN coalesce(p_listing_tier, 'standard') END;
  v_sticker TEXT := CASE WHEN p_service = 'sticker' THEN p_sticker_type END;
  v_days    INTEGER := CASE WHEN p_service = 'sticker' THEN p_duration_days END;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtextextended(
    'mon_price:' || p_service || ':' || coalesce(v_tier, '') || ':' || coalesce(v_sticker, '') || ':' || coalesce(v_days, 0), 0));
  SELECT * INTO v_old FROM public.pricing_plans
  WHERE is_active AND service = p_service
    AND listing_tier IS NOT DISTINCT FROM v_tier
    AND sticker_type IS NOT DISTINCT FROM v_sticker AND duration_days IS NOT DISTINCT FROM v_days
  FOR UPDATE;
  IF FOUND THEN
    UPDATE public.pricing_plans SET is_active = false WHERE id = v_old.id;
  END IF;
  INSERT INTO public.pricing_plans (
    service, listing_tier, sticker_type, duration_days, price_uzs,
    daily_price_uzs, allowed_days, is_active
  ) VALUES (
    p_service, v_tier, v_sticker, v_days, p_price_uzs,
    CASE WHEN p_service = 'sticker' AND v_days = 1 THEN p_price_uzs ELSE NULL END,
    CASE WHEN p_service = 'sticker' AND v_days = 1 THEN ARRAY[3, 7, 30] ELSE NULL END,
    true
  )
  RETURNING id INTO v_id;
  PERFORM public.mon_audit('admin', p_actor_id, 'price.set', 'pricing_plan', v_id::text,
    CASE WHEN v_old.id IS NOT NULL THEN jsonb_build_object('plan_id', v_old.id, 'price_uzs', v_old.price_uzs) END,
    jsonb_build_object('service', p_service, 'listing_tier', v_tier, 'sticker_type', v_sticker,
                       'duration_days', v_days, 'price_uzs', p_price_uzs));
  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_set_price(TEXT, TEXT, INTEGER, BIGINT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_set_price(TEXT, TEXT, INTEGER, BIGINT, TEXT, TEXT) TO service_role;

-- 5. Hardened Multi-Item Bundle Order Creation RPC
CREATE OR REPLACE FUNCTION public.mon_create_bundle_order(
  p_account_id UUID,
  p_submission_id UUID DEFAULT NULL,
  p_parent_property_id TEXT DEFAULT NULL,
  p_order_kind TEXT DEFAULT 'initial',
  p_listing_tier TEXT DEFAULT 'standard',
  p_use_free_standard BOOLEAN DEFAULT false,
  p_addons JSONB DEFAULT '[]'::jsonb,
  p_promo_code TEXT DEFAULT NULL,
  p_new_price_drop NUMERIC DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_account public.customer_accounts%ROWTYPE;
  v_sub public.listing_submissions%ROWTYPE;
  v_prop public.properties%ROWTYPE;
  v_has_tg BOOLEAN;
  v_free_used INTEGER;
  v_free_claim_id UUID;
  v_tier TEXT := coalesce(p_listing_tier, 'standard');
  v_listing_charge BIGINT := 0;
  v_base_total BIGINT := 0;
  v_addon JSONB;
  v_code TEXT;
  v_days INTEGER;
  v_daily BIGINT;
  v_tier_price BIGINT;
  v_promo public.promo_codes%ROWTYPE;
  v_promo_upper TEXT := upper(btrim(coalesce(p_promo_code, '')));
  v_promo_eligible BIGINT := 0;
  v_promo_disc BIGINT := 0;
  v_camp_id UUID;
  v_camp RECORD;
  v_camp_eligible BIGINT := 0;
  v_camp_disc BIGINT := 0;
  v_discount BIGINT := 0;
  v_discount_source TEXT;
  v_final BIGINT := 0;
  v_order public.payment_orders%ROWTYPE;
  v_ttl INTEGER := greatest(coalesce((public.mon_settings() ->> 'order_ttl_minutes')::integer, 2880), 5);
  v_drop_check JSONB;
  v_used_cnt INTEGER;
  v_addon_cnt INTEGER := 0;
  v_settings JSONB := public.mon_settings();
  v_free_limit INTEGER := coalesce((v_settings ->> 'free_listing_limit')::integer, 1);
  v_free_per30 INTEGER := coalesce((v_settings ->> 'free_submissions_per_30_days')::integer, 3);
  v_free_recent INTEGER := 0;
  v_phone_conflict BOOLEAN := false;
  v_open_order public.payment_orders%ROWTYPE;
  v_seen_stickers TEXT[] := '{}'::text[];
BEGIN
  IF NOT coalesce((v_settings ->> 'enabled')::boolean, false) THEN
    RAISE EXCEPTION 'MON:monetization_disabled';
  END IF;
  IF p_order_kind NOT IN ('initial', 'upgrade_boost', 'renewal', 'repost') THEN
    RAISE EXCEPTION 'MON:invalid_order_kind';
  END IF;
  IF v_tier NOT IN ('standard', 'premium') THEN
    RAISE EXCEPTION 'MON:invalid_tier';
  END IF;
  IF p_order_kind = 'initial' AND p_submission_id IS NULL THEN
    RAISE EXCEPTION 'MON:submission_required';
  END IF;
  IF p_order_kind IN ('upgrade_boost', 'renewal', 'repost') AND p_parent_property_id IS NULL THEN
    RAISE EXCEPTION 'MON:property_required';
  END IF;

  SELECT * INTO v_account FROM public.customer_accounts WHERE id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:account_not_found';
  END IF;
  IF v_account.status <> 'active' THEN
    RAISE EXCEPTION 'MON:account_blocked';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.customer_identities ci
    WHERE ci.account_id = p_account_id AND ci.provider = 'telegram' AND ci.phone_verified = true
  ) INTO v_has_tg;
  IF NOT v_has_tg THEN
    RAISE EXCEPTION 'MON:telegram_registration_required';
  END IF;

  -- Strict ownership verification on submission & parent property (IDOR prevention)
  IF p_submission_id IS NOT NULL THEN
    SELECT * INTO v_sub FROM public.listing_submissions WHERE id = p_submission_id FOR UPDATE;
    IF NOT FOUND OR v_sub.account_id <> p_account_id THEN
      RAISE EXCEPTION 'MON:forbidden_submission';
    END IF;
    SELECT * INTO v_open_order FROM public.payment_orders po
    WHERE po.submission_id = p_submission_id
      AND po.status IN ('PENDING', 'RECEIPT_SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED')
    ORDER BY po.created_at DESC LIMIT 1 FOR UPDATE;
    IF FOUND THEN
      IF v_open_order.status = 'PENDING' AND v_open_order.expires_at <= now() THEN
        PERFORM public.mon_expire_order(v_open_order.id);
      ELSE
        RAISE EXCEPTION 'MON:already_pending';
      END IF;
    END IF;
  END IF;

  IF p_parent_property_id IS NOT NULL THEN
    SELECT * INTO v_prop FROM public.properties WHERE id = p_parent_property_id FOR UPDATE;
    IF NOT FOUND OR v_prop.owner_account_id IS DISTINCT FROM p_account_id THEN
      RAISE EXCEPTION 'MON:forbidden_property';
    END IF;
    IF p_order_kind = 'upgrade_boost' AND v_prop.status IS DISTINCT FROM 'published' THEN
      RAISE EXCEPTION 'MON:not_published';
    END IF;
  END IF;

  -- Lifetime 1x free Standard check (only on initial Standard submission, excludes paid statuses)
  IF p_use_free_standard THEN
    IF p_order_kind <> 'initial' OR v_tier <> 'standard' OR p_submission_id IS NULL THEN
      RAISE EXCEPTION 'MON:free_standard_only_initial';
    END IF;
    IF NOT coalesce((v_settings ->> 'free_first_listing_enabled')::boolean, true) THEN
      RAISE EXCEPTION 'MON:free_listing_already_used';
    END IF;
    IF EXISTS (
      SELECT 1 FROM public.free_listing_claims fc
      WHERE fc.submission_id = p_submission_id AND fc.state = 'consumed'
    ) THEN
      RAISE EXCEPTION 'MON:free_claim_conflict';
    END IF;
    IF v_sub.contact_phone IS NOT NULL THEN
      PERFORM pg_advisory_xact_lock(hashtextextended('mon_free_phone:' || v_sub.contact_phone, 0));
      SELECT EXISTS (
        SELECT 1 FROM public.free_listing_claims fc
        WHERE fc.phone_e164 = v_sub.contact_phone
          AND fc.account_id IS DISTINCT FROM p_account_id
          AND fc.state IN ('reserved', 'consumed')
      ) INTO v_phone_conflict;
      IF v_phone_conflict THEN
        RAISE EXCEPTION 'MON:free_listing_already_used';
      END IF;
    END IF;
    SELECT count(*) FILTER (WHERE fc.state IN ('reserved', 'consumed')),
           count(*) FILTER (WHERE fc.created_at > now() - interval '30 days')
    INTO v_free_used, v_free_recent
    FROM public.free_listing_claims fc
    WHERE fc.account_id = p_account_id
      AND fc.submission_id IS DISTINCT FROM p_submission_id;
    IF v_free_used >= v_free_limit OR v_free_recent >= v_free_per30 THEN
      RAISE EXCEPTION 'MON:free_listing_already_used';
    END IF;

    INSERT INTO public.free_listing_claims (account_id, submission_id, phone_e164, phone_verified, state)
    VALUES (p_account_id, p_submission_id, v_sub.contact_phone, coalesce(v_sub.phone_verified, true), 'reserved')
    ON CONFLICT (submission_id) DO UPDATE
      SET state = 'reserved', settled_at = NULL
      WHERE public.free_listing_claims.account_id = p_account_id
        AND public.free_listing_claims.state IN ('released', 'reserved')
    RETURNING id INTO v_free_claim_id;

    IF v_free_claim_id IS NULL THEN
      RAISE EXCEPTION 'MON:free_claim_conflict';
    END IF;
  END IF;

  -- Prevent duplicate open orders on parent property or duplicate pending sticker boosts
  IF p_parent_property_id IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM public.payment_orders po
      WHERE po.parent_property_id = p_parent_property_id
        AND po.order_kind = p_order_kind
        AND po.status IN ('PENDING', 'RECEIPT_SUBMITTED', 'UNDER_REVIEW', 'INFO_REQUESTED')
        AND po.expires_at > now()
    ) THEN
      RAISE EXCEPTION 'MON:already_pending';
    END IF;
  END IF;

  -- Compute base listing / renewal / repost tier price
  IF p_order_kind IN ('initial', 'renewal', 'repost') AND NOT p_use_free_standard THEN
    SELECT pp.price_uzs INTO v_tier_price
    FROM public.pricing_plans pp
    WHERE pp.is_active = true AND pp.service = 'listing' AND pp.listing_tier = v_tier
    LIMIT 1;
    IF v_tier_price IS NULL THEN
      RAISE EXCEPTION 'MON:missing_listing_plan';
    END IF;
    v_listing_charge := v_tier_price;
    v_base_total := v_base_total + v_listing_charge;
  END IF;

  -- Validate addons array and 14-day price drop rules before insert
  FOR v_addon IN SELECT * FROM jsonb_array_elements(coalesce(p_addons, '[]'::jsonb)) LOOP
    v_addon_cnt := v_addon_cnt + 1;
    v_code := v_addon ->> 'sticker_type';
    v_days := (v_addon ->> 'duration_days')::integer;
    IF v_code NOT IN ('top', 'tez_sotiladi', 'yaxshi_taklif', 'narxi_tushirildi') THEN
      RAISE EXCEPTION 'MON:invalid_sticker_type';
    END IF;
    IF v_code = ANY(v_seen_stickers) THEN
      RAISE EXCEPTION 'MON:duplicate_sticker';
    END IF;
    v_seen_stickers := array_append(v_seen_stickers, v_code);
    IF v_days NOT IN (3, 7, 30) THEN
      RAISE EXCEPTION 'MON:invalid_duration_days';
    END IF;
    IF p_parent_property_id IS NOT NULL AND EXISTS (
      SELECT 1 FROM public.property_boosts b
      WHERE b.property_id = p_parent_property_id
        AND b.sticker_type = v_code
        AND b.status IN ('AWAITING_PAYMENT', 'PENDING_APPROVAL')
    ) THEN
      RAISE EXCEPTION 'MON:already_pending';
    END IF;
    IF v_code = 'narxi_tushirildi' THEN
      IF p_parent_property_id IS NULL OR p_new_price_drop IS NULL THEN
        RAISE EXCEPTION 'MON:price_drop_requires_existing_property';
      END IF;
      v_drop_check := public.mon_validate_price_drop(p_parent_property_id, p_new_price_drop, NULL);
      IF NOT coalesce((v_drop_check ->> 'ok')::boolean, false) THEN
        RAISE EXCEPTION 'MON:%', coalesce(v_drop_check ->> 'code', 'PRICE_DROP_INVALID');
      END IF;
    END IF;

    SELECT coalesce(pp.daily_price_uzs, pp.price_uzs) INTO v_daily
    FROM public.pricing_plans pp
    WHERE pp.is_active = true AND pp.service = 'sticker' AND pp.sticker_type = v_code AND pp.duration_days = 1
    LIMIT 1;
    IF v_daily IS NULL THEN
      SELECT (pp.price_uzs / v_days)::bigint INTO v_daily
      FROM public.pricing_plans pp
      WHERE pp.is_active = true AND pp.service = 'sticker' AND pp.sticker_type = v_code AND pp.duration_days = v_days
      LIMIT 1;
    END IF;
    IF v_daily IS NULL THEN
      RAISE EXCEPTION 'MON:missing_sticker_daily_plan';
    END IF;
    v_base_total := v_base_total + (v_daily * v_days);
  END LOOP;

  IF p_order_kind = 'upgrade_boost' AND v_addon_cnt = 0 THEN
    RAISE EXCEPTION 'MON:addons_required';
  END IF;

  -- Per-line Promo Code eligibility + cap
  IF v_promo_upper <> '' AND v_base_total > 0 THEN
    SELECT * INTO v_promo FROM public.promo_codes WHERE code = v_promo_upper FOR UPDATE;
    IF NOT FOUND OR NOT v_promo.is_active THEN
      RAISE EXCEPTION 'MON:promo_invalid';
    END IF;
    IF (v_promo.starts_at IS NOT NULL AND now() < v_promo.starts_at)
       OR (v_promo.ends_at IS NOT NULL AND now() >= v_promo.ends_at) THEN
      RAISE EXCEPTION 'MON:promo_expired';
    END IF;
    IF v_base_total < v_promo.min_order_uzs THEN
      RAISE EXCEPTION 'MON:promo_min_order';
    END IF;
    IF v_promo.max_uses IS NOT NULL THEN
      SELECT count(*) INTO v_used_cnt FROM public.promo_redemptions r
      WHERE r.promo_code_id = v_promo.id AND r.state IN ('reserved', 'consumed');
      IF v_used_cnt >= v_promo.max_uses THEN
        RAISE EXCEPTION 'MON:promo_limit_reached';
      END IF;
    END IF;
    SELECT count(*) INTO v_used_cnt FROM public.promo_redemptions r
    WHERE r.promo_code_id = v_promo.id AND r.account_id = p_account_id AND r.state IN ('reserved', 'consumed');
    IF v_used_cnt >= v_promo.per_account_limit THEN
      RAISE EXCEPTION 'MON:promo_already_used';
    END IF;

    IF v_listing_charge > 0 AND ('listing' = ANY(v_promo.services) OR p_order_kind = ANY(v_promo.services) OR 'bundle' = ANY(v_promo.services)) THEN
      v_promo_eligible := v_promo_eligible + v_listing_charge;
    END IF;

    FOR v_addon IN SELECT * FROM jsonb_array_elements(coalesce(p_addons, '[]'::jsonb)) LOOP
      v_code := v_addon ->> 'sticker_type';
      v_days := (v_addon ->> 'duration_days')::integer;
      SELECT coalesce(pp.daily_price_uzs, pp.price_uzs) INTO v_daily
      FROM public.pricing_plans pp
      WHERE pp.is_active = true AND pp.service = 'sticker' AND pp.sticker_type = v_code AND pp.duration_days = 1
      LIMIT 1;
      IF v_daily IS NULL THEN
        SELECT (pp.price_uzs / v_days)::bigint INTO v_daily
        FROM public.pricing_plans pp
        WHERE pp.is_active = true AND pp.service = 'sticker' AND pp.sticker_type = v_code AND pp.duration_days = v_days
        LIMIT 1;
      END IF;
      IF ('sticker' = ANY(v_promo.services) OR 'bundle' = ANY(v_promo.services) OR p_order_kind = ANY(v_promo.services))
         AND (v_promo.sticker_types IS NULL OR v_code = ANY(v_promo.sticker_types)) THEN
        v_promo_eligible := v_promo_eligible + coalesce(v_daily * v_days, 0);
      END IF;
    END LOOP;

    IF v_promo_eligible <= 0 THEN
      RAISE EXCEPTION 'MON:promo_not_applicable';
    END IF;

    IF v_promo.discount_type = 'percent' THEN
      v_promo_disc := (v_promo_eligible * v_promo.discount_value) / 100;
      IF v_promo.max_discount_uzs IS NOT NULL THEN
        v_promo_disc := least(v_promo_disc, v_promo.max_discount_uzs);
      END IF;
    ELSE
      v_promo_disc := least(v_promo.discount_value, v_promo_eligible);
    END IF;
  END IF;

  -- Single active campaign per-line eligibility
  IF v_base_total > 0 THEN
    SELECT * INTO v_camp
    FROM public.promotions p
    WHERE p.is_active = true AND now() >= p.starts_at AND now() < p.ends_at
    LIMIT 1;
    IF FOUND THEN
      v_camp_id := v_camp.id;
      IF v_listing_charge > 0 AND ('listing' = ANY(v_camp.services) OR p_order_kind = ANY(v_camp.services) OR 'bundle' = ANY(v_camp.services)) THEN
        v_camp_eligible := v_camp_eligible + v_listing_charge;
      END IF;
      IF ('sticker' = ANY(v_camp.services) OR 'bundle' = ANY(v_camp.services) OR p_order_kind = ANY(v_camp.services)) THEN
        v_camp_eligible := v_camp_eligible + greatest(0, v_base_total - v_listing_charge);
      END IF;
      IF v_camp_eligible > 0 THEN
        IF v_camp.discount_type = 'percent' THEN
          v_camp_disc := (v_camp_eligible * v_camp.discount_value) / 100;
        ELSE
          v_camp_disc := least(v_camp.discount_value, v_camp_eligible);
        END IF;
      END IF;
    END IF;
  END IF;

  IF v_promo_disc > 0 AND v_promo_disc >= coalesce(v_camp_disc, 0) THEN
    v_discount := least(v_promo_disc, v_base_total);
    v_discount_source := 'promo_code';
  ELSIF coalesce(v_camp_disc, 0) > 0 THEN
    v_discount := least(v_camp_disc, v_base_total);
    v_discount_source := 'promotion';
  END IF;

  v_final := greatest(0, v_base_total - v_discount);

  INSERT INTO public.payment_orders (
    account_id, service, order_kind, submission_id, parent_property_id, free_claim_id,
    plan_snapshot, base_amount_uzs, discount_uzs, final_amount_uzs,
    promo_code_id, promotion_id, discount_source, status, expires_at, paid_at
  ) VALUES (
    p_account_id,
    CASE WHEN p_order_kind IN ('renewal', 'repost') THEN p_order_kind ELSE 'bundle' END,
    p_order_kind, p_submission_id, p_parent_property_id, v_free_claim_id,
    jsonb_build_object(
      'listing_tier', v_tier,
      'free_standard', p_use_free_standard,
      'addons', p_addons,
      'new_price_drop', p_new_price_drop
    ),
    v_base_total, v_discount, v_final,
    CASE WHEN v_discount_source = 'promo_code' THEN v_promo.id END,
    CASE WHEN v_discount_source = 'promotion' THEN v_camp_id END,
    v_discount_source,
    CASE WHEN v_final = 0 THEN 'PAID' ELSE 'PENDING' END,
    now() + make_interval(mins => v_ttl),
    CASE WHEN v_final = 0 THEN now() ELSE NULL END
  ) RETURNING * INTO v_order;

  IF p_order_kind IN ('initial', 'renewal', 'repost') THEN
    INSERT INTO public.payment_order_items (
      order_id, item_type, listing_tier, duration_days, unit_price_uzs, line_total_uzs, activation_status,
      plan_snapshot
    ) VALUES (
      v_order.id,
      CASE WHEN p_order_kind = 'renewal' THEN 'renewal' WHEN p_order_kind = 'repost' THEN 'repost' ELSE 'listing_tier' END,
      v_tier, 30, coalesce(v_tier_price, 0), CASE WHEN p_use_free_standard THEN 0 ELSE coalesce(v_tier_price, 0) END,
      CASE WHEN v_final = 0 THEN 'pending_publish' ELSE 'pending_payment' END,
      jsonb_build_object('free_standard', p_use_free_standard)
    );
  END IF;

  FOR v_addon IN SELECT * FROM jsonb_array_elements(coalesce(p_addons, '[]'::jsonb)) LOOP
    v_code := v_addon ->> 'sticker_type';
    v_days := (v_addon ->> 'duration_days')::integer;
    SELECT coalesce(pp.daily_price_uzs, pp.price_uzs) INTO v_daily
    FROM public.pricing_plans pp
    WHERE pp.is_active = true AND pp.service = 'sticker' AND pp.sticker_type = v_code AND pp.duration_days = 1
    LIMIT 1;
    IF v_daily IS NULL THEN
      SELECT (pp.price_uzs / v_days)::bigint INTO v_daily
      FROM public.pricing_plans pp
      WHERE pp.is_active = true AND pp.service = 'sticker' AND pp.sticker_type = v_code AND pp.duration_days = v_days
      LIMIT 1;
    END IF;
    INSERT INTO public.payment_order_items (
      order_id, item_type, sticker_type, duration_days, daily_price_uzs, unit_price_uzs, line_total_uzs,
      activation_status, plan_snapshot
    ) VALUES (
      v_order.id, 'sticker', v_code, v_days, v_daily, v_daily, v_daily * v_days,
      CASE WHEN v_final = 0 THEN 'pending_publish' ELSE 'pending_payment' END,
      jsonb_build_object('daily_price_uzs', v_daily, 'duration_days', v_days)
    );
  END LOOP;

  IF v_order.promo_code_id IS NOT NULL AND v_discount > 0 THEN
    INSERT INTO public.promo_redemptions (promo_code_id, order_id, account_id, discount_uzs, state)
    VALUES (v_order.promo_code_id, v_order.id, p_account_id, v_discount, CASE WHEN v_final = 0 THEN 'consumed' ELSE 'reserved' END);
  END IF;

  IF v_final = 0 AND p_submission_id IS NOT NULL THEN
    UPDATE public.listing_submissions
    SET moderation_status = 'PENDING_REVIEW', submitted_at = coalesce(submitted_at, now())
    WHERE id = p_submission_id AND moderation_status = 'AWAITING_PAYMENT';
  END IF;

  PERFORM public.mon_audit('customer', p_account_id::text, 'bundle_order.created', 'payment_order', v_order.id::text, NULL,
    jsonb_build_object('order_kind', p_order_kind, 'base', v_base_total, 'discount', v_discount, 'final', v_final));

  RETURN jsonb_build_object(
    'ok', true, 'order_id', v_order.id, 'status', v_order.status,
    'base_amount_uzs', v_base_total, 'discount_uzs', v_discount, 'final_amount_uzs', v_final,
    'discount_source', v_discount_source, 'free_claim_id', v_free_claim_id
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_create_bundle_order(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, JSONB, TEXT, NUMERIC) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_create_bundle_order(UUID, UUID, TEXT, TEXT, TEXT, BOOLEAN, JSONB, TEXT, NUMERIC) TO service_role;

-- 6. Extend mon_review_payment for bundle / renewal / repost orders (manual card receipt approval)
CREATE OR REPLACE FUNCTION public.mon_review_payment(p_order_id UUID, p_action TEXT, p_note TEXT, p_actor_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_order   public.payment_orders%ROWTYPE;
  v_receipt public.payment_receipts%ROWTYPE;
  v_new     TEXT;
  v_count   INTEGER := 0;
  v_refund  UUID;
  v_target  TEXT := 'ok';
  v_item    public.payment_order_items%ROWTYPE;
  v_prop_title TEXT;
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  SELECT * INTO v_order FROM public.payment_orders WHERE id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  IF v_order.status = 'PAID' THEN
    RAISE EXCEPTION 'MON:already_paid';
  END IF;
  IF v_order.status NOT IN ('RECEIPT_SUBMITTED', 'UNDER_REVIEW') THEN
    RAISE EXCEPTION 'MON:nothing_to_review';
  END IF;
  SELECT * INTO v_receipt FROM public.payment_receipts
  WHERE order_id = v_order.id AND state = 'submitted' ORDER BY created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:nothing_to_review';
  END IF;

  IF p_action = 'start' THEN
    IF v_order.status = 'UNDER_REVIEW' THEN
      RETURN jsonb_build_object('status', 'UNDER_REVIEW', 'changed', false);
    END IF;
    v_new := 'UNDER_REVIEW';
    UPDATE public.payment_orders SET status = v_new WHERE id = v_order.id;
    INSERT INTO public.payment_reviews (order_id, receipt_id, actor_id, decision) VALUES (v_order.id, v_receipt.id, p_actor_id, 'started');

  ELSIF p_action = 'approve' THEN
    v_new := 'PAID';
    INSERT INTO public.payment_transactions (order_id, provider, provider_txn_id, amount_uzs, state, raw)
    VALUES (v_order.id, 'manual_card', 'receipt:' || v_receipt.id::text, v_order.final_amount_uzs, 'performed',
            jsonb_build_object('receipt_id', v_receipt.id, 'sha256', v_receipt.sha256, 'payment_method_id', v_receipt.payment_method_id,
                               'card', v_receipt.card_snapshot, 'approved_by', p_actor_id));
    UPDATE public.payment_orders
    SET status = v_new, paid_at = now(), provider = 'manual_card', status_reason = NULL,
        reviewed_at = now(), reviewed_by = p_actor_id
    WHERE id = v_order.id;
    UPDATE public.payment_receipts SET state = 'accepted' WHERE id = v_receipt.id;
    UPDATE public.promo_redemptions SET state = 'consumed', settled_at = now()
    WHERE order_id = v_order.id AND state = 'reserved';
    UPDATE public.payment_order_items SET activation_status = 'pending_publish'
    WHERE order_id = v_order.id AND activation_status = 'pending_payment';

    IF v_order.submission_id IS NOT NULL THEN
      UPDATE public.listing_submissions SET moderation_status = 'PENDING_REVIEW', submitted_at = now()
      WHERE id = v_order.submission_id AND moderation_status = 'AWAITING_PAYMENT';
      GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSIF v_order.boost_id IS NOT NULL THEN
      UPDATE public.property_boosts SET status = 'PENDING_APPROVAL'
      WHERE id = v_order.boost_id AND status = 'AWAITING_PAYMENT';
      GET DIAGNOSTICS v_count = ROW_COUNT;
    ELSIF v_order.parent_property_id IS NOT NULL THEN
      SELECT title_uz INTO v_prop_title FROM public.properties WHERE id = v_order.parent_property_id AND status = 'published';
      IF FOUND THEN
        v_count := 1;
        IF v_order.order_kind IN ('renewal', 'repost') THEN
          UPDATE public.properties
          SET published_until = greatest(coalesce(published_until, now()), now()) + interval '30 days',
              tariff_tier = coalesce(v_order.plan_snapshot ->> 'listing_tier', tariff_tier),
              updated_at = now()
          WHERE id = v_order.parent_property_id;
          UPDATE public.payment_order_items
          SET activation_status = 'active', starts_at = now(), ends_at = now() + interval '30 days'
          WHERE order_id = v_order.id AND item_type IN ('renewal', 'repost');
        END IF;

        FOR v_item IN
          SELECT * FROM public.payment_order_items
          WHERE order_id = v_order.id AND item_type = 'sticker'
        LOOP
          IF NOT EXISTS (
            SELECT 1 FROM public.property_boosts b
            WHERE b.property_id = v_order.parent_property_id
              AND b.sticker_type = v_item.sticker_type
              AND b.status IN ('AWAITING_PAYMENT', 'PENDING_APPROVAL')
          ) THEN
            INSERT INTO public.property_boosts (
              account_id, order_id, property_id, property_title, sticker_type, duration_days, billing, status
            ) VALUES (
              v_order.account_id, v_order.id, v_order.parent_property_id, v_prop_title,
              v_item.sticker_type, coalesce(v_item.duration_days, 7), 'paid', 'PENDING_APPROVAL'
            );
          END IF;
        END LOOP;
      END IF;
    END IF;

    IF v_count = 0 THEN
      v_target := 'closed';
      v_refund := public.mon_request_refund(v_order.id, 'service_closed_before_payment_review', 'system', p_actor_id);
      PERFORM public.mon_release_promo(v_order.id);
      UPDATE public.payment_order_items SET activation_status = 'cancelled_for_refund' WHERE order_id = v_order.id;
    END IF;
    INSERT INTO public.payment_reviews (order_id, receipt_id, actor_id, decision) VALUES (v_order.id, v_receipt.id, p_actor_id, 'approved');

  ELSIF p_action IN ('reject', 'request_info') THEN
    IF coalesce(btrim(p_note), '') = '' THEN
      RAISE EXCEPTION 'MON:reason_required';
    END IF;
    v_new := CASE p_action WHEN 'reject' THEN 'REJECTED' ELSE 'INFO_REQUESTED' END;
    UPDATE public.payment_orders
    SET status = v_new, status_reason = btrim(p_note), reviewed_at = now(), reviewed_by = p_actor_id
    WHERE id = v_order.id;
    IF p_action = 'reject' THEN
      UPDATE public.payment_receipts SET state = 'rejected' WHERE id = v_receipt.id;
    END IF;
    INSERT INTO public.payment_reviews (order_id, receipt_id, actor_id, decision, note)
    VALUES (v_order.id, v_receipt.id, p_actor_id, CASE p_action WHEN 'reject' THEN 'rejected' ELSE 'info_requested' END, btrim(p_note));

  ELSE
    RAISE EXCEPTION 'MON:invalid_action';
  END IF;

  PERFORM public.mon_audit('admin', p_actor_id, 'payment.' || p_action, 'payment_order', v_order.id::text,
    jsonb_build_object('status', v_order.status),
    jsonb_build_object('status', v_new, 'receipt_id', v_receipt.id, 'amount', v_order.final_amount_uzs,
                       'target', v_target, 'refund_id', v_refund),
    p_note);
  RETURN jsonb_build_object('status', v_new, 'receipt_id', v_receipt.id, 'target', v_target, 'refund_id', v_refund);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_review_payment(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_review_payment(UUID, TEXT, TEXT, TEXT) TO service_role;

-- 7. Extend mon_moderate_submission to assign owner_account_id, tariff_tier, published_until & activate bundle stickers
CREATE OR REPLACE FUNCTION public.mon_moderate_submission(
  p_submission_id UUID, p_action TEXT, p_note TEXT, p_actor_id TEXT,
  p_property_id TEXT DEFAULT NULL, p_ip_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_sub      public.listing_submissions%ROWTYPE;
  v_order    public.payment_orders%ROWTYPE;
  v_refund   UUID;
  v_limit    INTEGER := coalesce((public.mon_settings() ->> 'revision_attempts')::integer, 3);
  v_new      TEXT;
  v_prop_title TEXT;
  v_item     public.payment_order_items%ROWTYPE;
  v_last     TIMESTAMPTZ;
  v_start    TIMESTAMPTZ;
BEGIN
  SELECT * INTO v_sub FROM public.listing_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;

  IF p_action = 'approve' THEN
    IF v_sub.moderation_status <> 'PENDING_REVIEW' THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF p_property_id IS NULL THEN
      RAISE EXCEPTION 'MON:property_required';
    END IF;
    v_new := 'APPROVED';
    UPDATE public.listing_submissions
    SET moderation_status = v_new, property_id = p_property_id, reviewed_at = now(), admin_note = p_note
    WHERE id = v_sub.id;
    UPDATE public.free_listing_claims SET state = 'consumed', settled_at = now()
    WHERE submission_id = v_sub.id AND state = 'reserved';

    UPDATE public.properties
    SET owner_account_id = coalesce(owner_account_id, v_sub.account_id),
        tariff_tier = coalesce(v_sub.listing_tier, 'standard'),
        published_until = coalesce(published_until, now() + interval '30 days'),
        updated_at = now()
    WHERE id = p_property_id
    RETURNING title_uz INTO v_prop_title;

    SELECT * INTO v_order FROM public.payment_orders
    WHERE submission_id = v_sub.id AND status = 'PAID' ORDER BY paid_at DESC LIMIT 1;
    IF FOUND THEN
      UPDATE public.payment_order_items
      SET activation_status = 'active', starts_at = now(), ends_at = now() + make_interval(days => coalesce(duration_days, 30))
      WHERE order_id = v_order.id AND item_type IN ('listing_tier', 'renewal', 'repost') AND activation_status = 'pending_publish';

      FOR v_item IN
        SELECT * FROM public.payment_order_items
        WHERE order_id = v_order.id AND item_type = 'sticker' AND activation_status = 'pending_publish'
      LOOP
        SELECT max(b.ends_at) INTO v_last FROM public.property_boosts b
        WHERE b.property_id = p_property_id AND b.sticker_type = v_item.sticker_type AND b.status = 'ACTIVE' AND b.ends_at > now();
        v_start := greatest(now(), coalesce(v_last, now()));
        INSERT INTO public.property_boosts (
          account_id, submission_id, order_id, property_id, property_title, sticker_type, duration_days,
          billing, status, starts_at, ends_at, approved_at, reviewed_at, admin_note
        ) VALUES (
          v_sub.account_id, v_sub.id, v_order.id, p_property_id, coalesce(v_prop_title, v_sub.payload ->> 'location'),
          v_item.sticker_type, coalesce(v_item.duration_days, 7), 'paid', 'ACTIVE',
          v_start, v_start + make_interval(days => coalesce(v_item.duration_days, 7)), now(), now(), 'bundle_auto_activated'
        );
        UPDATE public.payment_order_items
        SET activation_status = 'active', starts_at = v_start, ends_at = v_start + make_interval(days => coalesce(v_item.duration_days, 7))
        WHERE id = v_item.id;
      END LOOP;

      PERFORM public.mon_sync_property_timers(p_property_id);
    END IF;

  ELSIF p_action = 'reject' THEN
    IF v_sub.moderation_status NOT IN ('PENDING_REVIEW', 'REVISION_REQUIRED') THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF coalesce(btrim(p_note), '') = '' THEN
      RAISE EXCEPTION 'MON:reason_required';
    END IF;
    v_new := 'REJECTED';
    UPDATE public.listing_submissions
    SET moderation_status = v_new, reviewed_at = now(), admin_note = p_note
    WHERE id = v_sub.id;
    UPDATE public.free_listing_claims SET state = 'released', settled_at = now()
    WHERE submission_id = v_sub.id AND state = 'reserved';
    SELECT * INTO v_order FROM public.payment_orders
    WHERE submission_id = v_sub.id AND status = 'PAID' ORDER BY paid_at DESC LIMIT 1;
    IF FOUND THEN
      v_refund := public.mon_request_refund(v_order.id, 'submission_rejected: ' || p_note, 'system', p_actor_id);
      PERFORM public.mon_release_promo(v_order.id);
      UPDATE public.payment_order_items SET activation_status = 'cancelled_for_refund' WHERE order_id = v_order.id;
    END IF;

  ELSIF p_action = 'request_revision' THEN
    IF v_sub.moderation_status <> 'PENDING_REVIEW' THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF coalesce(btrim(p_note), '') = '' THEN
      RAISE EXCEPTION 'MON:reason_required';
    END IF;
    IF v_sub.revision_count >= v_limit THEN
      RAISE EXCEPTION 'MON:revision_limit';
    END IF;
    v_new := 'REVISION_REQUIRED';
    UPDATE public.listing_submissions
    SET moderation_status = v_new, reviewed_at = now(), admin_note = p_note
    WHERE id = v_sub.id;

  ELSE
    RAISE EXCEPTION 'MON:invalid_action';
  END IF;

  PERFORM public.mon_audit('admin', p_actor_id, 'submission.' || p_action, 'listing_submission', v_sub.id::text,
    jsonb_build_object('status', v_sub.moderation_status),
    jsonb_build_object('status', v_new, 'property_id', p_property_id, 'refund_id', v_refund),
    p_note, p_ip_hash);
  RETURN jsonb_build_object('status', v_new, 'refund_id', v_refund);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_moderate_submission(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_moderate_submission(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- 8. Sync property timer columns whenever boosts approve or revoke (including narxi_tushirildi price update)
CREATE OR REPLACE FUNCTION public.mon_moderate_boost(p_boost_id UUID, p_action TEXT, p_note TEXT, p_actor_id TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_boost  public.property_boosts%ROWTYPE;
  v_order  public.payment_orders%ROWTYPE;
  v_last   TIMESTAMPTZ;
  v_start  TIMESTAMPTZ;
  v_refund UUID;
  v_new    TEXT;
  v_drop_price NUMERIC;
  v_drop_check JSONB;
  v_cur TEXT;
BEGIN
  SELECT * INTO v_boost FROM public.property_boosts WHERE id = p_boost_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;

  IF p_action = 'approve' THEN
    IF v_boost.status <> 'PENDING_APPROVAL' THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF v_boost.property_id IS NULL THEN
      RAISE EXCEPTION 'MON:property_missing';
    END IF;
    PERFORM pg_advisory_xact_lock(hashtextextended('mon_boost:' || v_boost.property_id || ':' || v_boost.sticker_type, 0));
    SELECT max(b.ends_at) INTO v_last FROM public.property_boosts b
    WHERE b.property_id = v_boost.property_id AND b.sticker_type = v_boost.sticker_type
      AND b.status = 'ACTIVE' AND b.ends_at > now();
    v_start := greatest(now(), coalesce(v_last, now()));
    v_new := 'ACTIVE';
    UPDATE public.property_boosts
    SET status = v_new, starts_at = v_start, ends_at = v_start + make_interval(days => v_boost.duration_days),
        approved_at = now(), reviewed_at = now(), admin_note = p_note
    WHERE id = v_boost.id;

    -- Apply verified price drop if linked order included narxi_tushirildi new_price_drop
    IF v_boost.sticker_type = 'narxi_tushirildi' THEN
      SELECT o.* INTO v_order FROM public.payment_orders o
      WHERE (o.id = v_boost.order_id OR o.boost_id = v_boost.id OR (v_boost.order_id IS NULL AND o.parent_property_id = v_boost.property_id))
        AND o.status = 'PAID'
        AND o.plan_snapshot ? 'new_price_drop'
        AND nullif(o.plan_snapshot ->> 'new_price_drop', '') IS NOT NULL
      ORDER BY (o.id = v_boost.order_id) DESC, o.paid_at DESC LIMIT 1;
      IF FOUND THEN
        v_drop_price := (v_order.plan_snapshot ->> 'new_price_drop')::numeric;
        v_drop_check := public.mon_validate_price_drop(v_boost.property_id, v_drop_price, NULL);
        IF NOT coalesce((v_drop_check ->> 'ok')::boolean, false) THEN
          RAISE EXCEPTION 'MON:%', coalesce(v_drop_check ->> 'code', 'PRICE_NOT_LOWER');
        END IF;
        v_cur := upper(v_drop_check ->> 'currency');
        UPDATE public.properties
        SET price = CASE WHEN v_cur = 'UZS' THEN v_drop_price ELSE round(v_drop_price * 12850) END,
            price_uzs = CASE WHEN v_cur = 'UZS' THEN v_drop_price ELSE round(v_drop_price * 12850) END,
            price_usd = CASE WHEN v_cur = 'USD' THEN v_drop_price ELSE round(v_drop_price / 12850) END,
            updated_at = now()
        WHERE id = v_boost.property_id;
      END IF;
    END IF;

    IF v_boost.order_id IS NOT NULL THEN
      UPDATE public.payment_order_items
      SET activation_status = 'active',
          starts_at = v_start,
          ends_at = v_start + make_interval(days => v_boost.duration_days)
      WHERE order_id = v_boost.order_id
        AND item_type = 'sticker'
        AND sticker_type = v_boost.sticker_type
        AND activation_status IN ('pending_payment', 'pending_publish');
    END IF;

    PERFORM public.mon_sync_property_timers(v_boost.property_id);

  ELSIF p_action = 'reject' THEN
    IF v_boost.status <> 'PENDING_APPROVAL' THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF coalesce(btrim(p_note), '') = '' THEN
      RAISE EXCEPTION 'MON:reason_required';
    END IF;
    v_new := 'REJECTED';
    UPDATE public.property_boosts SET status = v_new, reviewed_at = now(), admin_note = p_note WHERE id = v_boost.id;
    SELECT * INTO v_order FROM public.payment_orders
    WHERE (boost_id = v_boost.id OR id = v_boost.order_id) AND status = 'PAID' ORDER BY paid_at DESC LIMIT 1;
    IF FOUND THEN
      v_refund := public.mon_request_refund(v_order.id, 'boost_rejected: ' || p_note, 'system', p_actor_id);
      PERFORM public.mon_release_promo(v_order.id);
      UPDATE public.payment_order_items
      SET activation_status = 'cancelled_for_refund'
      WHERE order_id = v_order.id
        AND item_type = 'sticker'
        AND sticker_type = v_boost.sticker_type
        AND activation_status IN ('pending_payment', 'pending_publish', 'active');
    END IF;

  ELSIF p_action = 'revoke' THEN
    IF v_boost.status <> 'ACTIVE' THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF coalesce(btrim(p_note), '') = '' THEN
      RAISE EXCEPTION 'MON:reason_required';
    END IF;
    v_new := 'REVOKED';
    UPDATE public.property_boosts SET status = v_new, reviewed_at = now(), admin_note = p_note WHERE id = v_boost.id;
    IF v_boost.order_id IS NOT NULL THEN
      UPDATE public.payment_order_items
      SET activation_status = 'expired', ends_at = now()
      WHERE order_id = v_boost.order_id
        AND item_type = 'sticker'
        AND sticker_type = v_boost.sticker_type
        AND activation_status = 'active';
    END IF;
    PERFORM public.mon_sync_property_timers(v_boost.property_id);

  ELSE
    RAISE EXCEPTION 'MON:invalid_action';
  END IF;

  PERFORM public.mon_audit('admin', p_actor_id, 'boost.' || p_action, 'property_boost', v_boost.id::text,
    jsonb_build_object('status', v_boost.status),
    jsonb_build_object('status', v_new, 'starts_at', v_start, 'refund_id', v_refund), p_note);
  RETURN jsonb_build_object('status', v_new, 'starts_at', v_start,
    'ends_at', CASE WHEN v_new = 'ACTIVE' THEN v_start + make_interval(days => v_boost.duration_days) END,
    'refund_id', v_refund);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_moderate_boost(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_moderate_boost(UUID, TEXT, TEXT, TEXT) TO service_role;

-- 8b. Update mon_cancel_boost to resolve both direct boost_id and bundle order_id
CREATE OR REPLACE FUNCTION public.mon_cancel_boost(p_boost_id UUID, p_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_boost  public.property_boosts%ROWTYPE;
  v_order  public.payment_orders%ROWTYPE;
  v_refund UUID;
BEGIN
  SELECT * INTO v_boost FROM public.property_boosts
  WHERE id = p_boost_id AND account_id = p_account_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;

  IF v_boost.status = 'AWAITING_PAYMENT' THEN
    IF EXISTS (SELECT 1 FROM public.payment_orders o
               WHERE (o.boost_id = v_boost.id OR o.id = v_boost.order_id)
                 AND o.status IN ('RECEIPT_SUBMITTED', 'UNDER_REVIEW')) THEN
      RAISE EXCEPTION 'MON:payment_under_review';
    END IF;
    FOR v_order IN SELECT * FROM public.payment_orders
                   WHERE (boost_id = v_boost.id OR id = v_boost.order_id)
                     AND status IN ('PENDING', 'INFO_REQUESTED', 'REJECTED') LOOP
      PERFORM public.mon_close_order(v_order.id, 'CANCELLED', 'boost_cancelled', 'customer', p_account_id::text);
    END LOOP;
  ELSIF v_boost.status = 'PENDING_APPROVAL' THEN
    SELECT * INTO v_order FROM public.payment_orders
    WHERE (boost_id = v_boost.id OR id = v_boost.order_id) AND status = 'PAID' ORDER BY paid_at DESC LIMIT 1;
    IF FOUND THEN
      v_refund := public.mon_request_refund(v_order.id, 'boost_cancelled_by_user', 'customer', p_account_id::text);
      PERFORM public.mon_release_promo(v_order.id);
    END IF;
  ELSE
    RAISE EXCEPTION 'MON:invalid_state';
  END IF;

  UPDATE public.property_boosts SET status = 'CANCELLED' WHERE id = v_boost.id;
  PERFORM public.mon_audit('customer', p_account_id::text, 'boost.cancelled', 'property_boost', v_boost.id::text,
    jsonb_build_object('status', v_boost.status), jsonb_build_object('status', 'CANCELLED', 'refund_id', v_refund));
  RETURN jsonb_build_object('status', 'CANCELLED', 'refund_id', v_refund);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_cancel_boost(UUID, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_cancel_boost(UUID, UUID) TO service_role;

-- 9. Enriched Analytics Summary RPC (Asia/Tashkent net revenue, tariffs, 4 stickers, refunds, promo ROI, moderation, time series)
CREATE OR REPLACE FUNCTION public.mon_analytics_summary(p_days INTEGER DEFAULT 30)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $$
DECLARE
  v_tz TEXT := 'Asia/Tashkent';
  v_gross_paid BIGINT;
  v_refunded_total BIGINT;
  v_refund_liability BIGINT;
  v_orders_total BIGINT;
  v_paid_orders BIGINT;
  v_zero_amount_orders BIGINT;
  v_avg_order BIGINT;
  v_promo_discount_total BIGINT;
  v_promo_revenue_total BIGINT;
  v_campaign_discount_total BIGINT;
  v_standard_revenue BIGINT;
  v_premium_revenue BIGINT;
  v_sticker_breakdown JSONB;
  v_total_subs BIGINT;
  v_approved_subs BIGINT;
  v_rejected_subs BIGINT;
  v_daily_series JSONB;
  v_weekly_series JSONB;
  v_monthly_series JSONB;
  v_since TIMESTAMPTZ := now() - make_interval(days => greatest(1, p_days));
BEGIN
  SELECT
    coalesce(sum(po.final_amount_uzs) FILTER (WHERE po.status IN ('PAID', 'REFUNDED')), 0),
    coalesce(sum(po.final_amount_uzs) FILTER (WHERE po.status = 'REFUNDED'), 0),
    count(*) FILTER (WHERE po.final_amount_uzs > 0),
    count(*) FILTER (WHERE po.status IN ('PAID', 'REFUNDED') AND po.final_amount_uzs > 0),
    count(*) FILTER (WHERE po.final_amount_uzs = 0),
    coalesce(avg(po.final_amount_uzs) FILTER (WHERE po.status IN ('PAID', 'REFUNDED') AND po.final_amount_uzs > 0), 0)::bigint,
    coalesce(sum(po.discount_uzs) FILTER (WHERE po.promo_code_id IS NOT NULL AND po.status = 'PAID'), 0),
    coalesce(sum(po.final_amount_uzs) FILTER (WHERE po.promo_code_id IS NOT NULL AND po.status = 'PAID'), 0),
    coalesce(sum(po.discount_uzs) FILTER (WHERE po.promotion_id IS NOT NULL AND po.status = 'PAID'), 0),
    coalesce(sum(po.final_amount_uzs) FILTER (WHERE po.status = 'PAID' AND coalesce(po.plan_snapshot ->> 'listing_tier', 'standard') = 'standard' AND po.service IN ('listing', 'bundle', 'renewal', 'repost')), 0),
    coalesce(sum(po.final_amount_uzs) FILTER (WHERE po.status = 'PAID' AND po.plan_snapshot ->> 'listing_tier' = 'premium' AND po.service IN ('listing', 'bundle', 'renewal', 'repost')), 0)
  INTO v_gross_paid, v_refunded_total, v_orders_total, v_paid_orders, v_zero_amount_orders, v_avg_order,
       v_promo_discount_total, v_promo_revenue_total, v_campaign_discount_total,
       v_standard_revenue, v_premium_revenue
  FROM public.payment_orders po
  WHERE po.created_at >= v_since;

  SELECT coalesce(sum(r.amount_uzs) FILTER (WHERE r.status IN ('REQUESTED', 'PROCESSING', 'MANUAL_REQUIRED', 'FAILED')), 0)
  INTO v_refund_liability
  FROM public.refunds r;

  SELECT
    count(*),
    count(*) FILTER (WHERE moderation_status = 'APPROVED'),
    count(*) FILTER (WHERE moderation_status = 'REJECTED')
  INTO v_total_subs, v_approved_subs, v_rejected_subs
  FROM public.listing_submissions
  WHERE created_at >= v_since;

  SELECT coalesce(jsonb_object_agg(s.sticker_type, jsonb_build_object('count', s.cnt, 'revenue_uzs', s.rev)), '{}'::jsonb)
  INTO v_sticker_breakdown
  FROM (
    SELECT
      poi.sticker_type,
      count(*) AS cnt,
      coalesce(sum(poi.line_total_uzs), 0) AS rev
    FROM public.payment_order_items poi
    JOIN public.payment_orders po ON po.id = poi.order_id
    WHERE poi.item_type = 'sticker'
      AND poi.sticker_type IS NOT NULL
      AND po.status = 'PAID'
      AND po.paid_at >= v_since
    GROUP BY poi.sticker_type
  ) s;

  SELECT coalesce(jsonb_agg(row_to_json(d) ORDER BY d.day), '[]'::jsonb)
  INTO v_daily_series
  FROM (
    SELECT
      to_char(po.paid_at AT TIME ZONE v_tz, 'YYYY-MM-DD') AS day,
      coalesce(sum(po.final_amount_uzs) FILTER (WHERE po.status = 'PAID'), 0) AS net_uzs,
      count(*) AS count
    FROM public.payment_orders po
    WHERE po.paid_at IS NOT NULL AND po.paid_at >= v_since
    GROUP BY 1
  ) d;

  SELECT coalesce(jsonb_agg(row_to_json(w) ORDER BY w.week), '[]'::jsonb)
  INTO v_weekly_series
  FROM (
    SELECT
      to_char(date_trunc('week', po.paid_at AT TIME ZONE v_tz), 'YYYY-MM-DD') AS week,
      coalesce(sum(po.final_amount_uzs) FILTER (WHERE po.status = 'PAID'), 0) AS net_uzs,
      count(*) AS count
    FROM public.payment_orders po
    WHERE po.paid_at IS NOT NULL AND po.paid_at >= now() - interval '90 days'
    GROUP BY 1
  ) w;

  SELECT coalesce(jsonb_agg(row_to_json(m) ORDER BY m.month), '[]'::jsonb)
  INTO v_monthly_series
  FROM (
    SELECT
      to_char(po.paid_at AT TIME ZONE v_tz, 'YYYY-MM') AS month,
      coalesce(sum(po.final_amount_uzs) FILTER (WHERE po.status = 'PAID'), 0) AS net_uzs,
      count(*) AS count
    FROM public.payment_orders po
    WHERE po.paid_at IS NOT NULL AND po.paid_at >= now() - interval '365 days'
    GROUP BY 1
  ) m;

  RETURN jsonb_build_object(
    'timezone', v_tz,
    'window_days', p_days,
    'gross_paid_uzs', v_gross_paid,
    'refunded_uzs', v_refunded_total,
    'net_revenue_uzs', greatest(0, v_gross_paid - v_refunded_total),
    'pending_refund_liability_uzs', v_refund_liability,
    'standard_revenue_uzs', v_standard_revenue,
    'premium_revenue_uzs', v_premium_revenue,
    'sticker_breakdown', v_sticker_breakdown,
    'total_orders', v_orders_total,
    'paid_orders', v_paid_orders,
    'zero_amount_orders', v_zero_amount_orders,
    'conversion_pct', CASE WHEN v_orders_total > 0 THEN round((v_paid_orders::numeric / v_orders_total) * 100, 2) ELSE 0 END,
    'avg_order_uzs', v_avg_order,
    'promo_discount_uzs', v_promo_discount_total,
    'promo_revenue_uzs', v_promo_revenue_total,
    'campaign_discount_uzs', v_campaign_discount_total,
    'moderation', jsonb_build_object(
      'total', v_total_subs,
      'approved', v_approved_subs,
      'rejected', v_rejected_subs,
      'approval_rate_pct', CASE WHEN (v_approved_subs + v_rejected_subs) > 0 THEN round((v_approved_subs::numeric / (v_approved_subs + v_rejected_subs)) * 100, 2) ELSE 0 END
    ),
    'daily_series', v_daily_series,
    'weekly_series', v_weekly_series,
    'monthly_series', v_monthly_series
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_analytics_summary(INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_analytics_summary(INTEGER) TO service_role;
