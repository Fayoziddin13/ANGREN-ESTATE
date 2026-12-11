import { NextRequest, NextResponse } from "next/server";
import { analyzeText, convertImport, getImport, reanalyze, rejectImport, saveDraft } from "@/lib/aiImport/admin";
import { errorResponse, isUuid, requireAdmin, unauthorized } from "../_auth";

export const dynamic = "force-dynamic";

type Ctx = { params: { id: string } };

export async function GET(request: NextRequest, { params }: Ctx) {
  if (!(await requireAdmin(request))) return unauthorized();
  if (!isUuid(params.id)) return NextResponse.json({ success: false, error: "not_found" }, { status: 404 });
  try {
    return NextResponse.json({ success: true, ...(await getImport(params.id)) });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Save the admin's edits of the draft form (fields + map point). */
export async function PATCH(request: NextRequest, { params }: Ctx) {
  const session = await requireAdmin(request);
  if (!session) return unauthorized();
  if (!isUuid(params.id)) return NextResponse.json({ success: false, error: "not_found" }, { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    const result = await saveDraft(params.id, { fields: body?.fields, version: body?.version }, session.username);
    return NextResponse.json({ success: true, ...result });
  } catch (e) {
    return errorResponse(e);
  }
}

/** Actions: reject | reanalyze | analyze_text | convert (convert creates a DRAFT property only). */
export async function POST(request: NextRequest, { params }: Ctx) {
  const session = await requireAdmin(request);
  if (!session) return unauthorized();
  if (!isUuid(params.id)) return NextResponse.json({ success: false, error: "not_found" }, { status: 404 });
  try {
    const body = await request.json().catch(() => ({}));
    const actor = session.username;
    switch (body?.action) {
      case "reject":
        await rejectImport(params.id, typeof body.note === "string" ? body.note : null, actor);
        return NextResponse.json({ success: true, status: "rejected" });
      case "reanalyze":
        return NextResponse.json({ success: true, ...(await reanalyze(params.id, actor)) });
      case "analyze_text":
        if (typeof body.text !== "string" || body.text.trim().length < 3) {
          return NextResponse.json({ success: false, error: "invalid_input" }, { status: 400 });
        }
        return NextResponse.json({ success: true, ...(await analyzeText(params.id, body.text, actor)) });
      case "convert":
        return NextResponse.json({ success: true, ...(await convertImport(params.id, actor)) });
      default:
        return NextResponse.json({ success: false, error: "unknown_action" }, { status: 400 });
    }
  } catch (e) {
    return errorResponse(e);
  }
}
