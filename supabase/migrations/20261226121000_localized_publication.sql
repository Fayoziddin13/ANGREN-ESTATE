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
    coalesce(p_document->>'description_uz',f->>'description'),
    coalesce(p_document->>'description_ru',f->>'description'),(p_document->>'uzs')::numeric,(p_document->>'uzs')::numeric,(p_document->>'usd')::numeric,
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
