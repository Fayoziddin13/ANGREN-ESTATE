import { supabaseAdmin } from "@/lib/supabaseServer";
import { hasPromoReferralSchema, hasSimplePricingSchema, monRpc, unwrap } from "./db";
import { MonetizationError } from "./errors";
import type { Customer } from "./customer";
import type { SubmissionInput } from "./submissions";

/**
 * Simple listing pricing (migration 20261205120000).
 *
 *   first listing of an account (once per lifetime) -> tariff "first_listing" (0 UZS)
 *   every next listing                              -> tariff "next_listing" (20 000 UZS)
 *   each selected sticker                           -> its own one-off price (5 000 UZS)
 *
 * Prices, stickers and payment details are admin data in the database. The browser
 * only sends sticker CODES; every amount is computed by the SQL function
 * mon_price_listing, the single pricing engine used by all platforms (web, mobile,
 * Telegram Mini App; the Telegram bot opens the Mini App form).
 */

export const STICKER_CODE_RE = /^[a-z][a-z0-9_]{1,31}$/;
export const MAX_STICKERS_PER_LISTING = 20;

export interface StickerType {
  code: string;
  label_uz: string;
  label_ru: string;
  description_uz: string | null;
  description_ru: string | null;
  price_uzs: number;
  is_active: boolean;
  sort_order: number;
}

export interface ListingTariff {
  code: string;
  label_uz: string;
  label_ru: string;
  price_uzs: number;
  is_active: boolean;
  sort_order: number;
}

export interface ListingPrice {
  enabled: boolean;
  ok?: boolean;
  free_first?: boolean;
  free_reason?: string | null;
  phone_conflict?: boolean;
  base_code?: string;
  base_label_uz?: string | null;
  base_label_ru?: string | null;
  base_uzs?: number;
  stickers?: Array<{ code: string; label_uz: string; label_ru: string; price_uzs: number }>;
  stickers_total_uzs?: number;
  /** Base + stickers before a promo code (equals total_uzs without a code). */
  subtotal_uzs?: number;
  discount_uzs?: number;
  promo?: { id: string; code: string; discount_type: string; discount_value: number; discount_uzs: number } | null;
  promo_code?: string | null;
  /** Why the typed promo code does not apply (invalid, expired, not_started, min_order, limit_reached, already_used, not_applicable). */
  promo_error?: string | null;
  total_uzs?: number;
}

export const PROMO_CODE_RE = /^[A-Z0-9_-]{3,32}$/;

/** A promo code typed by the customer: upper-case, trimmed; null when empty. */
export function normalizePromoCode(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== "string") throw new MonetizationError("validation", "promo_code");
  const code = value.trim().toUpperCase();
  if (!code) return null;
  if (!PROMO_CODE_RE.test(code)) throw new MonetizationError("promo_invalid");
  return code;
}

/**
 * Sticker codes from the browser: a list of known-looking codes, no duplicates.
 * Whether each code exists and is active (and its price) is decided by the database.
 * Anything else the client sends (prices, totals, labels) is ignored.
 */
export function validateStickerCodes(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new MonetizationError("validation", "sticker_codes");
  if (value.length > MAX_STICKERS_PER_LISTING) throw new MonetizationError("validation", "sticker_codes");
  const codes: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string" || !STICKER_CODE_RE.test(raw)) throw new MonetizationError("invalid_sticker_type");
    if (codes.includes(raw)) throw new MonetizationError("duplicate_sticker");
    codes.push(raw);
  }
  return codes;
}

/** Display-only sum (the server recomputes it; never sent back as a price). */
export function previewTotal(basePrice: number, stickers: Array<{ code: string; price_uzs: number }>, selected: string[]): number {
  return selected.reduce((sum, code) => sum + (stickers.find((s) => s.code === code)?.price_uzs ?? 0), basePrice);
}

