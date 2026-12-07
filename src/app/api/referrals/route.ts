import { NextRequest, NextResponse } from "next/server";
import { enforceRateLimit, requestIpHash, resolveCustomer } from "@/lib/monetization/customer";
import { errorResponse, MonetizationError } from "@/lib/monetization/errors";
import { attachReferral, getReferralSummary, normalizeReferralCode } from "@/lib/monetization/referrals";

export const dynamic = "force-dynamic";

/** The signed-in customer's referral code, share links, invited people and reward balance. */
export async function GET(req: NextRequest) {
  try {
    const customer = await resolveCustomer(req);
    return NextResponse.json({ success: true, data: await getReferralSummary(customer) });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Attach the signed-in account to the person who invited it (code from a shared link).
 * Only a new account without applications can be attached, once; self, circular and
 * same-phone referrals are refused by the database. Attaching credits nothing.
 */
export async function POST(req: NextRequest) {
  try {
    const customer = await resolveCustomer(req, { requireActive: true });
    await enforceRateLimit(`ref:attach:${customer.accountId}`, 10, 3600);
    const body = await req.json().catch(() => ({}));
    const code = normalizeReferralCode(body?.code);
    if (!code) throw new MonetizationError("validation", "code");
    const channel = req.headers.get("x-telegram-init-data") ? "telegram" : "web";
    const result = await attachReferral(customer, code, channel, requestIpHash(req));
    return NextResponse.json({ success: true, data: result });
  } catch (err) {
    return errorResponse(err);
  }
}
