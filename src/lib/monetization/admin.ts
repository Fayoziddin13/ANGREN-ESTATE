import { composeDescription } from "@/lib/aiImport/core";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { getMonetizationSettings } from "./settings";
import { listingNotice } from "./listingNotice";
import { createProperty } from "@/lib/properties";
import { audit, hasPromoReferralSchema, isMissingSchemaError, monRpc, unwrap } from "./db";
import { MonetizationError, fromDbError } from "./errors";
import { processRefund } from "./orders";
import { publishSubmissionPhotos, signedPhotoUrls } from "./uploads";
import { validateListingPayload, type ListingPayload } from "./submissions";

/** Admin actions of the monetization module. Every state change is audited in SQL or here. */

const TYPE_TITLES: Record<string, { uz: string; ru: string }> = {
  apartment: { uz: "Kvartira", ru: "Квартира" },
  house: { uz: "Hovli / Uy", ru: "Дом" },
  commercial: { uz: "Tijorat obyekti", ru: "Коммерческий объект" },
  land: { uz: "Yer uchastkasi", ru: "Земельный участок" },
  other: { uz: "Obyekt", ru: "Объект" },
};
const USD_RATE_FALLBACK = 12850;

// ------------------------------------------------------------- queue ---

export async function listSubmissions(status?: string | null) {
  let query = supabaseAdmin
    .from("listing_submissions")
    .select(
      "id, account_id, channel, contact_name, contact_phone, phone_verified, preferred_channel, payload, photos, billing, free_reason, listing_tier, moderation_status, revision_count, admin_note, flags, property_id, created_at, submitted_at, reviewed_at, customer_accounts(status, display_name), customer_identities(provider, email, telegram_username)"
    )
    .order("submitted_at", { ascending: false, nullsFirst: false })
    .limit(300);
  if (status && status !== "all") query = query.eq("moderation_status", status);
  const rows = unwrap(await query) as any[];

  const ids = rows.map((r) => r.id);
  const orders = ids.length
    ? (unwrap(
        await supabaseAdmin
          .from("payment_orders")
          .select("id, submission_id, status, final_amount_uzs, discount_uzs, paid_at, created_at")
          .in("submission_id", ids)
          .order("created_at", { ascending: false })
      ) as any[])
    : [];
  return rows.map((r) => ({ ...r, orders: orders.filter((o) => o.submission_id === r.id) }));
}

export async function getSubmissionDetail(id: string) {
  const sub = unwrap(
    await supabaseAdmin
      .from("listing_submissions")
      .select("*, customer_accounts(id, status, status_reason, display_name, created_at), customer_identities(provider, provider_subject, email, phone_e164, phone_verified, telegram_username)")
      .eq("id", id)
      .maybeSingle()
  ) as any;
  if (!sub) throw new MonetizationError("not_found");

  const [photoUrls, orders, claims, auditRows, otherSubs] = await Promise.all([
    signedPhotoUrls(Array.isArray(sub.photos) ? sub.photos : []),
    supabaseAdmin.from("payment_orders").select("*").eq("submission_id", id).order("created_at", { ascending: false }),
    supabaseAdmin.from("free_listing_claims").select("*").eq("submission_id", id),
    supabaseAdmin
      .from("monetization_audit_logs")
      .select("id, created_at, actor_type, actor_id, action, before_state, after_state, reason")
      .eq("entity_id", id)
      .order("created_at", { ascending: false })
      .limit(50),
    supabaseAdmin
      .from("listing_submissions")
      .select("id, moderation_status, billing, created_at")
      .eq("account_id", sub.account_id)
      .neq("id", id)
      .order("created_at", { ascending: false })
      .limit(20),
  ]);
  const orderRows = unwrap(orders) as any[];
  const refunds = orderRows.length
    ? (unwrap(await supabaseAdmin.from("refunds").select("*").in("order_id", orderRows.map((o) => o.id))) as any[])
    : [];


  return {
    submission: sub,
    photo_urls: (sub.photos || []).map((p: string) => photoUrls[p] || null),
    orders: orderRows.map(({payment_snapshot, ...order}) => order),
    refunds,
    claims: unwrap(claims),
    audit: unwrap(auditRows),
    other_submissions: unwrap(otherSubs),
  };
}

