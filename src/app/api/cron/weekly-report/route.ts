import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { ensureWeeklyReport } from "@/lib/adminCenter/server";

export const dynamic = "force-dynamic";
export const maxDuration = 30;

function safeEqual(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/**
 * Every night (vercel.json, 00:30 Tashkent): saves the report of the last finished week if it is
 * not saved yet. So it appears on Monday night, and a failed run is repaired the next night.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ success: false, error: "CRON_SECRET is not configured on the server" }, { status: 503 });
  if (!safeEqual(request.headers.get("authorization") || "", `Bearer ${secret}`)) {
    return NextResponse.json({ success: false, error: "Unauthorized cron request" }, { status: 401 });
  }
  try {
    const result = await ensureWeeklyReport();
    console.log(`[cron weekly-report] week ${result.week}: ${result.created ? "saved" : "already saved"}`);
    return NextResponse.json({ success: true, ...result });
  } catch (e: any) {
    console.error("[cron weekly-report]", e?.message || e);
    return NextResponse.json({ success: false, error: "server_error" }, { status: 500 });
  }
}
