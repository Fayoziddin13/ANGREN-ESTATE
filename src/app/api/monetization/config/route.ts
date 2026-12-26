import { NextResponse } from "next/server";
import { hasPhase2MonetizationSchema, hasPromoReferralSchema, hasSimplePricingSchema } from "@/lib/monetization/db";
import { getMonetizationSettings } from "@/lib/monetization/settings";
import { getActivePaymentMethod } from "@/lib/monetization/manualPayments";
import { getPublicCatalog } from "@/lib/monetization/simplePricing";
import { devToolsAllowed } from "@/lib/env/safety";

export const dynamic = "force-dynamic";

/**
 * Public monetization switches and price list, used by the site to decide which
 * application form to show. If the monetization tables are not there (e.g. before
 * the migration), it reports "disabled" so the site keeps its old behaviour.
 *
 * pricing_model "simple": listing tariffs + active stickers come from the admin
 * catalog (every platform reads them here; nothing is hard-coded in the UI).
 * The Standard / Premium tiers were removed: "prices" stays empty for older clients.
 */
export async function GET() {
  try {
    const settings = await getMonetizationSettings();
    const [simple, phase2Enabled, promoReferral, method] = await Promise.all([
      hasSimplePricingSchema(),
      settings.enabled && hasPhase2MonetizationSchema(),
      settings.enabled && hasPromoReferralSchema(),
      settings.enabled ? getActivePaymentMethod().catch(() => null) : null,
    ]);
    const catalog = simple ? (settings.enabled ? await getPublicCatalog() : {tariffs:[],stickers:[]}) : null;
    return NextResponse.json({
      success: true,
      enabled: settings.enabled,
      listing_intake: simple,
      pricing_model: simple ? "simple" : "legacy",
      phase2_enabled: phase2Enabled,
      listing_payment_enabled: settings.listing_payment_enabled,
      sticker_payment_enabled: settings.sticker_payment_enabled,
      free_first_listing_enabled: settings.free_first_listing_enabled,
      free_listing_limit: settings.free_listing_limit,
      promo_codes_enabled: promoReferral && settings.promo_codes_enabled !== false,
      referral_enabled: promoReferral && Boolean(settings.referral_enabled),
      prices: { listing: null, premium: null, stickers: [] },
      catalog,
      premium_features: [],
      payment_method: "manual_card",
      payments_available: Boolean(method?.accepting),
      dev_tools: devToolsAllowed().allowed,
    });
  } catch {
    return NextResponse.json({ success: true, enabled: false, pricing_model: "legacy", phase2_enabled: false, promo_codes_enabled: false, referral_enabled: false, prices: { listing: null, premium: null, stickers: [] }, catalog: null, payments_available: false, dev_tools: false });
  }
}