export async function updateSubmissionPayload(id: string, body: any, actorId: string) {
  const payload: ListingPayload = validateListingPayload(body);
  await monRpc("mon_admin_update_submission", {
    p_submission_id: id,
    p_payload: payload,
    p_photos: null,
    p_actor_id: actorId,
  });
}

/**
 * Approve an application: publish its photos, create the property as a DRAFT and
 * link it. The listing becomes public only when an admin publishes the draft in
 * the usual property editor.
 */
export async function approveSubmission(id: string, actorId: string, note: string | null, ipHash: string | null) {
  const sub = unwrap(
    await supabaseAdmin.from("listing_submissions").select("*").eq("id", id).maybeSingle()
  ) as any;
  if (!sub) throw new MonetizationError("not_found");
  if (sub.moderation_status !== "PENDING_REVIEW") throw new MonetizationError("invalid_state");

  if (sub.review_first) return finishReview(sub, null, actorId, note);
  const p = sub.payload || {};
  const propertyId = `prop-${Date.now()}`;
  const photoUrls = await publishSubmissionPhotos(Array.isArray(sub.photos) ? sub.photos : [], propertyId);
  const title = TYPE_TITLES[p.property_type] || TYPE_TITLES.other;
  const price = Number(p.price) || 0;
  const priceUzs = p.currency === "UZS" ? price : Math.round(price * USD_RATE_FALLBACK);
  const priceUsd = p.currency === "USD" ? price : Math.round(price / USD_RATE_FALLBACK);

  const created = await createProperty({
    id: propertyId,
    status: "draft",
    deal_type: p.deal_type,
    transaction_type: p.deal_type,
    property_type: p.property_type,
    title_uz: `${title.uz} — ${p.location}`.slice(0, 150),
    title_ru: `${title.ru} — ${p.location}`.slice(0, 150),
    description_uz: p.description || "",
    description_ru: p.description || "",
    price: priceUzs,
    price_uzs: priceUzs,
    price_usd: priceUsd,
    currency: p.currency === "UZS" ? "UZS" : "USD",
    area: Number(p.area) || 0,
    area_sqm: Number(p.area) || 0,
    rooms: Number(p.rooms) || 1,
    address: p.location,
    address_uz: p.location,
    address_ru: p.location,
    photos: photoUrls,
    main_image: photoUrls[0],
    contact_phone: sub.contact_phone,
    owner_phone: sub.contact_phone,
    owner_phone_visible: false,
    // Stickers chosen in the form become active on approval (listing_stickers); no tier badge.
    badges: [],
  } as any);

  return monRpc<Record<string, any>>("mon_moderate_submission", {
    p_submission_id: id,
    p_action: "approve",
    p_note: note,
    p_actor_id: actorId,
    p_property_id: created.id,
    p_ip_hash: ipHash,
  });
}

export async function decideSubmission(
  id: string,
  action: "reject" | "request_revision",
  note: string,
  actorId: string,
  ipHash: string | null
) {
  const result = await monRpc<{ status: string; refund_id: string | null }>("mon_moderate_submission", {
    p_submission_id: id,
    p_action: action,
    p_note: note,
    p_actor_id: actorId,
    p_property_id: null,
    p_ip_hash: ipHash,
  });
  if (result.refund_id) await processRefund(result.refund_id, { type: "admin", id: actorId });
  await listingNotice(id, action, note);
  return result;
}

// ------------------------------------------------------------ stickers ---

