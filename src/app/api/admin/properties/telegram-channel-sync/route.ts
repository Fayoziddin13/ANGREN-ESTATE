import { NextRequest, NextResponse } from "next/server";
import { getAdminSessionServer, verifyAdminSessionToken } from "@/lib/admin-auth";
import { getAdminProperties } from "@/lib/properties";
import { syncTelegramChannelStatus } from "@/lib/telegramNotifications";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

async function verifyAuth(request: NextRequest) {
  const session = await getAdminSessionServer();
  if (session) return session;
  const authHeader = request.headers.get("authorization") || request.headers.get("Authorization");
  if (authHeader && authHeader.startsWith("Bearer ")) {
    const verified = verifyAdminSessionToken(authHeader.slice(7).trim());
    if (verified.valid && verified.session) return verified.session;
  }
  return null;
}

// Telegram sends no update when a channel post is deleted, so the admin list asks here
// when it opens. One check per listing at most every few minutes (per server instance),
// spaced out to stay far below Telegram's rate limits.
const CHECK_EVERY_MS = 3 * 60 * 1000;
const SPACING_MS = 250;
const MAX_CHECKS = 60;
const lastChecked = new Map<string, number>();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * POST: checks every listing marked as posted in the channel and marks those whose post
 * was deleted in Telegram as not published. Returns the ids that changed.
 */
export async function POST(request: NextRequest) {
  const session = await verifyAuth(request);
  if (!session) {
    return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  }

  try {
    const now = Date.now();
    const posted = (await getAdminProperties("all")).filter(
      (p) =>
        p.telegram_channel_status === "published" &&
        p.telegram_channel_post_id &&
        now - (lastChecked.get(p.id) || 0) > CHECK_EVERY_MS
    );

    const reset: string[] = [];
    let checked = 0;
    let unknown = 0;
    for (const property of posted.slice(0, MAX_CHECKS)) {
      if (checked > 0) await sleep(SPACING_MS);
      const result = await syncTelegramChannelStatus(property);
      checked++;
      if (result.reset) reset.push(property.id);
      if (result.state === "unknown") unknown++;
      else lastChecked.set(property.id, Date.now());
    }

    return NextResponse.json(
      { success: true, checked, reset, unknown },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error: any) {
    console.error("[Admin Telegram Channel Sync] Error:", error);
    return NextResponse.json(
      { success: false, error: error?.message || "Internal server error" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
