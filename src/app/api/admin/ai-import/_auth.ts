import { NextRequest, NextResponse } from "next/server";
import { getAdminSessionServer, verifyAdminSessionToken, type AdminSession } from "@/lib/admin-auth";
import { AiImportError } from "@/lib/aiImport/admin";

/** Admin session from the cookie (or a Bearer admin token), as the other admin API routes do. */
export async function requireAdmin(request: NextRequest): Promise<AdminSession | null> {
  const session = await getAdminSessionServer();
  if (session) return session;
  const header = request.headers.get("authorization") || "";
  if (header.startsWith("Bearer ")) {
    const verified = verifyAdminSessionToken(header.slice(7).trim());
    if (verified.valid && verified.session) return verified.session;
  }
  return null;
}

export function unauthorized() {
  return NextResponse.json({ success: false, error: "Unauthorized: Admin session required" }, { status: 401 });
}

export function errorResponse(e: unknown) {
  if (e instanceof AiImportError) {
    return NextResponse.json({ success: false, error: e.code, detail: e.message !== e.code ? e.message : undefined }, { status: e.status });
  }
  console.error("[ai-import] admin route error:", (e as any)?.message || e);
  return NextResponse.json({ success: false, error: "server_error" }, { status: 500 });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isUuid(v: string): boolean {
  return UUID_RE.test(v);
}
