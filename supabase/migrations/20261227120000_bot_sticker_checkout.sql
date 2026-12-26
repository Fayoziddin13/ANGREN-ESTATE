-- Apply before enabling the short bot form. Original application and order snapshots stay immutable.
SET LOCAL lock_timeout='4s';
ALTER TABLE public.listing_submissions ADD COLUMN checkout_snapshot jsonb, ADD COLUMN bot_reviewer text;
CREATE FUNCTION public.mon_lock_checkout_snapshot() RETURNS trigger LANGUAGE plpgsql SET search_path='' AS $$
BEGIN
  IF OLD.checkout_snapshot IS NOT NULL AND NEW.checkout_snapshot IS DISTINCT FROM OLD.checkout_snapshot THEN
    RAISE EXCEPTION 'MON:snapshot_immutable';
  END IF;
  RETURN NEW;
END;
$$;
REVOKE EXECUTE ON FUNCTION public.mon_lock_checkout_snapshot() FROM PUBLIC,anon,authenticated;
CREATE TRIGGER lock_checkout_snapshot BEFORE UPDATE OF checkout_snapshot ON public.listing_submissions
FOR EACH ROW EXECUTE FUNCTION public.mon_lock_checkout_snapshot();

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
  IF v_sub.flags->>'bot_checkout' = 'open' THEN RAISE EXCEPTION 'MON:invalid_state'; END IF;
  v_snap := coalesce(v_sub.checkout_snapshot,v_sub.price_snapshot);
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

