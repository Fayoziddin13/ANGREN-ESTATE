import { supabaseAdmin } from "@/lib/supabaseServer";
import { hasPromoReferralSchema, unwrap } from "./db";
import { getPaymentOrderDetail } from "./manualPayments";

/**
 * Admin "Чек": every listing application and its payment in one list.
 *
 * Payment statuses (payment_orders.status): PENDING, RECEIPT_SUBMITTED, UNDER_REVIEW,
 * INFO_REQUESTED, PAID, REJECTED, CANCELLED / FAILED, REFUNDED. An application whose
 * total is 0 has no order: it is listed as "FREE". Payment approval never publishes a
 * listing (the application goes to moderation); a refund is REFUNDED only after the
 * admin confirms the transfer back with the bank reference.
 */

export const CHECK_FILTERS = [
  "all",
  "PENDING",
  "RECEIPT_SUBMITTED",
  "UNDER_REVIEW",
  "INFO_REQUESTED",
  "PAID",
  "REJECTED",
  "CANCELLED",
  "REFUNDED",
  "refund_open",
  "free",
] as const;
export type CheckFilter = (typeof CHECK_FILTERS)[number];

const OPEN_REFUND = ["REQUESTED", "PROCESSING", "MANUAL_REQUIRED", "FAILED"];
const ORDER_COLS =
  "id, account_id, service, submission_id, boost_id, plan_snapshot, base_amount_uzs, discount_uzs, final_amount_uzs, promo_code_id, discount_source, status, status_reason, provider, expires_at, paid_at, reviewed_at, reviewed_by, created_at, updated_at, payment_snapshot";
const SUB_COLS = "id, account_id, payload, billing, free_reason, moderation_status, sticker_codes, price_snapshot, contact_name, contact_phone, channel, property_id, created_at, submitted_at";

function stickersOf(snapshot: any): Array<{ code: string; label_uz: string; label_ru: string; price_uzs: number }> {
  const list = Array.isArray(snapshot?.stickers) ? snapshot.stickers : [];
  return list.map((s: any) => ({ code: String(s.code), label_uz: s.label_uz || s.code, label_ru: s.label_ru || s.code, price_uzs: Number(s.price_uzs) || 0 }));
}

function customerOf(acc: any) {
  if (!acc) return null;
  const ids = acc.customer_identities || [];
  return {
    id: acc.id,
    name: acc.display_name || null,
    phone: ids.find((i: any) => i.phone_e164)?.phone_e164 || null,
    telegram: ids.find((i: any) => i.telegram_username)?.telegram_username || null,
    email: ids.find((i: any) => i.email)?.email || null,
  };
}

function summary(sub: any) {
  if (!sub) return null;
  const p = sub.payload || {};
  return {
    id: sub.id,
    location: p.location || null,
    property_type: p.property_type || null,
    deal_type: p.deal_type || null,
    moderation_status: sub.moderation_status,
    billing: sub.billing,
    free_reason: sub.free_reason,
    property_id: sub.property_id,
    channel: sub.channel,
  };
}