/** Active catalog for the listing form (every platform reads the same API). */
export async function getPublicCatalog() {
  const [tariffs, stickers] = await Promise.all([
    supabaseAdmin.from("listing_tariffs").select("code, label_uz, label_ru, price_uzs, is_active, sort_order").order("sort_order"),
    supabaseAdmin
      .from("sticker_types")
      .select("code, label_uz, label_ru, description_uz, description_ru, price_uzs, sort_order")
      .eq("is_active", true)
      .order("sort_order")
      .order("code"),
  ]);
  const t = unwrap(tariffs) as ListingTariff[];
  const first = t.find((x) => x.code === "first_listing");
  const next = t.find((x) => x.code === "next_listing");
  return {
    first_listing: first ? { price_uzs: Number(first.price_uzs), active: first.is_active, label_uz: first.label_uz, label_ru: first.label_ru } : null,
    next_listing: next ? { price_uzs: Number(next.price_uzs), active: next.is_active, label_uz: next.label_uz, label_ru: next.label_ru } : null,
    stickers: (unwrap(stickers) as StickerType[]).map((s) => ({ ...s, price_uzs: Number(s.price_uzs) })),
  };
}

/** Server-side price for this customer (no lock: preview only), with the promo code if one was typed. */
export async function quoteListing(
  customer: Customer,
  contactPhone: string | null,
  stickerCodes: string[],
  promoCode: string | null = null
): Promise<ListingPrice> {
  const args = {
    p_account_id: customer.accountId,
    p_contact_phone: contactPhone ?? customer.verifiedPhone,
    p_sticker_codes: stickerCodes,
    p_lock: false,
  };
  if (await hasPromoReferralSchema()) {
    return monRpc<ListingPrice>("mon_price_listing_v2", { ...args, p_promo_code: promoCode });
  }
  // Before migration 20261207120000 there are no promo codes on simple pricing.
  const price = await monRpc<ListingPrice>("mon_price_listing", args);
  return promoCode ? { ...price, promo_code: promoCode, promo_error: "invalid" } : price;
}

/** Create the application; the database prices it again under a lock and opens the order if needed. */
export async function submitListingSimple(
  customer: Customer,
  input: SubmissionInput,
  stickerCodes: string[],
  channel: "web" | "telegram",
  ipHash: string | null,
  promoCode: string | null = null
) {
  const phoneVerified = Boolean(customer.verifiedPhone && customer.verifiedPhone === input.contactPhone);
  type Result = {
    submission_id: string;
    billing: "free" | "paid";
    free_reason: string | null;
    moderation_status: string;
    total_uzs: number;
    discount_uzs?: number;
    order_id: string | null;
    price: ListingPrice;
    idempotent: boolean;
  };
  if (await hasPromoReferralSchema()) {
    // The database prices the application again under an account lock and the promo row
    // lock, reserves the promo use and opens the order (only codes are read from the browser).
    return monRpc<Result>("mon_submit_listing_v2", {
      p_account_id: customer.accountId,
      p_identity_id: customer.identityId,
      p_channel: channel,
      p_contact_name: input.contactName,
      p_contact_phone: input.contactPhone,
      p_phone_verified: phoneVerified,
      p_preferred_channel: input.preferredChannel,
      p_payload: input.payload,
      p_photos: input.photos,
      p_sticker_codes: stickerCodes,
      p_promo_code: promoCode,
      p_idempotency_key: input.idempotencyKey,
      p_ip_hash: ipHash,
    });
  }
  if (promoCode) throw new MonetizationError("promo_invalid");
  return monRpc<Result>("mon_submit_listing_simple", {
    p_account_id: customer.accountId,
    p_identity_id: customer.identityId,
    p_channel: channel,
    p_contact_name: input.contactName,
    p_contact_phone: input.contactPhone,
    p_phone_verified: phoneVerified,
    p_preferred_channel: input.preferredChannel,
    p_payload: input.payload,
    p_photos: input.photos,
    p_sticker_codes: stickerCodes,
    p_idempotency_key: input.idempotencyKey,
    p_ip_hash: ipHash,
  });
}

// ------------------------------------------------------------------ admin

function text(value: unknown, max: number, field: string, required = true): string | null {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s) {
    if (required) throw new MonetizationError("validation", field);
    return null;
  }
  if (s.length > max) throw new MonetizationError("validation", field);
  return s;
}

function price(value: unknown): number {
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 100_000_000) throw new MonetizationError("validation", "price_uzs");
  return n;
}

export async function listStickerTypes() {
  return unwrap(await supabaseAdmin.from("sticker_types").select("*").order("sort_order").order("code")) as StickerType[];
}

export async function listListingTariffs() {
  return unwrap(await supabaseAdmin.from("listing_tariffs").select("*").order("sort_order")) as ListingTariff[];
}