export async function listBoosts(status?: string | null) {
  let query = supabaseAdmin
    .from("property_boosts")
    .select("*, customer_accounts(display_name, status)")
    .order("created_at", { ascending: false })
    .limit(300);
  if (status && status !== "all") query = query.eq("status", status);
  const rows = unwrap(await query) as any[];
  const ids = rows.map((r) => r.id);
  const orders = ids.length
    ? (unwrap(
        await supabaseAdmin
          .from("payment_orders")
          .select("id, boost_id, status, final_amount_uzs, paid_at")
          .in("boost_id", ids)
          .order("created_at", { ascending: false })
      ) as any[])
    : [];
  const now = Date.now();
  return rows.map((r) => ({
    ...r,
    is_running: r.status === "ACTIVE" && Date.parse(r.starts_at) <= now && Date.parse(r.ends_at) > now,
    is_expired: r.status === "ACTIVE" && Date.parse(r.ends_at) <= now,
    orders: orders.filter((o) => o.boost_id === r.id),
  }));
}

export async function decideBoost(id: string, action: "approve" | "reject" | "revoke", note: string | null, actorId: string) {
  const result = await monRpc<{ status: string; refund_id: string | null }>("mon_moderate_boost", {
    p_boost_id: id,
    p_action: action,
    p_note: note,
    p_actor_id: actorId,
  });
  if (result.refund_id) await processRefund(result.refund_id, { type: "admin", id: actorId });
  return result;
}

// --------------------------------------------------------- money views ---

export async function listOrders(status?: string | null) {
  let query = supabaseAdmin
    .from("payment_orders")
    .select("*, customer_accounts(display_name)")
    .order("created_at", { ascending: false })
    .limit(500);
  if (status && status !== "all") query = query.eq("status", status);
  return unwrap(await query);
}

export async function listRefunds() {
  return unwrap(
    await supabaseAdmin
      .from("refunds")
      .select("*, payment_orders(id, service, final_amount_uzs, provider, account_id, submission_id, boost_id)")
      .order("created_at", { ascending: false })
      .limit(300)
  );
}

/** Admin confirms a refund made by hand in the provider cabinet (needs the provider reference). */
export async function confirmManualRefund(refundId: string, providerRef: string, note: string | null, actorId: string) {
  // A refund still waiting for processing is first handed to the manual flow (card payments
  // cannot be refunded automatically); it is never marked done without a reference.
  const current = unwrap(await supabaseAdmin.from("refunds").select("status").eq("id", refundId).maybeSingle()) as { status: string } | null;
  if (!current) throw new MonetizationError("not_found");
  if (current.status === "REQUESTED") await processRefund(refundId, { type: "admin", id: actorId });
  return monRpc<string>("mon_settle_refund", {
    p_refund_id: refundId,
    p_status: "MANUAL_CONFIRMED",
    p_provider_ref: providerRef,
    p_note: note,
    p_actor_type: "admin",
    p_actor_id: actorId,
  });
}

/** Admin exception: refund a paid order outside the automatic rules (reason required). */
export async function requestAdminRefund(orderId: string, reason: string, actorId: string) {
  const refundId = await monRpc<string>("mon_request_refund", {
    p_order_id: orderId,
    p_reason: reason,
    p_initiated_by: "admin",
    p_actor_id: actorId,
    p_note: null,
  });
  await processRefund(refundId, { type: "admin", id: actorId });
  return refundId;
}

/** Try a failed refund again (a new refund record is created). */
export async function retryRefund(refundId: string, actorId: string) {
  const refund = unwrap(await supabaseAdmin.from("refunds").select("order_id, status, reason").eq("id", refundId).single()) as any;
  if (refund.status !== "FAILED") throw new MonetizationError("invalid_state");
  return requestAdminRefund(refund.order_id, `retry: ${refund.reason}`, actorId);
}

