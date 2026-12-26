import { NextRequest, NextResponse } from "next/server";
import { requireAdmin, unauthorized } from "@/app/api/admin/ai-import/_auth";
import { AdminCenterError, confirmStillOnSale, getFeed, readNotices } from "@/lib/adminCenter/server";

export const dynamic = "force-dynamic";

function failure(e: unknown) {
  if (e instanceof AdminCenterError) return NextResponse.json({ success: false, error: e.code }, { status: e.status });
  console.error("[admin-center] notifications:", (e as any)?.message || e);
  return NextResponse.json({ success: false, error: "server_error" }, { status: 500 });
}

export async function GET(request: NextRequest) {
  const session = await requireAdmin(request);
  if (session?.role !== "admin") return unauthorized();
  try {
    if (request.nextUrl.searchParams.get("count")==="1") {
      const {unread} = await getFeed(true);
      return NextResponse.json({success:true,unread});
    }
    return NextResponse.json({ success: true, feed: await getFeed() });
  } catch (e) {
    return failure(e);
  }
}

/** { action: "read", keys: string[] } | { action: "still_on_sale", property_id: string } */
export async function POST(request: NextRequest) {
  const session = await requireAdmin(request);
  if (session?.role !== "admin") return unauthorized();
  try {
    const body = await request.json().catch(() => null);
    if (body?.action === "read") await readNotices(body.keys);
    else if (body?.action === "still_on_sale") await confirmStillOnSale(body.property_id);
    else throw new AdminCenterError("unknown_action");
    return NextResponse.json({ success: true });
  } catch (e) {
    return failure(e);
  }
}
