import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { resolveCustomer } from "@/lib/monetization/customer";
import { errorResponse, MonetizationError } from "@/lib/monetization/errors";
import { validatePriceDrop } from "@/lib/monetization/priceDropHelper";
import { audit, hasPhase2MonetizationSchema } from "@/lib/monetization/db";

export const dynamic = "force-dynamic";

const USD_RATE = 12850;
const EDITABLE_STATUSES = new Set(["published", "draft"]);

function cleanText(val: unknown, maxLen: number): string | undefined {
  if (typeof val !== "string") return undefined;
  const s = val.trim();
  return s ? s.slice(0, maxLen) : undefined;
}

/**
 * Owner-only update endpoint for approved/published customer properties.
 * Verifies ownership strictly via customer.accountId (IDOR protected -> 403 not_owner).
 * Privileged monetization fields (tariff_tier, status, owner_account_id, *_until) can NEVER be modified here.
 */
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const customer = await resolveCustomer(req, { requireActive: true, requireTelegramVerified: true });
    if (!(await hasPhase2MonetizationSchema())) {
      throw new MonetizationError("phase2_required");
    }
    const propertyId = String(params?.id || "").trim();
    if (!propertyId || propertyId.length > 100) throw new MonetizationError("not_found");

    const { data: prop, error: fetchErr } = await supabaseAdmin
      .from("properties")
      .select("id, owner_account_id, status, price, price_uzs, price_usd, currency, amenities")
      .eq("id", propertyId)
      .maybeSingle();

    if (fetchErr || !prop) throw new MonetizationError("not_found");
    if (!prop.owner_account_id || prop.owner_account_id !== customer.accountId) {
      throw new MonetizationError("not_owner");
    }
    if (!EDITABLE_STATUSES.has(String(prop.status))) {
      throw new MonetizationError("invalid_state");
    }

    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object") throw new MonetizationError("validation");

    const patch: Record<string, any> = { updated_at: new Date().toISOString() };
    const titleUz = cleanText((body as any).title_uz, 160);
    const titleRu = cleanText((body as any).title_ru, 160);
    const descUz = cleanText((body as any).description_uz, 3000);
    const descRu = cleanText((body as any).description_ru, 3000);

    if (titleUz !== undefined) patch.title_uz = titleUz;
    if (titleRu !== undefined) patch.title_ru = titleRu;
    if (descUz !== undefined) patch.description_uz = descUz;
    if (descRu !== undefined) patch.description_ru = descRu;
    if (typeof (body as any).owner_phone_visible === "boolean") {
      const existingAmenities =
        prop.amenities && typeof prop.amenities === "object" && !Array.isArray(prop.amenities)
          ? (prop.amenities as Record<string, unknown>)
          : {};
      patch.amenities = {
        ...existingAmenities,
        owner_phone_visible: Boolean((body as any).owner_phone_visible),
      };
    }

    if ((body as any).price !== undefined) {
      const nextPrice = Number((body as any).price);
      if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
        throw new MonetizationError("validation", "price");
      }
      const nextCur =
        (body as any).currency === "USD" || (body as any).currency === "UZS"
          ? (body as any).currency
          : prop.currency || "UZS";

      if ((body as any).validate_price_drop) {
        await validatePriceDrop(propertyId, nextPrice, nextCur);
      }

      const priceUzs = nextCur === "UZS" ? Math.round(nextPrice) : Math.round(nextPrice * USD_RATE);
      const priceUsd = nextCur === "USD" ? Math.round(nextPrice) : Math.round(nextPrice / USD_RATE);
      patch.currency = nextCur;
      patch.price = priceUzs;
      patch.price_uzs = priceUzs;
      patch.price_usd = priceUsd;
    }

    const { data: updated, error: upErr } = await supabaseAdmin
      .from("properties")
      .update(patch)
      .eq("id", propertyId)
      .eq("owner_account_id", customer.accountId)
      .select("id, title_uz, title_ru, description_uz, description_ru, price, price_uzs, price_usd, currency, amenities, updated_at")
      .single();

    if (upErr || !updated) throw new MonetizationError("internal", upErr?.message);

    return NextResponse.json({
      success: true,
      property: {
        ...updated,
        owner_phone_visible: Boolean((updated as any).amenities?.owner_phone_visible),
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

/**
 * Owner-only delete/archive endpoint for approved/published customer properties.
 * Verifies ownership strictly via customer.accountId (IDOR protected -> 403 not_owner)
 * and transitions the property out of public visibility to `archived`.
 */
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const customer = await resolveCustomer(req, { requireActive: true, requireTelegramVerified: true });
    if (!(await hasPhase2MonetizationSchema())) {
      throw new MonetizationError("phase2_required");
    }
    const propertyId = String(params?.id || "").trim();
    if (!propertyId || propertyId.length > 100) throw new MonetizationError("not_found");

    const { data: prop, error: fetchErr } = await supabaseAdmin
      .from("properties")
      .select("id, owner_account_id, status")
      .eq("id", propertyId)
      .maybeSingle();

    if (fetchErr || !prop) throw new MonetizationError("not_found");
    if (!prop.owner_account_id || prop.owner_account_id !== customer.accountId) {
      throw new MonetizationError("not_owner");
    }
    if (!EDITABLE_STATUSES.has(String(prop.status))) {
      throw new MonetizationError("invalid_state");
    }

    const { data: archived, error: archErr } = await supabaseAdmin
      .from("properties")
      .update({
        status: "archived",
        updated_at: new Date().toISOString(),
      })
      .eq("id", propertyId)
      .eq("owner_account_id", customer.accountId)
      .select("id, status")
      .single();

    if (archErr || !archived) throw new MonetizationError("internal", archErr?.message);

    await audit({
      actorType: "customer",
      actorId: customer.accountId,
      action: "property_archived",
      entity: "property",
      entityId: propertyId,
      before: { status: prop.status },
      after: { status: "archived" },
    }).catch(() => {});

    return NextResponse.json({ success: true, property: archived });
  } catch (err) {
    return errorResponse(err);
  }
}