/** Create or update a sticker type. The code is the permanent key; stickers are deactivated, never deleted. */
export async function saveStickerType(body: any, actorId: string) {
  const code = typeof body?.code === "string" ? body.code.trim().toLowerCase() : "";
  if (!STICKER_CODE_RE.test(code)) throw new MonetizationError("validation", "code");
  const sort = body?.sort_order === undefined ? 0 : Number(body.sort_order);
  if (!Number.isInteger(sort) || Math.abs(sort) > 100000) throw new MonetizationError("validation", "sort_order");
  return monRpc<StickerType>("mon_admin_save_sticker_type", {
    p_code: code,
    p_label_uz: text(body?.label_uz, 60, "label_uz"),
    p_label_ru: text(body?.label_ru, 60, "label_ru"),
    p_description_uz: text(body?.description_uz, 300, "description_uz", false),
    p_description_ru: text(body?.description_ru, 300, "description_ru", false),
    p_price_uzs: price(body?.price_uzs),
    p_is_active: body?.is_active === undefined ? true : Boolean(body.is_active),
    p_sort_order: sort,
    p_actor_id: actorId,
  });
}

/** Change a listing tariff (first / next listing price, on/off). */
export async function saveListingTariff(body: any, actorId: string) {
  const code = typeof body?.code === "string" ? body.code.trim().toLowerCase() : "";
  if (!STICKER_CODE_RE.test(code)) throw new MonetizationError("validation", "code");
  const sort = body?.sort_order === undefined ? 0 : Number(body.sort_order);
  if (!Number.isInteger(sort) || Math.abs(sort) > 100000) throw new MonetizationError("validation", "sort_order");
  return monRpc<ListingTariff>("mon_admin_save_listing_tariff", {
    p_code: code,
    p_label_uz: text(body?.label_uz, 80, "label_uz"),
    p_label_ru: text(body?.label_ru, 80, "label_ru"),
    p_price_uzs: price(body?.price_uzs),
    p_is_active: body?.is_active === undefined ? true : Boolean(body.is_active),
    p_sort_order: sort,
    p_actor_id: actorId,
  });
}

/** Admin switches one sticker of a published listing on or off. */
export async function setPropertySticker(body: any, actorId: string) {
  const propertyId = typeof body?.property_id === "string" && /^[A-Za-z0-9_-]{1,100}$/.test(body.property_id) ? body.property_id : null;
  const code = typeof body?.code === "string" && STICKER_CODE_RE.test(body.code) ? body.code : null;
  if (!propertyId || !code) throw new MonetizationError("validation");
  return monRpc("mon_admin_set_property_sticker", {
    p_property_id: propertyId,
    p_code: code,
    p_active: Boolean(body?.active),
    p_actor_id: actorId,
  });
}

/**
 * Active stickers of listings, with the admin-defined labels (for the public badges).
 * Returns an empty map when the table does not exist yet (older schema).
 */
export async function getActiveListingStickers(propertyIds: string[]) {
  const map = new Map<string, Array<{ code: string; label_uz: string; label_ru: string }>>();
  if (!propertyIds.length) return map;
  // Before migration 20261205120000 the tables do not exist: no queries at all (cached probe).
  if (!(await hasSimplePricingSchema())) return map;
  const [rows, catalog] = await Promise.all([
    supabaseAdmin.from("listing_stickers").select("property_id, sticker_code, label_uz, label_ru").eq("status", "active").in("property_id", propertyIds),
    supabaseAdmin.from("sticker_types").select("code, label_uz, label_ru, sort_order"),
  ]);
  if (rows.error || !Array.isArray(rows.data)) return map;
  const types = new Map<string, { label_uz: string; label_ru: string; sort_order: number }>();
  for (const t of (catalog.data || []) as any[]) types.set(t.code, t);
  for (const r of rows.data as any[]) {
    if (!r.property_id) continue;
    // Current catalog label (the admin may rename a sticker); the stored label is the fallback.
    const t = types.get(r.sticker_code);
    const list = map.get(r.property_id) || [];
    if (!list.some((x) => x.code === r.sticker_code)) {
      list.push({ code: r.sticker_code, label_uz: t?.label_uz || r.label_uz, label_ru: t?.label_ru || r.label_ru });
    }
    map.set(r.property_id, list);
  }
  for (const list of Array.from(map.values())) {
    list.sort((a, b) => (types.get(a.code)?.sort_order ?? 0) - (types.get(b.code)?.sort_order ?? 0));
  }
  return map;
}
