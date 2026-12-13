import { NextRequest, NextResponse } from "next/server";
import { routeVoiceTranscribed } from "@/lib/aiImport/telegramIntake";
import { verifyVoiceSignature } from "@/lib/aiImport/voiceSignature";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

/**
 * Called by the cloud worker (scripts/ai-import-worker.mjs) once it has written the transcripts
 * of a seller's voice notes into the bot session: the bot takes their fields and, if the seller
 * waits, goes on. Signed (see voiceSignature.ts).
 */
export async function POST(request: NextRequest) {
  const body = await request.json().catch(() => null);
  const userId = Number(body?.user_id);
  const ts = Number(body?.ts);
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  if (!verifyVoiceSignature(userId, ts, request.headers.get("x-ai-import-signature") || "", key)) {
    return NextResponse.json({ ok: false, error: "forbidden" }, { status: 403 });
  }
  try {
    const resumed = await routeVoiceTranscribed(userId);
    return NextResponse.json({ ok: true, resumed });
  } catch (e: any) {
    console.error("[ai-import] voice resume failed:", e?.message || e);
    return NextResponse.json({ ok: false, error: "server_error" }, { status: 500 });
  }
}