export function computeRevenueStats(
  orders: Array<{ id: string; service: string; status: string; final_amount_uzs: number; paid_at: string | null }>,
  doneRefunds: Array<{ order_id: string; amount_uzs: number; status: string; completed_at: string | null }>,
  now = Date.now()
) {
  const day = 86_400_000;
  // Paid orders may transition to REFUNDED in Phase 2 when settled; gross includes both PAID and REFUNDED
  // so subtracting completed refunds yields true net revenue without double-subtracting.
  const isPaidOrRefunded = (status: string) => status === "PAID" || status === "REFUNDED";
  const sumPaid = (since: number) =>
    orders
      .filter((o) => isPaidOrRefunded(o.status) && o.paid_at && Date.parse(o.paid_at) >= since)
      .reduce((s, o) => s + Number(o.final_amount_uzs), 0);
  const sumRefunded = (since: number) =>
    doneRefunds
      .filter((r) => r.completed_at && Date.parse(r.completed_at) >= since)
      .reduce((s, r) => s + Number(r.amount_uzs), 0);
  const period = (since: number) => {
    const gross = sumPaid(since);
    const refunded = sumRefunded(since);
    return { gross, refunded, net: Math.max(0, gross - refunded) };
  };

  return {
    today: period(now - (now % day)),
    last_7_days: period(now - 7 * day),
    last_30_days: period(now - 30 * day),
    all_time: period(0),
    by_service: {
      listing: orders
        .filter((o) => ["listing", "bundle", "renewal", "repost"].includes(o.service) && o.status === "PAID")
        .reduce((s, o) => s + Number(o.final_amount_uzs), 0),
      sticker: orders
        .filter((o) => o.service === "sticker" && o.status === "PAID")
        .reduce((s, o) => s + Number(o.final_amount_uzs), 0),
    },
  };
}

export async function getStats() {
  const orders = unwrap(
    await supabaseAdmin.from("payment_orders").select("id, service, status, final_amount_uzs, paid_at").limit(10000)
  ) as Array<{ id: string; service: string; status: string; final_amount_uzs: number; paid_at: string | null }>;
  const doneRefunds = unwrap(
    await supabaseAdmin.from("refunds").select("order_id, amount_uzs, status, completed_at").in("status", ["SUCCEEDED", "MANUAL_CONFIRMED"]).limit(10000)
  ) as Array<{ order_id: string; amount_uzs: number; status: string; completed_at: string | null }>;
  const revenue = computeRevenueStats(orders, doneRefunds);

  const count = async (table: string, column: string, value: string) => {
    const { count: c } = await supabaseAdmin.from(table).select("id", { count: "exact", head: true }).eq(column, value);
    return c || 0;
  };
  const { count: paymentsToReview } = await supabaseAdmin
    .from("payment_orders")
    .select("id", { count: "exact", head: true })
    .in("status", ["RECEIPT_SUBMITTED", "UNDER_REVIEW"]);
  const [pendingReview, awaitingPayment, revision, boostsPending, refundsOpen, refundsManual] = await Promise.all([
    count("listing_submissions", "moderation_status", "PENDING_REVIEW"),
    count("listing_submissions", "moderation_status", "AWAITING_PAYMENT"),
    count("listing_submissions", "moderation_status", "REVISION_REQUIRED"),
    count("property_boosts", "status", "PENDING_APPROVAL"),
    count("refunds", "status", "REQUESTED"),
    count("refunds", "status", "MANUAL_REQUIRED"),
  ]);
  // Simple pricing: stickers of published listings live in listing_stickers.
  const { count: activeStickers, error: stickerErr } = await supabaseAdmin
    .from("listing_stickers")
    .select("id", { count: "exact", head: true })
    .eq("status", "active");

  return {
    revenue,
    counts: {
      pending_review: pendingReview,
      awaiting_payment: awaitingPayment,
      revision_required: revision,
      stickers_pending: boostsPending,
      stickers_running: stickerErr ? 0 : activeStickers || 0,
      refunds_open: refundsOpen,
      refunds_manual: refundsManual,
      orders_paid: orders.filter((o) => o.status === "PAID" || o.status === "REFUNDED").length,
      orders_refunded: new Set(doneRefunds.map((r) => r.order_id)).size,
      payments_to_review: paymentsToReview || 0,
    },
  };
}

export async function listAudit(entity?: string | null, entityId?: string | null) {
  let query = supabaseAdmin
    .from("monetization_audit_logs")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(300);
  if (entity) query = query.eq("entity", entity);
  if (entityId) query = query.eq("entity_id", entityId);
  return unwrap(await query);
}

// ------------------------------------------------------------- pricing ---

