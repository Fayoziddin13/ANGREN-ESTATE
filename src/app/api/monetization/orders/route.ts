import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { resolveVerifiedCustomerContext } from "@/lib/customerAuth";
import { hasPhase2MonetizationSchema, hasSimplePricingSchema, isMissingSchemaError, normalizeOrderCompat, ORDER_COLS_BASE } from "@/lib/monetization/db";

export const dynamic = "force-dynamic";

function mapMonetizationRpcError(message: string): { status: number; code: string; message: string } {
  const match = message.match(/MON:([A-Za-z0-9_]+)/);
  const code = match?.[1] || "MONETIZATION_ERROR";
  switch (code) {
    case "account_blocked":
      return { status: 403, code, message: "Hisobingiz bloklangan." };
    case "telegram_registration_required":
      return { status: 403, code, message: "Avval Telegram botda telefon raqamingizni tasdiqlang." };
    case "forbidden_submission":
    case "forbidden_property":
      return { status: 403, code, message: "Bu obyekt yoki ariza sizga tegishli emas." };
    case "free_listing_already_used":
    case "free_claim_conflict":
      return { status: 409, code, message: "Umrbod 1 martalik bepul Standard e’lon huquqi allaqachon ishlatilgan." };
    case "promo_invalid":
    case "promo_expired":
    case "promo_min_order":
    case "promo_limit_reached":
    case "promo_already_used":
    case "promo_not_applicable":
      return { status: 400, code, message: `Promokod qo‘llanmadi: ${code}` };
    case "already_pending":
      return { status: 409, code, message: "Bu obyekt yoki ariza bo‘yicha faol kutilayotgan buyurtma mavjud." };
    case "not_published":
      return { status: 409, code, message: "Stiker faqat chop etilgan e’lon uchun sotib olinadi." };
    case "price_drop_requires_existing_property":
      return { status: 400, code, message: "«Narxi tushirildi» faqat chop etilgan e’londa ishlaydi." };
    case "CURRENCY_MISMATCH":
    case "CURRENCY_MATCH_ERR":
    case "PRICE_NOT_LOWER":
    case "SUSPICIOUS_FAKE_PRICE_DROP":
    case "invalid_sticker_type":
    case "duplicate_sticker":
    case "submission_required":
    case "property_required":
    case "invalid_duration_days":
    case "invalid_order_kind":
    case "invalid_tier":
    case "addons_required":
      return { status: 400, code, message: `Noto‘g‘ri buyurtma parametri: ${code}` };
    default:
      return { status: 400, code, message };
  }
}

export async function GET(req: NextRequest) {
  try {
    const ctx = await resolveVerifiedCustomerContext(req);
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (ctx.isBlocked) return NextResponse.json({ error: "Account is disabled" }, { status: 403 });
    if (!ctx.accountId) {
      return NextResponse.json({ success: true, orders: [] });
    }

    const phase2Ready = await hasPhase2MonetizationSchema();
    if (!phase2Ready) {
      const { data: baseOrders, error: baseErr } = await supabaseAdmin
        .from("payment_orders")
        .select(ORDER_COLS_BASE)
        .eq("account_id", ctx.accountId)
        .order("created_at", { ascending: false })
        .limit(50);
      if (baseErr) {
        return NextResponse.json({ error: "Failed to fetch payment orders" }, { status: 500 });
      }
      return NextResponse.json({
        success: true,
        orders: (baseOrders || []).map((o: any) => ({ ...normalizeOrderCompat(o), items: [] })),
      });
    }

    const { data, error } = await supabaseAdmin
      .from("payment_orders")
      .select("*, items:payment_order_items(*)")
      .eq("account_id", ctx.accountId)
      .order("created_at", { ascending: false })
      .limit(50);

    if (error) {
      if (isMissingSchemaError(error)) {
        const { data: baseOrders } = await supabaseAdmin
          .from("payment_orders")
          .select(ORDER_COLS_BASE)
          .eq("account_id", ctx.accountId)
          .order("created_at", { ascending: false })
          .limit(50);
        return NextResponse.json({
          success: true,
          orders: (baseOrders || []).map((o: any) => ({ ...normalizeOrderCompat(o), items: [] })),
        });
      }
      return NextResponse.json({ error: "Failed to fetch payment orders" }, { status: 500 });
    }

    return NextResponse.json({ success: true, orders: data || [] });
  } catch (err: any) {
    console.error("[Monetization Orders GET] Exception:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveVerifiedCustomerContext(req);
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (ctx.isBlocked) return NextResponse.json({ error: "ACCOUNT_DISABLED" }, { status: 403 });
    if (!ctx.telegramVerified) {
      return NextResponse.json(
        {
          error: "TELEGRAM_REGISTRATION_REQUIRED",
          message: "Buyurtma yaratish uchun Telegram orqali telefon raqamingizni tasdiqlang.",
        },
        { status: 403 }
      );
    }
    if (await hasSimplePricingSchema()) {
      // Daily-sticker bundles are retired: stickers are chosen in the listing form.
      return NextResponse.json(
        { error: "pricing_model_changed", message: "Stikerlar endi e’lon berish formasida tanlanadi." },
        { status: 410 }
      );
    }
    if (!ctx.accountId || !(await hasPhase2MonetizationSchema())) {
      return NextResponse.json(
        {
          error: "MONETIZATION_MIGRATION_REQUIRED",
          message: "Yangi paket to‘lovi uchun bazaning 2-bosqich migratsiyasi talab qilinadi.",
        },
        { status: 503 }
      );
    }

    const body = await req.json().catch(() => ({}));

    const addons = Array.isArray(body?.addons)
      ? body.addons
          .filter((a: any) => a && typeof a.sticker_type === "string" && Number.isFinite(Number(a.duration_days)))
          .map((a: any) => ({
            sticker_type: String(a.sticker_type).trim(),
            duration_days: Number(a.duration_days),
          }))
      : [];

    const { data, error } = await supabaseAdmin.rpc("mon_create_bundle_order", {
      p_account_id: ctx.accountId,
      p_submission_id: typeof body?.submission_id === "string" ? body.submission_id : null,
      p_parent_property_id: typeof body?.parent_property_id === "string" ? body.parent_property_id : null,
      p_order_kind: typeof body?.order_kind === "string" ? body.order_kind : "initial",
      p_listing_tier: body?.listing_tier === "premium" ? "premium" : "standard",
      p_use_free_standard: Boolean(body?.use_free_standard),
      p_addons: addons,
      p_promo_code: typeof body?.promo_code === "string" ? body.promo_code.trim() : null,
      p_new_price_drop:
        body?.new_price_drop !== undefined && body?.new_price_drop !== null && Number.isFinite(Number(body.new_price_drop))
          ? Number(body.new_price_drop)
          : null,
    });

    if (error) {
      if (isMissingSchemaError(error)) {
        return NextResponse.json(
          {
            error: "MONETIZATION_MIGRATION_REQUIRED",
            message: "Yangi paket to‘lovi uchun bazaning 2-bosqich migratsiyasi talab qilinadi.",
          },
          { status: 503 }
        );
      }
      const mapped = mapMonetizationRpcError(String(error.message || ""));
      return NextResponse.json({ error: mapped.code, message: mapped.message }, { status: mapped.status });
    }

    return NextResponse.json({
      success: true,
      order: data,
      checkout_url: data?.order_id && data?.status !== "PAID" ? `/kabinet/tolov/${data.order_id}` : null,
    });
  } catch (err: any) {
    console.error("[Monetization Orders POST] Exception:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
