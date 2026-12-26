import { listingNotice } from "@/lib/monetization/listingNotice";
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

/** All new applications go to moderation first. */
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
    if (!created.idempotent) await listingNotice(created.submission_id,"received");
    const checkout = created.order_id
      ? { order_id: created.order_id, provider: "manual_card", redirect_url: `/kabinet/tolov/${created.order_id}` }
      : null;
    return NextResponse.json({ success: true, submission: created, checkout });
  } catch (err) {
    return errorResponse(err);
  }
}