export async function listPrices() {
  const plans = unwrap(
    await supabaseAdmin
      .from("pricing_plans")
      .select("*")
      .order("is_active", { ascending: false })
      .order("created_at", { ascending: false })
      .limit(200)
  ) as any[];
  return { active: plans.filter((p) => p.is_active), history: plans.filter((p) => !p.is_active).slice(0, 50) };
}

/**
 * The Standard / Premium tiers and the daily sticker price list (pricing_plans) were
 * removed. Listing prices are the listing tariffs, sticker prices the sticker catalog
 * (simple pricing); pricing_plans stays read-only for history.
 */
export async function setPrice(_body: any, _actorId: string): Promise<never> {
  throw new MonetizationError("legacy_pricing_removed");
}

export async function deactivatePrice(planId: string, actorId: string) {
  await monRpc("mon_deactivate_price", { p_plan_id: planId, p_actor_id: actorId });
}

// --------------------------------------------------- promo codes / sales ---

function parseDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === "") return null;
  const t = Date.parse(String(value));
  if (!Number.isFinite(t)) throw new MonetizationError("validation", field);
  return new Date(t).toISOString();
}

function parseServices(value: unknown): string[] {
  const allowed = new Set(["listing", "sticker", "bundle", "renewal", "repost"]);
  const list = Array.isArray(value) ? value.filter((s) => typeof s === "string" && allowed.has(s)) : [];
  if (!list.length) throw new MonetizationError("validation", "services");
  return Array.from(new Set(list));
}

function parseDiscount(body: any) {
  const type = body?.discount_type === "fixed" ? "fixed" : body?.discount_type === "percent" ? "percent" : null;
  const value = Number(body?.discount_value);
  if (!type || !Number.isInteger(value) || value < 1) throw new MonetizationError("validation", "discount");
  if (type === "percent" && value > 99) throw new MonetizationError("validation", "discount");
  return { type, value };
}

// Promo codes apply to the simple pricing of a listing: "listing" = the base price,
// "sticker" = the selected stickers (optionally only some sticker codes).
const PROMO_SERVICES = ["listing", "sticker"] as const;
const PROMO_TYPES = ["percent", "fixed", "free"] as const;

function optionalInt(value: unknown, field: string, min: number, max: number): number | null {
  if (value === undefined || value === null || value === "") return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min || n > max) throw new MonetizationError("validation", field);
  return n;
}

/** Validate a promo code from the admin panel (all fields for create; only present fields for an edit). */
export async function parsePromoBody(body: any, partial: boolean): Promise<Record<string, unknown>> {
  const src = body && typeof body === "object" ? body : {};
  const has = (k: string) => !partial || k in src;
  const row: Record<string, unknown> = {};

  if (has("code")) {
    const code = typeof src.code === "string" ? src.code.trim().toUpperCase() : "";
    if (!/^[A-Z0-9_-]{3,32}$/.test(code)) throw new MonetizationError("validation", "code");
    row.code = code;
  }
  if (has("discount_type") || has("discount_value")) {
    const type = PROMO_TYPES.includes(src.discount_type) ? src.discount_type : null;
    if (!type) throw new MonetizationError("validation", "discount_type");
    // "free": the applicable part costs 0 (stored as 100 for the positive-value constraint).
    const value = type === "free" ? 100 : Number(src.discount_value);
    if (!Number.isInteger(value) || value < 1 || value > 100_000_000) throw new MonetizationError("validation", "discount_value");
    if (type === "percent" && value > 99) throw new MonetizationError("validation", "discount_value");
    row.discount_type = type;
    row.discount_value = value;
  }
  if (has("services")) {
    const list = Array.isArray(src.services) ? src.services.filter((s: unknown) => PROMO_SERVICES.includes(s as any)) : [];
    if (!list.length) throw new MonetizationError("validation", "services");
    row.services = Array.from(new Set(list));
  }
  if (has("sticker_types")) {
    const list = Array.isArray(src.sticker_types) ? Array.from(new Set(src.sticker_types.filter((s: unknown) => typeof s === "string"))) as string[] : [];
    if (list.length) {
      const known = unwrap(await supabaseAdmin.from("sticker_types").select("code").in("code", list)) as Array<{ code: string }>;
      if (known.length !== list.length) throw new MonetizationError("invalid_sticker_type");
    }
    row.sticker_types = list.length ? list : null;
  }
  if (has("min_order_uzs")) row.min_order_uzs = optionalInt(src.min_order_uzs, "min_order_uzs", 0, 1_000_000_000) ?? 0;
  if (has("max_discount_uzs")) row.max_discount_uzs = optionalInt(src.max_discount_uzs, "max_discount_uzs", 1, 1_000_000_000);
  if (has("max_uses")) row.max_uses = optionalInt(src.max_uses, "max_uses", 1, 1_000_000);
  if (has("per_account_limit")) row.per_account_limit = optionalInt(src.per_account_limit, "per_account_limit", 1, 1000) ?? 1;
  if (has("starts_at")) row.starts_at = parseDate(src.starts_at, "starts_at");
  if (has("ends_at")) row.ends_at = parseDate(src.ends_at, "ends_at");
  if (has("is_active")) row.is_active = src.is_active !== false;
  if (has("note")) row.note = typeof src.note === "string" && src.note.trim() ? src.note.trim().slice(0, 300) : null;
  // "free" codes and codes for catalog stickers need migration 20261207120000 (relaxed checks).
  if ((row.discount_type === "free" || (Array.isArray(row.sticker_types) && row.sticker_types.length)) && !(await hasPromoReferralSchema())) {
    throw new MonetizationError("phase2_required");
  }
  return row;
}

