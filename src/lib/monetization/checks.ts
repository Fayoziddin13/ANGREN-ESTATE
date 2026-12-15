import { supabaseAdmin } from "@/lib/supabaseServer";
import { mutateAppSetting } from "@/lib/appSettingsCas";
import { audit, hasPromoReferralSchema, unwrap } from "./db";
import { MonetizationError } from "./errors";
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
  "deleted",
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

// ------------------------------------------------------------------ deleting

/**
 * A deleted check leaves the list, the payment record does not leave the database: receipts and
 * decisions are financial evidence (append-only there, and the receipt hash stops the same
 * receipt from being used twice). So a deleted check can also be restored.
 */
const DELETED_KEY = "monetization_deleted_checks";
/** The admin still owes a decision: such a check is never out of sight. */
const UNDECIDED = ["RECEIPT_SUBMITTED", "UNDER_REVIEW"];
export type CheckKind = "order" | "free";
type Deleted = Record<string, { at: string; by: string }>;

async function loadDeleted(): Promise<Deleted> {
  const row = unwrap(await supabaseAdmin.from("app_settings").select("value").eq("key", DELETED_KEY).maybeSingle()) as { value: Deleted } | null;
  return row?.value || {};
}

/** Deleted and nothing to decide. A new receipt or an open refund brings the check back by itself. */
export function isDeletedCheck(deleted: Deleted, kind: CheckKind, row: { id: string; status?: string }, openRefundOrders: ReadonlySet<string>): boolean {
  if (!deleted[`${kind}:${row.id}`]) return false;
  return kind === "free" || (!UNDECIDED.includes(row.status || "") && !openRefundOrders.has(row.id));
}

export async function deleteCheck(kind: CheckKind, id: string, actorId: string): Promise<void> {
  if (kind === "order") {
    const order = unwrap(await supabaseAdmin.from("payment_orders").select("id, status").eq("id", id).maybeSingle()) as { status: string } | null;
    if (!order) throw new MonetizationError("not_found");
    if (UNDECIDED.includes(order.status)) throw new MonetizationError("check_undecided");
    const refunds = unwrap(await supabaseAdmin.from("refunds").select("id").eq("order_id", id).in("status", OPEN_REFUND).limit(1)) as unknown[];
    if (refunds.length) throw new MonetizationError("check_refund_open");
  } else {
    const sub = unwrap(await supabaseAdmin.from("listing_submissions").select("id").eq("id", id).eq("billing", "free").maybeSingle());
    if (!sub) throw new MonetizationError("not_found");
  }
  await mutateAppSetting<Deleted>(supabaseAdmin, DELETED_KEY, (current) => ({
    ...current,
    [`${kind}:${id}`]: { at: new Date().toISOString(), by: actorId },
  }));
  await audit({ actorType: "admin", actorId, action: "check.deleted", entity: kind === "order" ? "payment_order" : "listing_submission", entityId: id });
}

export async function restoreCheck(kind: CheckKind, id: string, actorId: string): Promise<void> {
  const { written } = await mutateAppSetting<Deleted>(supabaseAdmin, DELETED_KEY, (current) => {
    if (!current?.[`${kind}:${id}`]) return undefined;
    const { [`${kind}:${id}`]: _removed, ...rest } = current;
    return rest;
  });
  if (!written) throw new MonetizationError("not_found");
  await audit({ actorType: "admin", actorId, action: "check.restored", entity: kind === "order" ? "payment_order" : "listing_submission", entityId: id });
}

/** PostgREST returns at most 1000 rows per request; the counts need all of them. */
async function everyRow<T>(page: (from: number, to: number) => PromiseLike<any>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += 1000) {
    const part = unwrap(await page(from, from + 999)) as T[];
    rows.push(...part);
    if (part.length < 1000) return rows;
  }
}

/** The list for one filter plus the number of rows in every status (for the filter chips). */
export async function listChecks(filter: string | null) {
  const f: CheckFilter = (CHECK_FILTERS as readonly string[]).includes(filter || "") ? (filter as CheckFilter) : "all";

  const allOrders = await everyRow<{ id: string; status: string }>((a, b) =>
    supabaseAdmin.from("payment_orders").select("id, status").order("id").range(a, b)
  );
  const openRefunds = unwrap(
    await supabaseAdmin.from("refunds").select("order_id, status").in("status", OPEN_REFUND).limit(5000)
  ) as Array<{ order_id: string; status: string }>;
  const allFree = await everyRow<{ id: string }>((a, b) =>
    supabaseAdmin.from("listing_submissions").select("id").eq("billing", "free").order("id").range(a, b)
  );
  const deleted = await loadDeleted();
  const openRefundOrders = new Set(openRefunds.map((r) => r.order_id));
  const gone = (kind: CheckKind) => (row: { id: string; status?: string }) => isDeletedCheck(deleted, kind, row, openRefundOrders);
  const deletedOrders = allOrders.filter(gone("order")).map((o) => o.id);
  const deletedFree = allFree.filter(gone("free")).map((s) => s.id);
  const NONE = "00000000-0000-0000-0000-000000000000";

  const freeCount = allFree.length - deletedFree.length;
  const counts: Record<string, number> = {
    all: allOrders.length - deletedOrders.length + freeCount,
    free: freeCount,
    refund_open: openRefundOrders.size,
    deleted: deletedOrders.length + deletedFree.length,
  };
  for (const o of allOrders) {
    if (deletedOrders.includes(o.id)) continue;
    const key = o.status === "FAILED" ? "CANCELLED" : o.status;
    counts[key] = (counts[key] || 0) + 1;
  }

  // Orders for this filter.
  let orders: any[] = [];
  if (f !== "free") {
    let q = supabaseAdmin.from("payment_orders").select(ORDER_COLS).order("created_at", { ascending: false }).limit(200 + deletedOrders.length);
    if (f === "CANCELLED") q = q.in("status", ["CANCELLED", "FAILED"]);
    else if (f === "refund_open") q = q.in("id", [...openRefundOrders, NONE]);
    else if (f === "deleted") q = q.in("id", [...deletedOrders.slice(-200), NONE]);
    else if (f !== "all") q = q.eq("status", f);
    orders = (unwrap(await q) as any[]).filter((o) => gone("order")(o) === (f === "deleted"));
  }
  // Free applications (no order) for "free" and "all".
  let freeSubs: any[] = [];
  if (f === "free" || f === "all" || f === "deleted") {
    let q = supabaseAdmin.from("listing_submissions").select(SUB_COLS).eq("billing", "free").order("created_at", { ascending: false }).limit(200 + deletedFree.length);
    if (f === "deleted") q = q.in("id", [...deletedFree.slice(-200), NONE]);
    freeSubs = (unwrap(await q) as any[]).filter((s) => gone("free")(s) === (f === "deleted"));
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
