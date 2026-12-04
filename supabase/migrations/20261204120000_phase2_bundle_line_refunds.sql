-- ==============================================================================
-- ANGREN ESTATE — PHASE 2 (Migration D): independent refunds per bundle line
-- Additive & backward-compatible. Requires 20261129122000_phase2_monetization_rpcs.
--
-- Problem: rejecting (or cancelling) ONE sticker of a paid multi-sticker order refunded
-- the WHOLE order (e.g. TOP 7d + Yaxshi taklif 3d = 88 000; rejecting Yaxshi taklif
-- refunded 88 000 while TOP stayed active), and settling that refund then revoked every
-- sticker of the order. Statuses must work independently, so a line is refunded on its
-- own: only its share of what was paid, only its sticker is revoked, and the order
-- becomes REFUNDED only when refunds cover the whole paid amount.
-- ==============================================================================

-- 1. A refund may target one order line.
ALTER TABLE public.refunds
  ADD COLUMN IF NOT EXISTS order_item_id UUID REFERENCES public.payment_order_items(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_refunds_order_item_id
  ON public.refunds (order_item_id)
  WHERE order_item_id IS NOT NULL;

-- One active refund per whole order AND one per line (was: one per order, which made a
-- second rejected sticker of the same order impossible to refund).
DROP INDEX IF EXISTS public.uq_refunds_active;
CREATE UNIQUE INDEX IF NOT EXISTS uq_refunds_active_whole_order
  ON public.refunds (order_id)
  WHERE status <> 'FAILED' AND order_item_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_refunds_active_line
  ON public.refunds (order_item_id)
  WHERE status <> 'FAILED' AND order_item_id IS NOT NULL;

-- 2. Amount already promised back for an order (requested, in progress or done).
CREATE OR REPLACE FUNCTION public.mon_order_refunded_total(p_order_id UUID)
RETURNS BIGINT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT coalesce(sum(r.amount_uzs), 0)::bigint
  FROM public.refunds r
  WHERE r.order_id = p_order_id AND r.status <> 'FAILED';
$$;

REVOKE EXECUTE ON FUNCTION public.mon_order_refunded_total(UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_order_refunded_total(UUID) TO service_role;

-- 3. Whole-order refund now returns only what has not been refunded line by line yet.
CREATE OR REPLACE FUNCTION public.mon_request_refund(
  p_order_id uuid, p_reason text, p_initiated_by text, p_actor_id text, p_note text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_order     public.payment_orders%ROWTYPE;
  v_id        uuid;
  v_remaining BIGINT;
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

  SELECT r.id INTO v_id FROM public.refunds r
  WHERE r.order_id = p_order_id AND r.order_item_id IS NULL AND r.status <> 'FAILED';
  IF FOUND THEN
    RETURN v_id;
  END IF;

  v_remaining := v_order.final_amount_uzs - public.mon_order_refunded_total(p_order_id);
  IF v_remaining <= 0 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.refunds (order_id, amount_uzs, reason, initiated_by, note)
  VALUES (p_order_id, v_remaining, p_reason, p_initiated_by, p_note)
  RETURNING id INTO v_id;

  PERFORM public.mon_audit(
    CASE p_initiated_by WHEN 'admin' THEN 'admin' WHEN 'customer' THEN 'customer' ELSE 'system' END,
    p_actor_id, 'refund.requested', 'refund', v_id::text, NULL,
    jsonb_build_object('order_id', p_order_id, 'amount', v_remaining, 'order_total', v_order.final_amount_uzs), p_reason);
  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_request_refund(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_request_refund(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- 4. Refund one order line: its share of the amount actually paid (order discounts are
--    spread proportionally); the last open line takes whatever is left, so line refunds
--    always add up to exactly what the customer paid.
CREATE OR REPLACE FUNCTION public.mon_request_item_refund(
  p_order_item_id uuid, p_reason text, p_initiated_by text, p_actor_id text, p_note text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_item       public.payment_order_items%ROWTYPE;
  v_order      public.payment_orders%ROWTYPE;
  v_id         uuid;
  v_amount     BIGINT;
  v_remaining  BIGINT;
  v_open_other INTEGER;
BEGIN
  SELECT * INTO v_item FROM public.payment_order_items WHERE id = p_order_item_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  SELECT * INTO v_order FROM public.payment_orders WHERE id = v_item.order_id FOR UPDATE;
  IF v_order.status <> 'PAID' THEN
    RAISE EXCEPTION 'MON:order_not_paid';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'MON:reason_required';
  END IF;

  SELECT r.id INTO v_id FROM public.refunds r
  WHERE r.order_item_id = p_order_item_id AND r.status <> 'FAILED';
  IF FOUND THEN
    RETURN v_id;
  END IF;

  SELECT count(*) INTO v_open_other
  FROM public.payment_order_items i
  WHERE i.order_id = v_order.id
    AND i.id <> p_order_item_id
    AND i.activation_status IN ('pending_payment', 'pending_publish', 'active');

  v_remaining := v_order.final_amount_uzs - public.mon_order_refunded_total(v_order.id);
  IF v_open_other = 0 THEN
    v_amount := v_remaining;
  ELSIF v_order.base_amount_uzs > 0 THEN
    v_amount := least((v_item.line_total_uzs * v_order.final_amount_uzs) / v_order.base_amount_uzs, v_remaining);
  ELSE
    v_amount := 0;
  END IF;

  UPDATE public.payment_order_items
  SET activation_status = 'cancelled_for_refund'
  WHERE id = p_order_item_id AND activation_status IN ('pending_payment', 'pending_publish', 'active');

  IF v_open_other = 0 THEN
    -- Nothing of this order is used any more: the promo code becomes reusable.
    PERFORM public.mon_release_promo(v_order.id);
  END IF;

  IF v_amount <= 0 THEN
    RETURN NULL;
  END IF;

  INSERT INTO public.refunds (order_id, order_item_id, amount_uzs, reason, initiated_by, note)
  VALUES (v_order.id, p_order_item_id, v_amount, p_reason, p_initiated_by, p_note)
  RETURNING id INTO v_id;

  PERFORM public.mon_audit(
    CASE p_initiated_by WHEN 'admin' THEN 'admin' WHEN 'customer' THEN 'customer' ELSE 'system' END,
    p_actor_id, 'refund.requested', 'refund', v_id::text, NULL,
    jsonb_build_object('order_id', v_order.id, 'order_item_id', p_order_item_id, 'sticker_type', v_item.sticker_type,
                       'amount', v_amount, 'line_total', v_item.line_total_uzs), p_reason);
  RETURN v_id;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_request_item_refund(UUID, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_request_item_refund(UUID, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- 5. Settling a line refund revokes only that line's sticker; the order turns REFUNDED
--    only when completed refunds cover the whole paid amount.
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
  v_ref     public.refunds%ROWTYPE;
  v_item    public.payment_order_items%ROWTYPE;
  v_ok      BOOLEAN;
  v_now     TIMESTAMPTZ := now();
  v_prop_id TEXT;
  v_done    BIGINT;
  v_final   BIGINT;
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
    IF v_ref.order_item_id IS NOT NULL THEN
      SELECT * INTO v_item FROM public.payment_order_items WHERE id = v_ref.order_item_id;

      UPDATE public.payment_order_items
      SET activation_status = 'cancelled_for_refund'
      WHERE id = v_ref.order_item_id AND activation_status IN ('pending_payment', 'pending_publish', 'active');

      SELECT b.property_id INTO v_prop_id FROM public.property_boosts b
      WHERE b.order_id = v_ref.order_id AND b.sticker_type = v_item.sticker_type
      LIMIT 1;

      UPDATE public.property_boosts
      SET status = 'REVOKED', admin_note = coalesce(admin_note, 'refunded')
      WHERE order_id = v_ref.order_id
        AND sticker_type = v_item.sticker_type
        AND status IN ('ACTIVE', 'PENDING_APPROVAL');
    ELSE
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
    END IF;

    SELECT coalesce(sum(r.amount_uzs), 0)::bigint INTO v_done
    FROM public.refunds r
    WHERE r.order_id = v_ref.order_id AND r.status IN ('SUCCEEDED', 'MANUAL_CONFIRMED');
    SELECT o.final_amount_uzs INTO v_final FROM public.payment_orders o WHERE o.id = v_ref.order_id;

    IF v_done >= v_final THEN
      UPDATE public.payment_orders
      SET status = 'REFUNDED',
          refunded_at = v_now,
          status_reason = coalesce(nullif(btrim(p_note), ''), 'refund_completed')
      WHERE id = v_ref.order_id;
    END IF;

    IF v_prop_id IS NOT NULL THEN
      PERFORM public.mon_sync_property_timers(v_prop_id);
    END IF;
  END IF;

  PERFORM public.mon_audit(
    p_actor_type, p_actor_id, 'refund.' || lower(p_status), 'refund', p_refund_id::text,
    jsonb_build_object('status', v_ref.status),
    jsonb_build_object('status', p_status, 'provider_ref', p_provider_ref, 'order_id', v_ref.order_id,
                       'order_item_id', v_ref.order_item_id),
    p_note
  );
  RETURN p_status;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_settle_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_settle_refund(UUID, TEXT, TEXT, TEXT, TEXT, TEXT) TO service_role;

-- 6. Boost moderation: rejecting a sticker of a multi-line order refunds only its line.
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
  v_item_id UUID;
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
      SELECT i.id INTO v_item_id FROM public.payment_order_items i
      WHERE i.order_id = v_order.id AND i.item_type = 'sticker' AND i.sticker_type = v_boost.sticker_type
        AND i.activation_status IN ('pending_payment', 'pending_publish', 'active')
      LIMIT 1;
      IF v_item_id IS NOT NULL THEN
        v_refund := public.mon_request_item_refund(v_item_id, 'boost_rejected: ' || p_note, 'system', p_actor_id);
      ELSE
        -- Phase 1 single-sticker order (no lines): the order is this sticker only.
        v_refund := public.mon_request_refund(v_order.id, 'boost_rejected: ' || p_note, 'system', p_actor_id);
        PERFORM public.mon_release_promo(v_order.id);
      END IF;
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

-- 7. Customer cancels one sticker of a paid bundle before approval: refund only that line.
CREATE OR REPLACE FUNCTION public.mon_cancel_boost(p_boost_id UUID, p_account_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_boost   public.property_boosts%ROWTYPE;
  v_order   public.payment_orders%ROWTYPE;
  v_refund  UUID;
  v_item_id UUID;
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
      SELECT i.id INTO v_item_id FROM public.payment_order_items i
      WHERE i.order_id = v_order.id AND i.item_type = 'sticker' AND i.sticker_type = v_boost.sticker_type
        AND i.activation_status IN ('pending_payment', 'pending_publish', 'active')
      LIMIT 1;
      IF v_item_id IS NOT NULL THEN
        v_refund := public.mon_request_item_refund(v_item_id, 'boost_cancelled_by_user', 'customer', p_account_id::text);
      ELSE
        v_refund := public.mon_request_refund(v_order.id, 'boost_cancelled_by_user', 'customer', p_account_id::text);
        PERFORM public.mon_release_promo(v_order.id);
      END IF;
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

-- 8. Analytics: refunded revenue comes from completed refunds (line refunds included),
--    not only from orders that became fully REFUNDED.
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

  -- Completed refunds of orders in the window, whole-order and per-line alike.
  SELECT coalesce(sum(r.amount_uzs), 0)::bigint INTO v_refunded_total
  FROM public.refunds r
  JOIN public.payment_orders po ON po.id = r.order_id
  WHERE r.status IN ('SUCCEEDED', 'MANUAL_CONFIRMED') AND po.created_at >= v_since;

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
