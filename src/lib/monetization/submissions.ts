import { supabaseAdmin } from "@/lib/supabaseServer";
import { hasPhase2MonetizationSchema, isMissingSchemaError, monRpc, normalizeOrderCompat, ORDER_COLS_BASE, ORDER_COLS_PHASE2, unwrap } from "./db";
import { MonetizationError } from "./errors";
import { normalizeE164, type Customer } from "./customer";
import { isOwnPhotoPath, MAX_PHOTOS, signedPhotoUrls } from "./uploads";
import { processRefund } from "./orders";

export const DEAL_TYPES = ["sale", "rent"] as const;
export const PROPERTY_TYPES = ["apartment", "house", "commercial", "land", "other"] as const;

export interface ListingPayload {
  deal_type: (typeof DEAL_TYPES)[number];
  property_type: (typeof PROPERTY_TYPES)[number];
  location: string;
  description: string;
  floor?: number;
  total_floors?: number;
  plot?: number;
  latitude?: number;
  longitude?: number;
  rooms?: number;
  area?: number;
  price?: number;
  currency: "USD" | "UZS";
}

export interface SubmissionInput {
  payload: ListingPayload;
  contactName: string;
  contactPhone: string;
  preferredChannel: "phone" | "telegram";
  photos: string[];
  idempotencyKey: string | null;
}

function text(value: unknown, min: number, max: number, field: string): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (s.length < min || s.length > max) throw new MonetizationError("validation", field);
  return s;
}

function optionalNumber(value: unknown, min: number, max: number, field: string, integer = false): number | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) {
    throw new MonetizationError("validation", field);
  }
  return n;
}

/** The listing details (shared by the customer form and the admin editor). */
export function validateListingPayload(body: any): ListingPayload {
  if (!body || typeof body !== "object") throw new MonetizationError("validation");
  const deal = DEAL_TYPES.includes(body.deal_type) ? body.deal_type : null;
  const type = PROPERTY_TYPES.includes(body.property_type) ? body.property_type : null;
  if (!deal) throw new MonetizationError("validation", "deal_type");
  if (!type) throw new MonetizationError("validation", "property_type");
  return {
    deal_type: deal,
    property_type: type,
    location: text(body.location, 2, 200, "location"),
    description: text(body.description, 3, 2000, "description"),
    floor: optionalNumber(body.floor, 1, 200, "floor",true),
    total_floors: optionalNumber(body.total_floors, 1, 200, "total_floors",true),
    plot: optionalNumber(body.plot, 0.01, 100000, "plot"),
    latitude: optionalNumber(body.latitude, -90, 90, "latitude"),
    longitude: optionalNumber(body.longitude, -180, 180, "longitude"),
    rooms: type === "land" ? undefined : optionalNumber(body.rooms, 0, 50, "rooms", true),
    area: optionalNumber(body.area, 1, 1_000_000, "area"),
    price: optionalNumber(body.price, 1, 1e13, "price"),
    currency: body.currency === "UZS" ? "UZS" : "USD",
  };
}

/** Validate an application from the browser. Only known fields are kept; prices are never read from here. */
export function validateSubmissionInput(body: any, accountId: string): SubmissionInput {
  if (!body || typeof body !== "object") throw new MonetizationError("validation");
  const payload = validateListingPayload(body);

  const contactPhone = normalizeE164(body.contact_phone);
  if (!contactPhone) throw new MonetizationError("validation", "contact_phone");

  const photos: string[] = Array.isArray(body.photos) ? body.photos : [];
  if (photos.length > MAX_PHOTOS || !photos.every((p) => isOwnPhotoPath(accountId, p))) {
    throw new MonetizationError("validation", "photos");
  }

  const key = typeof body.idempotency_key === "string" ? body.idempotency_key : "";

  return {
    payload,
    contactName: text(body.contact_name, 2, 120, "contact_name"),
    contactPhone,
    preferredChannel: body.preferred_channel === "telegram" ? "telegram" : "phone",
    photos: Array.from(new Set(photos)),
    idempotencyKey: /^[A-Za-z0-9_-]{8,64}$/.test(key) ? key : null,
  };
}

export async function resubmitSubmission(customer: Customer, submissionId: string, input: SubmissionInput) {
  return monRpc<string>("mon_resubmit_submission", {
    p_submission_id: submissionId,
    p_account_id: customer.accountId,
    p_payload: input.payload,
    p_photos: input.photos,
    p_contact_name: input.contactName,
    p_preferred_channel: input.preferredChannel,
  });
}

export async function cancelSubmission(customer: Customer, submissionId: string) {
  const result = await monRpc<{ status: string; refund_id: string | null }>("mon_cancel_submission", {
    p_submission_id: submissionId,
    p_account_id: customer.accountId,
  });
  if (result.refund_id) await processRefund(result.refund_id, { type: "system", id: null });
  return result;
}

