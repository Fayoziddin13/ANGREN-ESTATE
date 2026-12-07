-- ==============================================================================
-- ANGREN ESTATE — Admin can delete a sticker or an application (owner request 2026-12-07)
-- Requires: 20261205120000_simple_listing_pricing, 20261207150000.
--
-- Payment history is never deleted:
--   * a sticker can be deleted only if no order item, listing sticker or boost used it
--     (otherwise: switch it off). Old pricing plans of that sticker that no order points
--     to are removed with it.
--   * an application can be deleted only if it is not published (no property) and has no
--     money trail: no paid / under-review / refunded order, no receipt, transaction,
--     review, refund, promo redemption, sticker, boost or referral built on it. Its open
--     unpaid orders (PENDING / REJECTED / FAILED / CANCELLED, no receipt) and its free-listing
--     claim are removed with it, so a deleted free application gives the free slot back.
--   * everything runs in one transaction under a row lock; every deletion is written to the
--     append-only audit log with the deleted row as "before".
--
-- The tables keep their grants (service_role has no DELETE on them); these two functions
-- run as their owner, are callable only by service_role and check everything themselves.
-- Additive: two new functions, nothing else changes.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.mon_admin_delete_sticker(p_code text, p_actor_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row   public.sticker_types%ROWTYPE;
  v_plans integer;
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  SELECT * INTO v_row FROM public.sticker_types WHERE code = p_code FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;

  IF EXISTS (SELECT 1 FROM public.payment_order_items WHERE sticker_type = p_code)
     OR EXISTS (SELECT 1 FROM public.listing_stickers WHERE sticker_code = p_code)
     OR EXISTS (SELECT 1 FROM public.property_boosts WHERE sticker_type = p_code)
     OR EXISTS (SELECT 1 FROM public.pricing_plans pp JOIN public.payment_orders o ON o.plan_id = pp.id WHERE pp.sticker_type = p_code)
     OR EXISTS (SELECT 1 FROM public.listing_submissions s WHERE p_code = ANY (coalesce(s.sticker_codes, '{}'::text[]))) THEN
    RAISE EXCEPTION 'MON:sticker_in_use';
  END IF;

  DELETE FROM public.pricing_plans WHERE sticker_type = p_code;
  GET DIAGNOSTICS v_plans = ROW_COUNT;
  DELETE FROM public.sticker_types WHERE code = p_code;

  PERFORM public.mon_audit('admin', p_actor_id, 'sticker.deleted', 'sticker_type', p_code,
    to_jsonb(v_row), jsonb_build_object('pricing_plans_removed', v_plans), NULL, NULL, NULL);
  RETURN jsonb_build_object('deleted', true, 'code', p_code);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_admin_delete_sticker(text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_admin_delete_sticker(text, text) TO service_role;

CREATE OR REPLACE FUNCTION public.mon_admin_delete_submission(p_submission_id uuid, p_reason text, p_actor_id text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_sub    public.listing_submissions%ROWTYPE;
  v_orders uuid[];
  v_claims uuid[];
BEGIN
  IF coalesce(btrim(p_actor_id), '') = '' THEN
    RAISE EXCEPTION 'MON:actor_required';
  END IF;
  IF coalesce(btrim(p_reason), '') = '' THEN
    RAISE EXCEPTION 'MON:reason_required';
  END IF;
  SELECT * INTO v_sub FROM public.listing_submissions WHERE id = p_submission_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'MON:not_found';
  END IF;
  IF v_sub.moderation_status = 'APPROVED' OR v_sub.property_id IS NOT NULL THEN
    RAISE EXCEPTION 'MON:submission_published';
  END IF;

  SELECT coalesce(array_agg(id), '{}') INTO v_orders FROM public.payment_orders WHERE submission_id = p_submission_id;
  PERFORM 1 FROM public.payment_orders WHERE id = ANY (v_orders) FOR UPDATE;

  IF EXISTS (SELECT 1 FROM public.payment_orders WHERE id = ANY (v_orders)
             AND status NOT IN ('PENDING', 'REJECTED', 'FAILED', 'CANCELLED'))
     OR EXISTS (SELECT 1 FROM public.payment_orders WHERE id = ANY (v_orders) AND (paid_at IS NOT NULL OR refunded_at IS NOT NULL))
     OR EXISTS (SELECT 1 FROM public.payment_receipts WHERE order_id = ANY (v_orders))
     OR EXISTS (SELECT 1 FROM public.payment_transactions WHERE order_id = ANY (v_orders))
     OR EXISTS (SELECT 1 FROM public.payment_reviews WHERE order_id = ANY (v_orders))
     OR EXISTS (SELECT 1 FROM public.refunds WHERE order_id = ANY (v_orders))
     OR EXISTS (SELECT 1 FROM public.promo_redemptions WHERE order_id = ANY (v_orders) OR submission_id = p_submission_id)
     OR EXISTS (SELECT 1 FROM public.listing_stickers WHERE submission_id = p_submission_id OR order_id = ANY (v_orders))
     OR EXISTS (SELECT 1 FROM public.property_boosts WHERE submission_id = p_submission_id OR order_id = ANY (v_orders))
     OR EXISTS (SELECT 1 FROM public.referrals WHERE qualifying_submission_id = p_submission_id) THEN
    RAISE EXCEPTION 'MON:submission_has_payments';
  END IF;

  SELECT coalesce(array_agg(id), '{}') INTO v_claims FROM public.free_listing_claims WHERE submission_id = p_submission_id;

  DELETE FROM public.payment_orders WHERE id = ANY (v_orders);          -- order items cascade
  DELETE FROM public.free_listing_claims WHERE id = ANY (v_claims);
  DELETE FROM public.listing_submissions WHERE id = p_submission_id;

  PERFORM public.mon_audit('admin', p_actor_id, 'submission.deleted', 'listing_submission', p_submission_id::text,
    jsonb_build_object(
      'account_id', v_sub.account_id, 'channel', v_sub.channel, 'contact_name', v_sub.contact_name,
      'contact_phone', v_sub.contact_phone, 'billing', v_sub.billing, 'free_reason', v_sub.free_reason,
      'moderation_status', v_sub.moderation_status, 'payload', v_sub.payload, 'photos', to_jsonb(v_sub.photos),
      'sticker_codes', to_jsonb(v_sub.sticker_codes), 'price_snapshot', v_sub.price_snapshot,
      'created_at', v_sub.created_at, 'orders_removed', to_jsonb(v_orders), 'free_claims_removed', to_jsonb(v_claims)),
    NULL, btrim(p_reason), NULL, NULL);
  RETURN jsonb_build_object('deleted', true, 'orders_removed', cardinality(v_orders), 'free_claims_removed', cardinality(v_claims));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_admin_delete_submission(uuid, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_admin_delete_submission(uuid, text, text) TO service_role;