-- Keep the original submitted text when localized summaries are absent.
CREATE OR REPLACE FUNCTION public.mon_finish_review(p_id uuid,p_order uuid,p_actor text,p_note text,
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
    IF s.channel='telegram' AND s.payload->>'bot_checkout'='true' AND s.checkout_snapshot IS NULL
       AND s.price_snapshot->>'enabled'='true' AND (public.mon_settings()->>'enabled')::boolean THEN
      UPDATE public.listing_submissions SET moderation_status='AWAITING_PAYMENT', reviewed_at=now(), admin_note=p_note,
        flags=coalesce(flags,'{}') || jsonb_build_object('bot_checkout','open'), bot_reviewer=p_actor
        WHERE id=s.id;
      PERFORM public.mon_audit('admin',p_actor,'submission.approved_for_checkout','listing_submission',s.id::text);
      RETURN jsonb_build_object('status','AWAITING_PAYMENT','choose_stickers',true);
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
       o.final_amount_uzs IS DISTINCT FROM (coalesce(s.checkout_snapshot,s.price_snapshot)->>'total_uzs')::bigint THEN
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
    coalesce(p_document->>'description_uz',f->>'description'),
    coalesce(p_document->>'description_ru',f->>'description'),(p_document->>'uzs')::numeric,(p_document->>'uzs')::numeric,(p_document->>'usd')::numeric,
    f->>'currency',coalesce((f->>'area')::numeric,0),coalesce((f->>'area')::numeric,0),(f->>'plot')::numeric,
    CASE WHEN s.channel='telegram' AND f->>'bot_checkout'='true'
         THEN coalesce((f->>'rooms')::int,0) ELSE (f->>'rooms')::int END,(f->>'floor')::int,(f->>'total_floors')::int,
    'Angren',f->>'location',f->>'location',f->>'location',coalesce((f->>'latitude')::numeric,41.0167),
    coalesce((f->>'longitude')::numeric,70.1436),urls,urls,urls[1],s.contact_phone,now());
  PERFORM public.mon_moderate_submission(s.id,'approve',coalesce(s.admin_note,p_note),p_actor,pid,NULL);
  RETURN coalesce(result,jsonb_build_object('status','APPROVED')) || jsonb_build_object('property_id',pid);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.mon_finish_review(uuid,uuid,text,text,timestamptz,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mon_finish_review(uuid,uuid,text,text,timestamptz,jsonb) TO service_role;

-- Only an owner of an explicitly approved bot application can finish checkout.
CREATE FUNCTION public.mon_bot_checkout(p_id uuid,p_account uuid,p_codes text[],p_expected bigint,p_document jsonb)
RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path='' AS $$
DECLARE
  s public.listing_submissions%ROWTYPE;
  o public.payment_orders%ROWTYPE;
  st public.sticker_types%ROWTYPE;
  lines jsonb := '[]';
  extra bigint := 0;
  total bigint;
  cfg jsonb := public.mon_settings();
BEGIN
  PERFORM 1 FROM public.customer_accounts WHERE id=p_account AND status='active' FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'MON:account_blocked'; END IF;
  SELECT * INTO s FROM public.listing_submissions WHERE id=p_id AND account_id=p_account FOR UPDATE;
  IF NOT FOUND OR NOT s.review_first OR s.channel<>'telegram' OR s.reviewed_at IS NULL
    OR s.flags->>'bot_checkout' IS DISTINCT FROM 'open' OR s.moderation_status<>'AWAITING_PAYMENT'
    OR s.checkout_snapshot IS NOT NULL OR s.property_id IS NOT NULL OR cardinality(s.sticker_codes)>0
    OR EXISTS(SELECT FROM public.payment_orders WHERE submission_id=s.id) THEN
    RAISE EXCEPTION 'MON:invalid_state';
  END IF;
  IF p_codes IS NULL OR cardinality(p_codes)>20 OR NOT coalesce((cfg->>'enabled')::boolean,false)
     OR (cardinality(p_codes)>0 AND NOT coalesce((cfg->>'sticker_payment_enabled')::boolean,true)) THEN
    RAISE EXCEPTION 'MON:pricing_unavailable';
  END IF;
  FOR st IN SELECT * FROM public.sticker_types WHERE is_active AND code=ANY(p_codes) ORDER BY code FOR SHARE LOOP
    extra:=extra+st.price_uzs;
    lines:=lines||jsonb_build_array(jsonb_build_object('code',st.code,'price_uzs',st.price_uzs,'label_uz',st.label_uz,'label_ru',st.label_ru));
  END LOOP;
  IF jsonb_array_length(lines)<>cardinality(p_codes) THEN RAISE EXCEPTION 'MON:invalid_sticker_type'; END IF;
  total:=(s.price_snapshot->>'total_uzs')::bigint+extra;
  IF total IS NULL OR total IS DISTINCT FROM p_expected THEN RAISE EXCEPTION 'MON:pricing_unavailable'; END IF;
  UPDATE public.listing_submissions SET checkout_snapshot=price_snapshot||jsonb_build_object(
      'stickers',lines,'stickers_total_uzs',extra,'subtotal_uzs',total,'total_uzs',total),
    flags=flags||jsonb_build_object('bot_checkout','closed'),
    billing=CASE WHEN total>0 THEN 'paid' ELSE 'free' END,
    moderation_status=CASE WHEN total=0 THEN 'PENDING_REVIEW' ELSE 'AWAITING_PAYMENT' END
    WHERE id=s.id RETURNING updated_at INTO s.updated_at;
  INSERT INTO public.listing_stickers(submission_id,account_id,sticker_code,label_uz,label_ru,price_uzs,source,status)
    SELECT s.id,s.account_id,x->>'code',x->>'label_uz',x->>'label_ru',(x->>'price_uzs')::bigint,'order','pending'
    FROM jsonb_array_elements(lines) AS items(x);
  PERFORM public.mon_audit('customer',p_account::text,'submission.checkout','listing_submission',s.id::text,NULL,
    jsonb_build_object('codes',p_codes,'total',total));
  IF total=0 THEN
    RETURN public.mon_finish_review(s.id,NULL,s.bot_reviewer,s.admin_note,s.updated_at,p_document);
  END IF;
  o:=public.mon_create_listing_order(s.id);
  RETURN jsonb_build_object('order_id',o.id,'total',o.final_amount_uzs);
END;
$$;
REVOKE EXECUTE ON FUNCTION public.mon_bot_checkout(uuid,uuid,text[],bigint,jsonb) FROM PUBLIC,anon,authenticated;
GRANT EXECUTE ON FUNCTION public.mon_bot_checkout(uuid,uuid,text[],bigint,jsonb) TO service_role;
