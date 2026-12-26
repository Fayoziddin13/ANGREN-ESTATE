import { NextRequest, NextResponse } from "next/server";
import { enforceRateLimit, resolveCustomer } from "@/lib/monetization/customer";
import { errorResponse, MonetizationError } from "@/lib/monetization/errors";
import { monRpc, unwrap } from "@/lib/monetization/db";
import { getPublicCatalog, validateStickerCodes } from "@/lib/monetization/simplePricing";
import { getMonetizationSettings } from "@/lib/monetization/settings";
import { listingNotice } from "@/lib/monetization/listingNotice";
import { publicationDocument } from "@/lib/monetization/admin";
import { supabaseAdmin } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";
async function checkout(req:NextRequest,{params:{id}}:{params:{id:string}}) {
  try {
    const c=await resolveCustomer(req,{requireActive:true,requireTelegramVerified:true});
    const s=unwrap<{
      review_first:boolean;payload:{bot_checkout?:boolean};reviewed_at:string|null;
      property_id:string|null;moderation_status:string;flags:{bot_checkout?:string};price_snapshot:{total_uzs:number};
    }>(await supabaseAdmin.from("listing_submissions").select("*")
      .eq("account_id",c.accountId).eq("id",id).maybeSingle());
    if(!s || !s.review_first || !s.payload?.bot_checkout || !s.reviewed_at)throw new MonetizationError("not_found");
    if(s.property_id && s.moderation_status==="APPROVED")
      return NextResponse.json({success:true,property_id:s.property_id});
    if(s.moderation_status!=="AWAITING_PAYMENT")throw new MonetizationError("invalid_state");
    if(s.flags?.bot_checkout==="closed"){
      const order=unwrap<{id:string}>(await supabaseAdmin.from("payment_orders").select("id").eq("account_id",c.accountId)
        .eq("submission_id",id).order("created_at",{ascending:false}).limit(1).maybeSingle());
      if(!order)throw new MonetizationError("invalid_state");
      return NextResponse.json({success:true,order_id:order.id});
    }
    if(s.flags?.bot_checkout!=="open")throw new MonetizationError("invalid_state");
    const settings=await getMonetizationSettings();
    if(!settings.enabled)throw new MonetizationError("pricing_unavailable");
    const base=Number(s.price_snapshot.total_uzs);
    if(req.method==="GET"){
      const stickers=settings.sticker_payment_enabled?(await getPublicCatalog()).stickers:[];
      return NextResponse.json({success:true,base,stickers});
    }
    await enforceRateLimit("bot:checkout:"+c.accountId,10,3600);
    const body=await req.json().catch(()=>null);
    if(!Array.isArray(body?.codes)||!Number.isSafeInteger(body.expected)||body.expected<base)
      throw new MonetizationError("validation");
    const codes=validateStickerCodes(body.codes);
    const result=await monRpc<{property_id?:string;order_id?:string}>("mon_bot_checkout",{
      p_id:id,p_account:c.accountId,p_codes:codes,p_expected:body.expected,
      p_document:body.expected===0?await publicationDocument(s):null,
    });
    if(result.property_id)await listingNotice(id,"publish",null,result);
    return NextResponse.json({success:true,...result});
  }catch(e){return errorResponse(e);}
}
export {checkout as GET, checkout as POST};
