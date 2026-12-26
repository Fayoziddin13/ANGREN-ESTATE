-- Existing submissions remain on their original settlement path.
SET LOCAL lock_timeout = '4s';
ALTER TABLE public.listing_submissions ADD COLUMN review_first boolean NOT NULL DEFAULT false;

CREATE TABLE public.listing_notice_claims (
  submission_id uuid NOT NULL REFERENCES public.listing_submissions(id) ON DELETE CASCADE,
  event_key text NOT NULL,
  claimed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (submission_id,event_key)
);
ALTER TABLE public.listing_notice_claims ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.listing_notice_claims FROM PUBLIC, anon, authenticated;
GRANT INSERT, SELECT ON public.listing_notice_claims TO service_role;

CREATE OR REPLACE FUNCTION public.mon_submit_listing_v3(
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
    IF cardinality(p_sticker_codes)>0 OR p_promo_code IS NOT NULL THEN RAISE EXCEPTION 'MON:pricing_unavailable'; END IF;
    v_price := '{"enabled":false,"total_uzs":0,"base_uzs":0,"stickers":[]}'::jsonb;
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
     listing_tier, sticker_codes, price_snapshot, review_first)
  VALUES
    (p_account_id, p_identity_id, coalesce(p_channel, 'web'), btrim(p_contact_name), p_contact_phone,
     coalesce(p_phone_verified, false), coalesce(p_preferred_channel, 'phone'),
     coalesce(p_payload, '{}'::jsonb), coalesce(p_photos, '{}'),
     CASE WHEN v_total > 0 THEN 'paid' ELSE 'free' END,
     v_reason,
     'PENDING_REVIEW',
     v_flags, p_idempotency_key, p_ip_hash,
     now(),
     'standard',
     ARRAY(SELECT e.v ->> 'code' FROM jsonb_array_elements(v_price -> 'stickers') AS e(v)),
     v_price, true)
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

  RETURN jsonb_build_object(
    'submission_id', v_sub.id, 'billing', v_sub.billing, 'free_reason', v_sub.free_reason,
    'moderation_status', v_sub.moderation_status, 'idempotent', false,
    'total_uzs', v_total, 'discount_uzs', v_discount, 'price', v_price, 'order_id', v_order.id,
    'phone_conflict', coalesce((v_price ->> 'phone_conflict')::boolean, false));
END;
$$;

REVOKE EXECUTE ON FUNCTION public.mon_submit_listing_v3(uuid, uuid, text, text, text, boolean, text, jsonb, text[], text[], text, text, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.mon_submit_listing_v3(uuid, uuid, text, text, text, boolean, text, jsonb, text[], text[], text, text, text) TO service_role;

-- An approval with no order either opens checkout or publishes directly.
-- A receipt approval settles payment and publishes in the SAME transaction.
CREATE FUNCTION public.mon_finish_review(p_id uuid,p_order uuid,p_actor text,p_note text,
  p_version timestamptz,p_document jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  s public.listing_submissions%ROWTYPE;
  o public.payment_orders%ROWTYPE;
  result jsonb;
  pid text := 'prop-' || p_id::text;
  f jsonb;
  urls text[];
BEGIN
  SELECT * INTO s FROM public.listing_submissions WHERE id=p_id FOR UPDATE;
  IF NOT FOUND OR NOT s.review_first OR s.property_id IS NOT NULL OR s.updated_at IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'MON:invalid_state';
  END IF;
  IF p_order IS NULL THEN
    IF s.moderation_status <> 'PENDING_REVIEW' OR EXISTS(SELECT FROM public.payment_orders WHERE submission_id=s.id) THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    IF (s.price_snapshot->>'total_uzs')::bigint > 0 AND coalesce((public.mon_settings()->>'enabled')::boolean,true) THEN
      UPDATE public.listing_submissions SET moderation_status='AWAITING_PAYMENT',reviewed_at=now(),admin_note=p_note WHERE id=s.id;
      o := public.mon_create_listing_order(s.id);
      PERFORM public.mon_audit('admin',p_actor,'submission.payment_requested','listing_submission',s.id::text);
      RETURN jsonb_build_object('status','AWAITING_PAYMENT','order_id',o.id,'total',o.final_amount_uzs);
    END IF;
  ELSE
    SELECT * INTO o FROM public.payment_orders WHERE id=p_order AND submission_id=s.id AND account_id=s.account_id FOR UPDATE;
    IF NOT FOUND OR s.moderation_status <> 'AWAITING_PAYMENT' OR s.reviewed_at IS NULL OR
       o.final_amount_uzs IS DISTINCT FROM (s.price_snapshot->>'total_uzs')::bigint THEN
      RAISE EXCEPTION 'MON:invalid_state';
    END IF;
    result:=public.mon_review_payment(o.id,'approve',p_note,p_actor);
    IF result->>'status' IS DISTINCT FROM 'PAID' OR result->>'refund_id' IS NOT NULL THEN RAISE EXCEPTION 'MON:invalid_state'; END IF;
  END IF;
  IF p_document IS NULL THEN RAISE EXCEPTION 'MON:invalid_state'; END IF;
  f:=s.payload;
  urls:=ARRAY(SELECT jsonb_array_elements_text(p_document->'photos'));
  IF cardinality(urls)<>cardinality(s.photos) THEN RAISE EXCEPTION 'MON:upload_failed'; END IF;
  INSERT INTO public.properties(id,slug,status,deal_type,transaction_type,property_type,title_uz,title_ru,
    description_uz,description_ru,price,price_uzs,price_usd,currency,area,area_sqm,area_sotikh,rooms,floor,total_floors,
    district,address,address_uz,address_ru,latitude,longitude,photos,images,main_image,contact_phone,published_at)
  VALUES(pid,pid,'published',f->>'deal_type',f->>'deal_type',f->>'property_type',p_document->>'title_uz',p_document->>'title_ru',
    f->>'description',f->>'description',(p_document->>'uzs')::numeric,(p_document->>'uzs')::numeric,(p_document->>'usd')::numeric,
    f->>'currency',coalesce((f->>'area')::numeric,0),coalesce((f->>'area')::numeric,0),(f->>'plot')::numeric,
    (f->>'rooms')::int,(f->>'floor')::int,(f->>'total_floors')::int,
    'Angren',f->>'location',f->>'location',f->>'location',coalesce((f->>'latitude')::numeric,41.0167),
    coalesce((f->>'longitude')::numeric,70.1436),urls,urls,urls[1],s.contact_phone,now());
  PERFORM public.mon_moderate_submission(s.id,'approve',coalesce(s.admin_note,p_note),p_actor,pid,NULL);
  RETURN coalesce(result,jsonb_build_object('status','APPROVED')) || jsonb_build_object('property_id',pid);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.mon_finish_review(uuid,uuid,text,text,timestamptz,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mon_finish_review(uuid,uuid,text,text,timestamptz,jsonb) TO service_role;
