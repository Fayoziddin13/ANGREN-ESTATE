import { isSupabaseConfigured, supabaseAdmin } from "@/lib/supabaseServer";
import { fromDbError } from "./errors";

const MISSING_SCHEMA_CODES = new Set(["42703", "42P01", "42883", "PGRST202", "PGRST204", "PGRST205"]);
const PHASE2_CACHE_TTL_MS = 30_000;
let phase2Cache: { ready: boolean; checkedAt: number } | null = null;

/** Detect Postgres / PostgREST errors caused by un-applied Phase 2 columns, tables, or RPCs. */
export function isMissingSchemaError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = String(error.code || "");
  const msg = String(error.message || "");
  return (
    MISSING_SCHEMA_CODES.has(code) ||
    /does not exist|schema cache|could not find the (table|function|column)/i.test(msg)
  );
}

/** Reset cached schema probe (for tests). */
export function resetPhase2SchemaCache(): void {
  phase2Cache = null;
}

/**
 * Probe whether Phase 2 monetization columns (20261129121000) exist in the active DB.
 * Uses a short TTL so live schema migrations take effect without redeploying.
 */
export async function hasPhase2MonetizationSchema(): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  const now = Date.now();
  if (phase2Cache && now - phase2Cache.checkedAt < PHASE2_CACHE_TTL_MS) {
    return phase2Cache.ready;
  }
  try {
    const [ordersProbe, propsProbe] = await Promise.all([
      supabaseAdmin.from("payment_orders").select("order_kind, parent_property_id").limit(0),
      supabaseAdmin.from("properties").select("owner_account_id, tariff_tier").limit(0),
    ]);
    const ready = !ordersProbe.error && !propsProbe.error;
    phase2Cache = { ready, checkedAt: now };
    return ready;
  } catch {
    phase2Cache = { ready: false, checkedAt: now };
    return false;
  }
}

let linkingCache: { ready: boolean; checkedAt: number } | null = null;

/** Reset cached account-linking probe (for tests). */
export function resetIdentityLinkingCache(): void {
  linkingCache = null;
}

/**
 * Probe whether Telegram <-> Google account linking is deployed (migration
 * 20261129120000: `customer_auth_challenges` + `mon_link_customer_identity`, created
 * together in one transaction). On the Phase 1 schema linking cannot work, so
 * callers must not offer it (a link attempt would fail inside the bot).
 * Only a definite "missing table" answer counts as not ready; other errors are not cached.
 */
export async function hasIdentityLinkingSchema(): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  const now = Date.now();
  if (linkingCache && now - linkingCache.checkedAt < PHASE2_CACHE_TTL_MS) {
    return linkingCache.ready;
  }
  try {
    const { error } = await supabaseAdmin.from("customer_auth_challenges").select("id").limit(0);
    if (error && !isMissingSchemaError(error)) return false;
    const ready = !error;
    linkingCache = { ready, checkedAt: now };
    return ready;
  } catch {
    return false;
  }
}

let simplePricingCache: { ready: boolean; checkedAt: number } | null = null;

/** Reset cached simple-pricing probe (for tests). */
export function resetSimplePricingCache(): void {
  simplePricingCache = null;
}

/**
 * Probe whether the simple listing pricing is deployed (migration 20261205120000:
 * sticker_types + listing_tariffs + mon_price_listing, created together). Until then
 * the site keeps the previous (Phase 1 / Phase 2) pricing. Only a definite "missing
 * table" answer counts as not ready; other errors are not cached.
 */
export async function hasSimplePricingSchema(): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  const now = Date.now();
  if (simplePricingCache && now - simplePricingCache.checkedAt < PHASE2_CACHE_TTL_MS) {
    return simplePricingCache.ready;
  }
  try {
    const { error } = await supabaseAdmin.from("listing_tariffs").select("code").limit(0);
    if (error && !isMissingSchemaError(error)) return false;
    const ready = !error;
    simplePricingCache = { ready, checkedAt: now };
    return ready;
  } catch {
    return false;
  }
}

