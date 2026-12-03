import { NextRequest, NextResponse } from "next/server";
import { getAdminSessionServer } from "@/lib/admin-auth";
import { supabaseAdmin } from "@/lib/supabaseServer";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  try {
    const adminSession = await getAdminSessionServer();
    if (!adminSession || adminSession.role !== "admin") {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const rawDays = Number(req.nextUrl.searchParams.get("days") || "30");
    const days = Number.isFinite(rawDays) ? Math.min(Math.max(Math.trunc(rawDays), 1), 365) : 30;

    const { data, error } = await supabaseAdmin.rpc("mon_analytics_summary", {
      p_days: days,
    });

    if (error) {
      const msg = String(error.message || "");
      if (msg.includes("does not exist") || msg.includes("schema cache") || error.code === "42883") {
        return NextResponse.json(
          {
            error: "MONETIZATION_MIGRATION_REQUIRED",
            message: "Phase 2 SQL funksiyalari hali bazaga qo‘llanilmagan.",
          },
          { status: 503 }
        );
      }
      return NextResponse.json({ error: "Failed to load monetization analytics" }, { status: 500 });
    }

    return NextResponse.json({ success: true, summary: data });
  } catch (err: any) {
    console.error("[Monetization Analytics GET] Exception:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
