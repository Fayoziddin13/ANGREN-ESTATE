import { NextRequest, NextResponse } from "next/server";
import { hasAiImportSchema } from "@/lib/aiImport/schema";
import { deleteRejectedImports, listImports } from "@/lib/aiImport/admin";
import { errorResponse, requireAdmin, unauthorized } from "./_auth";

export const dynamic = "force-dynamic";

/** «Avtomatik obyekt qo‘shish» list: imports by status, with per-status counts. */
export async function GET(request: NextRequest) {
  if (!(await requireAdmin(request))) return unauthorized();
  try {
    if (!(await hasAiImportSchema())) {
      return NextResponse.json({ success: true, enabled: false, items: [], counts: {}, total: 0 });
    }
    const sp = new URL(request.url).searchParams;
    const result = await listImports({
      status: sp.get("status") || undefined,
      q: sp.get("q") || undefined,
      limit: Number(sp.get("limit")) || 50,
      offset: Number(sp.get("offset")) || 0,
    });
    return NextResponse.json({ success: true, enabled: true, ...result });
  } catch (e) {
    return errorResponse(e);
  }
}

/** «Rad etilganlarni o‘chirish»: every rejected application, for good. Only ?status=rejected. */
export async function DELETE(request: NextRequest) {
  const session = await requireAdmin(request);
  if (!session) return unauthorized();
  if (new URL(request.url).searchParams.get("status") !== "rejected") {
    return NextResponse.json({ success: false, error: "invalid_input" }, { status: 400 });
  }
  try {
    if (!(await hasAiImportSchema())) return NextResponse.json({ success: true, deleted: 0 });
    const deleted = await deleteRejectedImports("all", session.username);
    return NextResponse.json({ success: true, deleted });
  } catch (e) {
    return errorResponse(e);
  }
}
