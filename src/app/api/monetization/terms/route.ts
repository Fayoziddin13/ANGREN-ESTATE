import { NextRequest, NextResponse } from "next/server";
import { normalizeE164, resolveCustomer } from "@/lib/monetization/customer";
import { hasSimplePricingSchema } from "@/lib/monetization/db";
import { normalizePromoCode, quoteListing, validateStickerCodes } from "@/lib/monetization/simplePricing";
import { errorResponse, MonetizationError } from "@/lib/monetization/errors";

export const dynamic = "force-dynamic";

/**
 * Price preview for a new listing, computed by the server (mon_price_listing_v2):
 * free first listing, base price, selected stickers, promo code discount and total.
 * The browser only sends sticker codes and the typed promo code; amounts are never read from it.
 * The Standard / Premium tiers were removed: without the simple-pricing schema there is no price.
 */
export async function POST(req: NextRequest) {
  try {
    const customer = await resolveCustomer(req);
    const body = await req.json().catch(() => ({}));
    const phone = normalizeE164(body?.contact_phone);
    if (!(await hasSimplePricingSchema())) throw new MonetizationError("pricing_unavailable");
    let promo: string | null = null;
    let promoFormatError: string | null = null;
    try {
      promo = normalizePromoCode(body?.promo_code);
    } catch {
      promoFormatError = "invalid";
    }
    const codes = validateStickerCodes(body?.sticker_codes);
    let price = await quoteListing(customer, phone, codes, promo);
    // One free listing per person: the phone Telegram verified for this profile must not have
    // used it either (the typed contact phone may be a different number).
    if (price?.free_first && customer.verifiedPhone && phone && customer.verifiedPhone !== phone) {
      const byVerified = await quoteListing(customer, customer.verifiedPhone, codes, promo);
      if (!byVerified?.free_first) price = byVerified;
    }
    return NextResponse.json({
      success: true,
      pricing_model: "simple",
      price: promoFormatError ? { ...price, promo_code: String(body?.promo_code || "").slice(0, 32), promo_error: promoFormatError } : price,
      account_status: customer.status,
      telegram_verified: customer.telegramVerified,
    });
  } catch (err) {
    return errorResponse(err);
  }
}