let promoReferralCache: { ready: boolean; checkedAt: number } | null = null;

/** Reset cached promo/referral probe (for tests). */
export function resetPromoReferralCache(): void {
  promoReferralCache = null;
}

/**
 * Probe whether promo codes on simple pricing and the referral programme are deployed
 * (migration 20261207120000: referral tables + mon_price_listing_v2 / mon_submit_listing_v2,
 * created together). Until then promo codes are not offered in the listing form and the
 * referral section reports "not deployed"; the rest of the site works as before.
 */
export async function hasPromoReferralSchema(): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  const now = Date.now();
  if (promoReferralCache && now - promoReferralCache.checkedAt < PHASE2_CACHE_TTL_MS) {
    return promoReferralCache.ready;
  }
  try {
    const { error } = await supabaseAdmin.from("referral_codes").select("code").limit(0);
    if (error && !isMissingSchemaError(error)) return false;
    const ready = !error;
    promoReferralCache = { ready, checkedAt: now };
    return ready;
  } catch {
    return false;
  }
}

let referralLinksCache: { ready: boolean; checkedAt: number } | null = null;

/** Reset cached referral-links probe (for tests). */
export function resetReferralLinksCache(): void {
  referralLinksCache = null;
}

/**
 * Probe whether referral links issued by the admin and paid per registration are deployed
 * (migration 20261207150000: referral_codes.is_active + mon_referral_issue_code /
 * mon_referral_pay_account, created together). Until then the referral programme is shown
 * as "migration not applied" and no link is created.
 */
export async function hasReferralLinksSchema(): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  const now = Date.now();
  if (referralLinksCache && now - referralLinksCache.checkedAt < PHASE2_CACHE_TTL_MS) {
    return referralLinksCache.ready;
  }
  try {
    const { error } = await supabaseAdmin.from("referral_codes").select("is_active").limit(0);
    if (error && !isMissingSchemaError(error)) return false;
    const ready = !error;
    referralLinksCache = { ready, checkedAt: now };
    return ready;
  } catch {
    return false;
  }
}

export const ORDER_COLS_BASE: string =
  "id, account_id, service, submission_id, boost_id, plan_snapshot, base_amount_uzs, discount_uzs, final_amount_uzs, discount_source, status, status_reason, provider, expires_at, paid_at, reviewed_at, reviewed_by, created_at, updated_at";
export const ORDER_COLS_PHASE2: string = `${ORDER_COLS_BASE}, order_kind, parent_property_id`;

export function normalizeOrderCompat<T extends Record<string, any>>(row: T): T & { order_kind: string | null; parent_property_id: string | null } {
  return {
    ...row,
    order_kind: (row as any).order_kind ?? null,
    parent_property_id: (row as any).parent_property_id ?? null,
  };
}

/** Call a monetization SQL function with the service role; MON:* errors become MonetizationError. */
export async function monRpc<T>(fn: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabaseAdmin.rpc(fn, args);
  if (error) throw fromDbError(error);
  return data as T;
}

/** Write one audit entry for actions done outside the SQL functions (settings, promo codes...). */
export async function audit(entry: {
  actorType: "customer" | "admin" | "system" | "provider";
  actorId?: string | null;
  action: string;
  entity: string;
  entityId?: string | null;
  before?: unknown;
  after?: unknown;
  reason?: string | null;
  ipHash?: string | null;
}): Promise<void> {
  await monRpc("mon_audit", {
    p_actor_type: entry.actorType,
    p_actor_id: entry.actorId ?? null,
    p_action: entry.action,
    p_entity: entry.entity,
    p_entity_id: entry.entityId ?? null,
    p_before: entry.before ?? null,
    p_after: entry.after ?? null,
    p_reason: entry.reason ?? null,
    p_ip_hash: entry.ipHash ?? null,
  });
}

/** Throw on a Supabase query error, otherwise return the data. */
export function unwrap<T>(result: { data: T | null; error: { message?: string; code?: string } | null }): T {
  if (result.error) throw fromDbError(result.error);
  return result.data as T;
}
