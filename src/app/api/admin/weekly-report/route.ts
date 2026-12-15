import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, unauthorized } from "@/app/api/admin/ai-import/_auth";
import { AdminCenterError, getWeeklyReport } from "@/lib/adminCenter/server";
import { isWeekStart } from "@/lib/adminCenter/week";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/** ?week=latest (last finished week), live (the running week, not saved) or YYYY-MM-DD (a stored week, its Monday). */
export async function GET(request: NextRequest) {
  const session = await requireAdmin(request);
  if (session?.role !== "admin") return unauthorized();
  try {
    const week = request.nextUrl.searchParams.get("week") || "latest";
    if (week !== "live" && week !== "latest" && !isWeekStart(week)) throw new AdminCenterError("bad_week");
    return NextResponse.json(await getWeeklyReport(week));
  } catch (e) {
    if (e instanceof AdminCenterError) return NextResponse.json({ success: false, error: e.code }, { status: e.status });
    console.error("[admin-center] weekly report:", (e as any)?.message || e);
    return NextResponse.json({ success: false, error: "server_error" }, { status: 500 });
  }
}