/** The list for one filter plus the number of rows in every status (for the filter chips). */
export async function listChecks(filter: string | null) {
  const f: CheckFilter = (CHECK_FILTERS as readonly string[]).includes(filter || "") ? (filter as CheckFilter) : "all";

  const allOrders = unwrap(
    await supabaseAdmin.from("payment_orders").select("id, status").limit(10000)
  ) as Array<{ id: string; status: string }>;
  const openRefunds = unwrap(
    await supabaseAdmin.from("refunds").select("order_id, status").in("status", OPEN_REFUND).limit(5000)
  ) as Array<{ order_id: string; status: string }>;
  const { count: freeCount } = await supabaseAdmin
    .from("listing_submissions")
    .select("id", { count: "exact", head: true })
    .eq("billing", "free");

  const counts: Record<string, number> = { all: allOrders.length + (freeCount || 0), free: freeCount || 0, refund_open: new Set(openRefunds.map((r) => r.order_id)).size };
  for (const o of allOrders) {
    const key = o.status === "FAILED" ? "CANCELLED" : o.status;
    counts[key] = (counts[key] || 0) + 1;
  }

  // Orders for this filter.
  let orders: any[] = [];
  if (f !== "free") {
    let q = supabaseAdmin.from("payment_orders").select(ORDER_COLS).order("created_at", { ascending: false }).limit(200);
    if (f === "CANCELLED") q = q.in("status", ["CANCELLED", "FAILED"]);
    else if (f === "refund_open") q = q.in("id", openRefunds.map((r) => r.order_id).concat(["00000000-0000-0000-0000-000000000000"]));
    else if (f !== "all") q = q.eq("status", f);
    orders = unwrap(await q) as any[];
  }
  // Free applications (no order) for "free" and "all".
  let freeSubs: any[] = [];
  if (f === "free" || f === "all") {
    freeSubs = unwrap(
      await supabaseAdmin.from("listing_submissions").select(SUB_COLS).eq("billing", "free").order("created_at", { ascending: false }).limit(200)
    ) as any[];
  }

  const subIds = Array.from(new Set(orders.map((o) => o.submission_id).filter(Boolean)));
  const subs = subIds.length ? (unwrap(await supabaseAdmin.from("listing_submissions").select(SUB_COLS).in("id", subIds)) as any[]) : [];
  const orderIds = orders.map((o) => o.id);
  const [receipts, refunds] = orderIds.length
    ? await Promise.all([
        supabaseAdmin.from("payment_receipts").select("order_id, created_at").in("order_id", orderIds).then(unwrap) as Promise<any[]>,
        supabaseAdmin.from("refunds").select("order_id, status, amount_uzs").in("order_id", orderIds).then(unwrap) as Promise<any[]>,
      ])
    : [[], []];
  const promoIds = Array.from(new Set(orders.map((o) => o.promo_code_id).filter(Boolean)));
  const promos = promoIds.length ? (unwrap(await supabaseAdmin.from("promo_codes").select("id, code").in("id", promoIds)) as any[]) : [];
  const freeSubIds = freeSubs.map((s) => s.id);
  // promo_redemptions.submission_id exists only after migration 20261207120000.
  const freeRedemptions = freeSubIds.length && (await hasPromoReferralSchema())
    ? (unwrap(await supabaseAdmin.from("promo_redemptions").select("submission_id, discount_uzs, promo_codes(code)").in("submission_id", freeSubIds)) as any[])
    : [];
  const accountIds = Array.from(new Set([...orders.map((o) => o.account_id), ...freeSubs.map((s) => s.account_id)]));
  const accounts = accountIds.length
    ? (unwrap(
        await supabaseAdmin
          .from("customer_accounts")
          .select("id, display_name, customer_identities(provider, phone_e164, email, telegram_username)")
          .in("id", accountIds)
      ) as any[])
    : [];

  const orderRows = orders.map((o) => {
    const sub = subs.find((s) => s.id === o.submission_id);
    const snapshot = o.plan_snapshot || sub?.price_snapshot || {};
    const own = (receipts as any[]).filter((r) => r.order_id === o.id).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
    const refund = (refunds as any[]).find((r) => r.order_id === o.id && r.status !== "FAILED") || (refunds as any[]).find((r) => r.order_id === o.id);
    return {
      kind: "order" as const,
      id: o.id,
      order_id: o.id,
      created_at: o.created_at,
      status: o.status,
      status_reason: o.status_reason,
      amount_uzs: Number(o.final_amount_uzs),
      subtotal_uzs: Number(o.base_amount_uzs),
      discount_uzs: Number(o.discount_uzs) || 0,
      promo_code: promos.find((p) => p.id === o.promo_code_id)?.code || snapshot?.promo?.code || null,
      stickers: stickersOf(snapshot),
      service: o.service,
      customer: customerOf(accounts.find((a) => a.id === o.account_id)),
      submission: summary(sub),
      receipt_count: own.length,
      last_receipt_at: own[0]?.created_at ?? null,
      refund_status: refund?.status ?? null,
      reviewed_by: o.reviewed_by,
      reviewed_at: o.reviewed_at,
    };
  });
  const freeRows = freeSubs.map((s) => {
    const red = freeRedemptions.find((r) => r.submission_id === s.id);
    return {
      kind: "free" as const,
      id: s.id,
      order_id: null,
      created_at: s.created_at,
      status: "FREE",
      status_reason: null,
      amount_uzs: 0,
      subtotal_uzs: Number(s.price_snapshot?.subtotal_uzs ?? s.price_snapshot?.total_uzs ?? 0),
      discount_uzs: Number(s.price_snapshot?.discount_uzs ?? 0),
      promo_code: red?.promo_codes?.code || s.price_snapshot?.promo?.code || null,
      stickers: stickersOf(s.price_snapshot),
      service: "listing",
      customer: customerOf(accounts.find((a) => a.id === s.account_id)),
      submission: summary(s),
      receipt_count: 0,
      last_receipt_at: null,
      refund_status: null,
      reviewed_by: null,
      reviewed_at: null,
    };
  });

  const rows = [...orderRows, ...freeRows].sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)).slice(0, 200);
  return { filter: f, counts, rows };
}

/** One order: receipts (short signed URLs), decisions, refunds, the application and the full history. */
export async function getCheckDetail(orderId: string) {
  const detail = await getPaymentOrderDetail(orderId);
  const order: any = detail.order;
  const sub = order.submission_id
    ? (unwrap(await supabaseAdmin.from("listing_submissions").select(SUB_COLS).eq("id", order.submission_id).maybeSingle()) as any)
    : null;
  const promo = order.promo_code_id
    ? (unwrap(await supabaseAdmin.from("promo_codes").select("id, code, discount_type, discount_value").eq("id", order.promo_code_id).maybeSingle()) as any)
    : null;
  const entityIds = [order.id, ...(detail.refunds || []).map((r: any) => r.id), ...(sub ? [sub.id] : [])];
  const history = unwrap(
    await supabaseAdmin
      .from("monetization_audit_logs")
      .select("id, created_at, actor_type, actor_id, action, entity, entity_id, reason, after_state")
      .in("entity_id", entityIds)
      .order("created_at", { ascending: true })
      .limit(200)
  ) as any[];
  const snapshot = order.plan_snapshot || sub?.price_snapshot || {};
  return {
    ...detail,
    submission: summary(sub),
    contact: sub ? { name: sub.contact_name, phone: sub.contact_phone } : null,
    stickers: stickersOf(snapshot),
    promo: promo ? { code: promo.code, discount_type: promo.discount_type, discount_value: promo.discount_value } : snapshot?.promo ? { code: snapshot.promo.code } : null,
    // History of the audit log without personal data beyond what the admin already sees.
    history: history.map((h) => ({
      id: h.id,
      created_at: h.created_at,
      actor: `${h.actor_type}${h.actor_id ? `:${String(h.actor_id).slice(0, 24)}` : ""}`,
      action: h.action,
      entity: h.entity,
      reason: h.reason,
    })),
  };
}