/** Everything the "My listings" page shows: applications, orders, stickers, refunds. */
export async function getCustomerDashboard(customer: Customer) {
  const submissions = unwrap(
    await supabaseAdmin
      .from("listing_submissions")
      .select(
        "id, payload, photos, billing, free_reason, moderation_status, revision_count, admin_note, flags, property_id, contact_name, contact_phone, preferred_channel, sticker_codes, price_snapshot, created_at, submitted_at, reviewed_at"
      )
      .eq("account_id", customer.accountId)
      .order("created_at", { ascending: false })
      .limit(100)
  ) as any[];

  const boosts = unwrap(
    await supabaseAdmin
      .from("property_boosts")
      .select("id, property_id, property_title, sticker_type, duration_days, billing, status, starts_at, ends_at, admin_note, created_at")
      .eq("account_id", customer.accountId)
      .order("created_at", { ascending: false })
      .limit(100)
  ) as any[];

  const phase2Ready = await hasPhase2MonetizationSchema();
  let ordersRes = await supabaseAdmin
    .from("payment_orders")
    .select(phase2Ready ? ORDER_COLS_PHASE2 : ORDER_COLS_BASE)
    .eq("account_id", customer.accountId)
    .order("created_at", { ascending: false })
    .limit(200);
  if (ordersRes.error && phase2Ready && isMissingSchemaError(ordersRes.error)) {
    ordersRes = await supabaseAdmin
      .from("payment_orders")
      .select(ORDER_COLS_BASE)
      .eq("account_id", customer.accountId)
      .order("created_at", { ascending: false })
      .limit(200);
  }
  const orders = (unwrap(ordersRes) as any[]).map(normalizeOrderCompat);

  const orderIds = orders.map((o) => o.id);
  const refunds = orderIds.length
    ? (unwrap(
        await supabaseAdmin.from("refunds").select("id, order_id, status, amount_uzs, created_at, completed_at").in("order_id", orderIds)
      ) as any[])
    : [];

  const propertyIds = submissions.map((s) => s.property_id).filter(Boolean);
  const [byIdRes, byOwnerRes] = await Promise.all([
    propertyIds.length
      ? supabaseAdmin
          .from("properties")
          .select("id, slug, status, title_uz, title_ru, price, price_uzs, price_usd, currency, deal_type, property_type, area, area_sqm, rooms, address_uz, address_ru, description_uz, description_ru, contact_phone, amenities")
          .in("id", propertyIds)
      : Promise.resolve({ data: [], error: null }),
    phase2Ready
      ? supabaseAdmin
          .from("properties")
          .select("id, slug, status, title_uz, title_ru, price, price_uzs, price_usd, currency, deal_type, property_type, area, area_sqm, rooms, address_uz, address_ru, description_uz, description_ru, contact_phone, amenities, tariff_tier, published_until, top_until, fast_sale_until, good_deal_until, price_drop_until")
          .eq("owner_account_id", customer.accountId)
          .order("created_at", { ascending: false })
          .limit(100)
      : Promise.resolve({ data: [], error: null }),
  ]);
  const propMap = new Map<string, any>();
  for (const p of [...(byIdRes.data || []), ...(byOwnerRes.data || [])]) {
    if (p?.id) {
      propMap.set(p.id, {
        ...propMap.get(p.id),
        ...p,
        owner_phone_visible: Boolean((p as any).amenities?.owner_phone_visible),
      });
    }
  }
  const properties = Array.from(propMap.values());

  const photoUrls = await signedPhotoUrls(submissions.flatMap((s) => (Array.isArray(s.photos) ? s.photos.slice(0, 1) : [])));

  const now = Date.now();
  return {
    account: {
      id: customer.accountId,
      status: customer.status,
      provider: customer.provider,
      telegram_verified: customer.telegramVerified,
      verified_phone: customer.verifiedPhone,
    },
    submissions: submissions.map((s) => ({
      ...s,
      cover_url: s.photos?.[0] ? photoUrls[s.photos[0]] || null : null,
      orders: orders.filter((o) => o.submission_id === s.id),
      property: properties.find((p) => p.id === s.property_id) || null,
    })),
    properties,
    orders,
    boosts: boosts.map((b) => ({
      ...b,
      is_running: b.status === "ACTIVE" && Date.parse(b.starts_at) <= now && Date.parse(b.ends_at) > now,
      is_expired: b.status === "ACTIVE" && Date.parse(b.ends_at) <= now,
      orders: orders.filter((o) => o.boost_id === b.id),
    })),
    refunds,
  };
}
