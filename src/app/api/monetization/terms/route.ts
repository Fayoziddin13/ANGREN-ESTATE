import { NextRequest, NextResponse } from "next/server";
import { normalizeE164, resolveCustomer } from "@/lib/monetization/customer";
import { getListingTerms } from "@/lib/monetization/submissions";
import { hasSimplePricingSchema } from "@/lib/monetization/db";
import { quoteListing, validateStickerCodes } from "@/lib/monetization/simplePricing";
import { errorResponse } from "@/lib/monetization/errors";

export const dynamic = "force-dynamic";

/**
 * Price preview for a new listing, computed by the server.
 * Simple pricing: { price } from mon_price_listing (free first listing, base, stickers, total).
 * Older schema: the previous terms (free first listing or tier price with discounts).
 */
export async function POST(req: NextRequest) {
  try {
    const customer = await resolveCustomer(req);
    const body = await req.json().catch(() => ({}));
    const phone = normalizeE164(body?.contact_phone);
    if (await hasSimplePricingSchema()) {
      const price = await quoteListing(customer, phone, validateStickerCodes(body?.sticker_codes));
      return NextResponse.json({ success: true, pricing_model: "simple", price, account_status: customer.status });
    }
    const promo = typeof body?.promo_code === "string" && body.promo_code.trim() ? body.promo_code.trim().toUpperCase() : null;
    const tier = body?.listing_tier === "premium" ? "premium" : "standard";
    const terms = await getListingTerms(customer, phone, promo, tier);
    return NextResponse.json({ success: true, terms, account_status: customer.status });
  } catch (err) {
    return errorResponse(err);
  }
}
