import { NextRequest, NextResponse } from "next/server";
import { mediaContent, updateMedia } from "@/lib/aiImport/admin";
import { errorResponse, isUuid, requireAdmin, unauthorized } from "../../_auth";

export const dynamic = "force-dynamic";

type Ctx = { params: { mediaId: string } };

/**
 * An import's photo / frame for the admin panel. Telegram files are proxied (the bot token
 * never reaches the browser); worker frames get a short-lived signed URL of the private bucket.
 */
export async function GET(request: NextRequest, { params }: Ctx) {
  if (!(await requireAdmin(request))) return unauthorized();
  if (!isUuid(params.mediaId)) return new NextResponse(null, { status: 404 });
  try {
    const variant = new URL(request.url).searchParams.get("variant");
    const r = await mediaContent(params.mediaId, variant);
    if (r.redirect) return NextResponse.redirect(r.redirect, { status: 302, headers: { "Cache-Control": "private, no-store" } });
    if (!r.bytes) return new NextResponse(null, { status: r.status || 404 });
    return new NextResponse(new Uint8Array(r.bytes), {
      status: 200,
      headers: { "Content-Type": r.type || "image/jpeg", "Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff" },
    });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Select for the listing / soft-delete (removed) / restore. */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const session = await requireAdmin(request);
  if (!session) return unauthorized();
  if (!isUuid(params.mediaId)) return NextResponse.json({ success: false, error: "not_found" }, { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    await updateMedia(params.mediaId, { selected: body?.selected, removed: body?.removed }, session.username);
    return NextResponse.json({ success: true });
  } catch (e) {
    return errorResponse(e);
  }
}