export async function listPromoCodes() {
  const codes = unwrap(await supabaseAdmin.from("promo_codes").select("*").order("created_at", { ascending: false })) as any[];
  const redemptions = codes.length
    ? (unwrap(await supabaseAdmin.from("promo_redemptions").select("promo_code_id, state, discount_uzs")) as any[])
    : [];
  return codes.map((c) => {
    const mine = redemptions.filter((r) => r.promo_code_id === c.id);
    return {
      ...c,
      uses_consumed: mine.filter((r) => r.state === "consumed").length,
      uses_reserved: mine.filter((r) => r.state === "reserved").length,
      uses_released: mine.filter((r) => r.state === "released").length,
      discount_given_uzs: mine.filter((r) => r.state === "consumed").reduce((s, r) => s + Number(r.discount_uzs), 0),
    };
  });
}

function checkPromoDates(row: Record<string, unknown>, before?: any) {
  const starts = (row.starts_at ?? before?.starts_at ?? null) as string | null;
  const ends = (row.ends_at ?? before?.ends_at ?? null) as string | null;
  if (starts && ends && Date.parse(ends) <= Date.parse(starts)) throw new MonetizationError("validation", "dates");
}

export async function createPromoCode(body: any, actorId: string) {
  const row = await parsePromoBody(body, false);
  checkPromoDates(row);
  const exists = unwrap(await supabaseAdmin.from("promo_codes").select("id").eq("code", row.code as string).maybeSingle());
  if (exists) throw new MonetizationError("promo_code_taken");
  const created = unwrap(await supabaseAdmin.from("promo_codes").insert(row).select("*").single()) as any;
  await audit({ actorType: "admin", actorId, action: "promo.created", entity: "promo_code", entityId: created.id, after: row });
  return created;
}

