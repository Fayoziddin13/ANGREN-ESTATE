import { NextRequest, NextResponse } from "next/server";
import { getAdminSessionServer } from "@/lib/admin-auth";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { requestIpHash } from "@/lib/monetization/customer";
import { errorResponse, MonetizationError } from "@/lib/monetization/errors";
import { getMonetizationSettings, updateMonetizationSettings, validateSettingsPatch } from "@/lib/monetization/settings";
import * as admin from "@/lib/monetization/admin";
import * as manual from "@/lib/monetization/manualPayments";
import * as simple from "@/lib/monetization/simplePricing";
import * as checks from "@/lib/monetization/checks";
import * as referrals from "@/lib/monetization/referrals";

export const dynamic = "force-dynamic";

/**
 * Admin API of the monetization module (/api/admin/monetization/...).
 * The middleware already requires the admin cookie; the session is read again
 * here so every action is recorded with the admin's name.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

async function actor(): Promise<string> {
  const session = await getAdminSessionServer();
  if (!session) throw new MonetizationError("registration_required");
  return session.username || session.email || "admin";
}

function id(value: string | undefined): string {
  if (!value || !UUID.test(value)) throw new MonetizationError("not_found");
  return value;
}

function note(body: any, required: boolean): string | null {
  const s = typeof body?.note === "string" ? body.note.trim().slice(0, 1000) : "";
  if (required && !s) throw new MonetizationError("reason_required");
  return s || null;
}

type Ctx = { params: { path: string[] } };

export async function GET(req: NextRequest, { params }: Ctx) {
  try {
    await actor();
    const [resource, sub] = params.path;
    const q = req.nextUrl.searchParams;
    let data: unknown;
    switch (resource) {
      case "stats": {
        const stats = await admin.getStats();
        const days = Math.min(Math.max(Number(q.get("days") || "30") || 30, 1), 365);
        const { data: analytics } = await supabaseAdmin.rpc("mon_analytics_summary", { p_days: days }).then(
          (r) => (r.error ? { data: null } : r),
          () => ({ data: null })
        );
        data = { ...stats, analytics };
        break;
      }
      case "settings": data = await getMonetizationSettings(); break;
      case "submissions": data = sub ? await admin.getSubmissionDetail(id(sub)) : await admin.listSubmissions(q.get("status")); break;
      case "boosts": data = await admin.listBoosts(q.get("status")); break;
      case "orders": data = await admin.listOrders(q.get("status")); break;
      case "refunds": data = await admin.listRefunds(); break;
      case "prices": data = await admin.listPrices(); break;
      case "promo-codes": data = await admin.listPromoCodes(); break;
      case "promotions": data = await admin.listPromotions(); break;
      case "accounts": data = await admin.listAccounts(); break;
      case "audit": data = await admin.listAudit(q.get("entity"), q.get("entity_id")); break;
      case "payments": data = sub ? await manual.getPaymentOrderDetail(id(sub)) : await manual.listPaymentOrders(q.get("filter")); break;
      case "payment-method": data = await manual.getActivePaymentMethod(); break;
      case "sticker-types": data = await simple.listStickerTypes(); break;
      case "listing-tariffs": data = await simple.listListingTariffs(); break;
      case "checks": data = sub ? await checks.getCheckDetail(id(sub)) : await checks.listChecks(q.get("filter")); break;
      case "referrals": data = await referrals.adminReferralOverview(); break;
      default: throw new MonetizationError("not_found");
    }
    return NextResponse.json({ success: true, data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function POST(req: NextRequest, { params }: Ctx) {
  try {
    const who = await actor();
    const ip = requestIpHash(req);
    const body = await req.json().catch(() => ({}));
    const [resource, sub, action] = params.path;
    let data: unknown;

    if (resource === "submissions" && action === "approve") {
      data = await admin.approveSubmission(id(sub), who, note(body, false), ip);
    } else if (resource === "submissions" && action === "reject") {
      data = await admin.decideSubmission(id(sub), "reject", note(body, true)!, who, ip);
    } else if (resource === "submissions" && action === "revision") {
      data = await admin.decideSubmission(id(sub), "request_revision", note(body, true)!, who, ip);
    } else if (resource === "boosts" && (action === "approve" || action === "reject" || action === "revoke")) {
      data = await admin.decideBoost(id(sub), action, note(body, action !== "approve"), who);
    } else if (resource === "refunds" && action === "confirm") {
      const ref = typeof body?.provider_ref === "string" ? body.provider_ref.trim() : "";
      if (!ref) throw new MonetizationError("reference_required");
      data = await admin.confirmManualRefund(id(sub), ref, note(body, false), who);
    } else if (resource === "refunds" && action === "retry") {
      data = await admin.retryRefund(id(sub), who);
    } else if (resource === "orders" && action === "refund") {
      data = await admin.requestAdminRefund(id(sub), note(body, true)!, who);
    } else if (resource === "payments" && action === "review") {
      const act = typeof body?.action === "string" ? body.action : "";
      data = await manual.reviewPayment(id(sub), act, note(body, act === "reject" || act === "request_info"), who);
    } else if (resource === "checks" && action === "restore") {
      await checks.restoreCheck(body?.kind === "free" ? "free" : "order", id(sub), who);
      data = { ok: true };
    } else if (resource === "payment-method" && !sub) {
      data = await manual.setPaymentMethod(body, who);
    } else if (resource === "prices" && !sub) {
      data = await admin.setPrice(body, who);
    } else if (resource === "prices" && action === "deactivate") {
      await admin.deactivatePrice(id(sub), who);
      data = { ok: true };
    } else if (resource === "sticker-types" && !sub) {
      data = await simple.saveStickerType(body, who);
    } else if (resource === "listing-tariffs" && !sub) {
      data = await simple.saveListingTariff(body, who);
    } else if (resource === "property-stickers" && !sub) {
      data = await simple.setPropertySticker(body, who);
    } else if (resource === "promo-codes" && !sub) {
      data = await admin.createPromoCode(body, who);
    } else if (resource === "promotions" && !sub) {
      data = await admin.createPromotion(body, who);
    } else if (resource === "referral-codes" && !sub) {
      // Admin issues a referral link to one customer (Google or Telegram account).
      const accountId = typeof body?.account_id === "string" ? body.account_id : "";
      const linkNote = typeof body?.note === "string" ? body.note.trim().slice(0, 200) : "";
      data = await referrals.issueReferralCode(id(accountId), linkNote || null, who);
    } else if (resource === "referral-codes" && (action === "activate" || action === "deactivate")) {
      data = await referrals.setReferralCodeActive(id(sub), action === "activate", who);
    } else if (resource === "referral-accounts" && action === "pay") {
      const ref = typeof body?.payout_ref === "string" ? body.payout_ref.trim() : "";
      if (!ref) throw new MonetizationError("reference_required");
      data = await referrals.payReferralAccount(id(sub), ref, who);
    } else if (resource === "referral-rewards" && (action === "approve" || action === "reject" || action === "pay")) {
      const ref = typeof body?.payout_ref === "string" ? body.payout_ref.trim() : "";
      data = await referrals.decideReferralReward(id(sub), action, note(body, action === "reject"), ref || null, who);
    } else if (resource === "accounts" && (action === "block" || action === "unblock")) {
      data = await admin.setAccountStatus(id(sub), action === "block" ? "blocked" : "active", note(body, action === "block"), who, ip);
    } else {
      throw new MonetizationError("not_found");
    }
    return NextResponse.json({ success: true, data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function PATCH(req: NextRequest, { params }: Ctx) {
  try {
    const who = await actor();
    const body = await req.json().catch(() => ({}));
    const [resource, sub] = params.path;
    let data: unknown;
    if (resource === "settings" && !sub) {
      data = await updateMonetizationSettings(validateSettingsPatch(body), who, requestIpHash(req));
    } else if (resource === "submissions" && sub) {
      await admin.updateSubmissionPayload(id(sub), body, who);
      data = { ok: true };
    } else if (resource === "promo-codes" && sub) {
      data = await admin.updatePromoCode(id(sub), body, who);
    } else if (resource === "promotions" && sub) {
      data = await admin.updatePromotion(id(sub), body, who);
    } else {
      throw new MonetizationError("not_found");
    }
    return NextResponse.json({ success: true, data });
  } catch (err) {
    return errorResponse(err);
  }
}

export async function DELETE(req: NextRequest, { params }: Ctx) {
  try {
    const who = await actor();
    const [resource, sub] = params.path;
    const body = await req.json().catch(() => null);
    if (resource === "promo-codes") await admin.deletePromoCode(id(sub), who);
    else if (resource === "promotions") await admin.deletePromotion(id(sub), who);
    else if (resource === "referral-codes") await referrals.deleteReferralCode(id(sub), who);
    else if (resource === "sticker-types" && sub) await admin.deleteStickerType(sub, who);
    else if (resource === "submissions") await admin.deleteSubmission(id(sub), note(body, true) || "", who);
    else if (resource === "checks") await checks.deleteCheck(body?.kind === "free" ? "free" : "order", id(sub), who);
    else throw new MonetizationError("not_found");
    return NextResponse.json({ success: true });
  } catch (err) {
    return errorResponse(err);
  }
}
