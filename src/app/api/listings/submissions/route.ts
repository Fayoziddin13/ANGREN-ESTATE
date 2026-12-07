import { NextRequest, NextResponse } from "next/server";
import { enforceRateLimit, requestIpHash, resolveCustomer } from "@/lib/monetization/customer";
import { getCustomerDashboard, validateSubmissionInput } from "@/lib/monetization/submissions";
import { errorResponse, MonetizationError } from "@/lib/monetization/errors";
import { hasSimplePricingSchema } from "@/lib/monetization/db";
import { normalizePromoCode, submitListingSimple, validateStickerCodes } from "@/lib/monetization/simplePricing";

export const dynamic = "force-dynamic";

/** The signed-in customer's applications, orders, stickers and refunds. */
export async function GET(req: NextRequest) {
  try {
    const customer = await resolveCustomer(req);
    return NextResponse.json({ success: true, ...(await getCustomerDashboard(customer)) });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * New listing application (web, mobile web and Telegram Mini App use this one route).
 * Requires a Telegram account with a phone verified by Telegram (Google sign-in alone is
 * not enough) and an active account. The server decides free or paid and the price; a
 * paid application waits for payment, then goes to the admin queue. Nothing is public
 * until an admin approves and publishes it.
 */
export async function POST(req: NextRequest) {
  try {
    const customer = await resolveCustomer(req, { requireActive: true, requireTelegramVerified: true });
    await enforceRateLimit(`mon:submit:${customer.accountId}`, 10, 3600);
    const body = await req.json().catch(() => null);
    const input = validateSubmissionInput(body, customer.accountId);
    const channel = req.headers.get("x-telegram-init-data") ? "telegram" : "web";

    // One pricing engine for every platform. The Standard / Premium tiers were removed,
    // so there is no other price list to fall back to.
    if (!(await hasSimplePricingSchema())) throw new MonetizationError("pricing_unavailable");
    const stickerCodes = validateStickerCodes(body?.sticker_codes);
    const promo = normalizePromoCode(body?.promo_code);
    const created = await submitListingSimple(customer, input, stickerCodes, channel, requestIpHash(req), promo);
    // Total 0 -> no order, no payment page. Total > 0 -> the order already exists.
    const checkout = created.order_id
      ? { order_id: created.order_id, provider: "manual_card", redirect_url: `/kabinet/tolov/${created.order_id}` }
      : null;
    return NextResponse.json({ success: true, submission: created, checkout });
  } catch (err) {
    return errorResponse(err);
  }
}
