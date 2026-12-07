import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { resolveVerifiedCustomerContext } from "@/lib/customerAuth";
import { hasPhase2MonetizationSchema, isMissingSchemaError, normalizeOrderCompat, ORDER_COLS_BASE } from "@/lib/monetization/db";

export const dynamic = "force-dynamic";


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

/**
 * Bundle / upgrade orders (Standard / Premium tiers and daily stickers) were retired:
 * the price of a listing and its stickers is set only in the listing form (simple pricing),
 * so this endpoint no longer creates orders on any schema.
 */
export async function POST(req: NextRequest) {
  try {
    const ctx = await resolveVerifiedCustomerContext(req);
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (ctx.isBlocked) return NextResponse.json({ error: "ACCOUNT_DISABLED" }, { status: 403 });
    return NextResponse.json(
      { error: "pricing_model_changed", message: "Stikerlar endi e’lon berish formasida tanlanadi." },
      { status: 410 }
    );
  } catch (err: any) {
    console.error("[Monetization Orders POST] Exception:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