/** Edit a promo code. The code text can change only while nobody has used it. */
export async function updatePromoCode(id: string, body: any, actorId: string) {
  const before = unwrap(await supabaseAdmin.from("promo_codes").select("*").eq("id", id).maybeSingle()) as any;
  if (!before) throw new MonetizationError("not_found");
  const patch = await parsePromoBody(body, true);
  if (!Object.keys(patch).length) throw new MonetizationError("validation");
  if ("discount_value" in patch && !("discount_type" in patch)) throw new MonetizationError("validation", "discount_type");
  if (patch.code !== undefined && patch.code !== before.code) {
    const { count } = await supabaseAdmin.from("promo_redemptions").select("id", { count: "exact", head: true }).eq("promo_code_id", id);
    if ((count || 0) > 0) throw new MonetizationError("invalid_state", "used promo code cannot be renamed");
    const taken = unwrap(await supabaseAdmin.from("promo_codes").select("id").eq("code", patch.code as string).maybeSingle());
    if (taken) throw new MonetizationError("promo_code_taken");
  }
  checkPromoDates(patch, before);
  const updated = unwrap(await supabaseAdmin.from("promo_codes").update(patch).eq("id", id).select("*").single()) as any;
  await audit({ actorType: "admin", actorId, action: "promo.updated", entity: "promo_code", entityId: id, before, after: patch });
  return updated;
}

/** Promo codes are never deleted once used (history); unused ones may be removed. */
/** Call one of the delete functions of 20261207180000; before that migration they do not exist. */
async function deleteRpc(fn: string, args: Record<string, unknown>) {
  const { data, error } = await supabaseAdmin.rpc(fn, args);
  if (error) {
    if (isMissingSchemaError(error)) throw new MonetizationError("delete_unavailable");
    throw fromDbError(error);
  }
  return data;
}

/** Delete a sticker nobody ordered (the database refuses a used one: sticker_in_use). */
export async function deleteStickerType(code: string, actorId: string) {
  if (!/^[a-z0-9_]{2,32}$/.test(code)) throw new MonetizationError("not_found");
  return deleteRpc("mon_admin_delete_sticker", { p_code: code, p_actor_id: actorId });
}

/**
 * Delete an application that is not published and has no money trail; its unpaid open orders
 * and free-listing claim go with it, the deleted row is kept in the audit log.
 */
export async function deleteSubmission(id: string, reason: string, actorId: string) {
  if (!reason) throw new MonetizationError("reason_required");
  return deleteRpc("mon_admin_delete_submission", { p_submission_id: id, p_reason: reason.slice(0, 500), p_actor_id: actorId });
}

export async function deletePromoCode(id: string, actorId: string) {
  const { count } = await supabaseAdmin.from("promo_redemptions").select("id", { count: "exact", head: true }).eq("promo_code_id", id);
  if ((count || 0) > 0) throw new MonetizationError("invalid_state", "promo code was used; deactivate it instead");
  const { count: orders } = await supabaseAdmin.from("payment_orders").select("id", { count: "exact", head: true }).eq("promo_code_id", id);
  if ((orders || 0) > 0) throw new MonetizationError("invalid_state", "promo code was used; deactivate it instead");
  unwrap(await supabaseAdmin.from("promo_codes").delete().eq("id", id));
  await audit({ actorType: "admin", actorId, action: "promo.deleted", entity: "promo_code", entityId: id });
}

export async function listPromotions() {
  return unwrap(await supabaseAdmin.from("promotions").select("*").order("starts_at", { ascending: false }));
}

export async function createPromotion(body: any, actorId: string) {
  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (name.length < 1 || name.length > 120) throw new MonetizationError("validation", "name");
  const { type, value } = parseDiscount(body);
  const startsAt = parseDate(body?.starts_at, "starts_at");
  const endsAt = parseDate(body?.ends_at, "ends_at");
  if (!startsAt || !endsAt || Date.parse(endsAt) <= Date.parse(startsAt)) throw new MonetizationError("validation", "dates");
  const row = {
    name,
    discount_type: type,
    discount_value: value,
    services: parseServices(body?.services),
    starts_at: startsAt,
    ends_at: endsAt,
    is_active: body?.is_active !== false,
  };
  const created = unwrap(await supabaseAdmin.from("promotions").insert(row).select("*").single()) as any;
  await audit({ actorType: "admin", actorId, action: "promotion.created", entity: "promotion", entityId: created.id, after: row });
  return created;
}

export async function updatePromotion(id: string, body: any, actorId: string) {
  const patch: Record<string, unknown> = {};
  if (typeof body?.is_active === "boolean") patch.is_active = body.is_active;
  if ("ends_at" in (body || {})) patch.ends_at = parseDate(body.ends_at, "ends_at");
  if (!Object.keys(patch).length) throw new MonetizationError("validation");
  const updated = unwrap(await supabaseAdmin.from("promotions").update(patch).eq("id", id).select("*").single()) as any;
  await audit({ actorType: "admin", actorId, action: "promotion.updated", entity: "promotion", entityId: id, after: patch });
  return updated;
}

export async function deletePromotion(id: string, actorId: string) {
  const { count } = await supabaseAdmin.from("payment_orders").select("id", { count: "exact", head: true }).eq("promotion_id", id);
  if ((count || 0) > 0) throw new MonetizationError("invalid_state", "promotion was used; deactivate it instead");
  unwrap(await supabaseAdmin.from("promotions").delete().eq("id", id));
  await audit({ actorType: "admin", actorId, action: "promotion.deleted", entity: "promotion", entityId: id });
}

// ------------------------------------------------------------ accounts ---

export async function listAccounts() {
  const accounts = unwrap(
    await supabaseAdmin
      .from("customer_accounts")
      .select("*, customer_identities(provider, provider_subject, email, phone_e164, phone_verified, telegram_username, last_seen_at)")
      .order("created_at", { ascending: false })
      .limit(500)
  ) as any[];
  const subs = accounts.length
    ? (unwrap(await supabaseAdmin.from("listing_submissions").select("account_id, moderation_status, billing")) as any[])
    : [];
  return accounts.map((a) => {
    const mine = subs.filter((s) => s.account_id === a.id);
    return {
      ...a,
      submissions_total: mine.length,
      submissions_free: mine.filter((s) => s.billing === "free").length,
      submissions_approved: mine.filter((s) => s.moderation_status === "APPROVED").length,
    };
  });
}

export async function setAccountStatus(id: string, status: "active" | "blocked", reason: string | null, actorId: string, ipHash: string | null) {
  return monRpc("mon_set_customer_account_status", {
    p_account_id: id,
    p_status: status,
    p_reason: reason,
    p_actor_id: actorId,
    p_ip_hash: ipHash,
    p_request_id: null,
  });
}


export async function publicationDocument(sub: any) {
  const p = sub.payload;
  const title = TYPE_TITLES[p.property_type] || TYPE_TITLES.other;
  const price = Number(p.price) || 0;
  const description = (lang:"uz"|"ru") => {
    const text = composeDescription({
      deal_type:p.deal_type, property_type:p.property_type==="house"?"house_yard":p.property_type,
      address:p.location, rooms:p.rooms, floor:p.floor, total_floors:p.total_floors,
      area_sqm:p.property_type==="house"?undefined:p.area, area_sotikh:p.plot,
    }, [], lang);
    return [text,p.description].filter(Boolean).join("\n");
  };
  return {
    description_uz: description("uz"), description_ru: description("ru"),
    photos: await publishSubmissionPhotos(sub.photos, "prop-" + sub.id),
    title_uz: (title.uz + " — " + p.location).slice(0,150),
    title_ru: (title.ru + " — " + p.location).slice(0,150),
    uzs: p.currency === "UZS" ? price : Math.round(price * USD_RATE_FALLBACK),
    usd: p.currency === "USD" ? price : Math.round(price / USD_RATE_FALLBACK),
  };
}

export async function finishReview(sub: any, order: string | null, actor: string, note: string | null) {
  const bot = "checkout_snapshot" in sub && sub.channel==="telegram" && sub.payload.bot_checkout && sub.price_snapshot?.enabled;
  const checkout = !order && (bot || Number(sub.price_snapshot?.total_uzs)>0) && (await getMonetizationSettings()).enabled;
  const document = checkout ? null : await publicationDocument(sub);
  const result = await monRpc<Record<string,any>>("mon_finish_review", {
    p_id: sub.id, p_order: order, p_actor: actor, p_note: note,
    p_version: sub.updated_at, p_document: document,
  });
  await listingNotice(sub.id, result.choose_stickers ? "choose" : result.order_id ? "pay" : order ? "paid" : "publish", null, result);
  return result;
}
