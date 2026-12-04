import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseServer";
import {
  buildUserProfileFromContext,
  getVerifiedGoogleUser,
  normalizeAccountStatus,
  resolveVerifiedCustomerContext,
} from "@/lib/customerAuth";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const ctx = await resolveVerifiedCustomerContext(request);
    if (!ctx) {
      // A visitor who is not signed in is a normal state, not an error: the client only
      // probes for a session here. (A 401 logged a console error on every public page.)
      return NextResponse.json({ success: true, authenticated: false, profile: null });
    }
    if (ctx.isBlocked) {
      return NextResponse.json({ error: "Account is disabled", status: "blocked" }, { status: 403 });
    }

    let role: "admin" | "user" = "user";
    let status: "active" | "disabled" | "blocked" = "active";
    let avatarUrl: string | undefined;
    let phone: string | undefined = ctx.phone || undefined;
    let fullName: string | undefined = ctx.fullName || undefined;

    // Enrich Google/Supabase user from public.profiles if authUserId is a UUID
    if (ctx.authUserId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ctx.authUserId)) {
      const { data: profile } = await supabaseAdmin
        .from("profiles")
        .select("id, email, full_name, avatar_url, role, created_at, updated_at")
        .eq("id", ctx.authUserId)
        .maybeSingle();

      if (profile) {
        role = profile.role === "admin" ? "admin" : "user";
        avatarUrl = profile.avatar_url || undefined;
        fullName = profile.full_name || fullName;
        // Also safely check optional status column if Phase 2 migration ran
        try {
          const { data: statusRow } = await supabaseAdmin
            .from("profiles")
            .select("status, phone")
            .eq("id", ctx.authUserId)
            .maybeSingle();
          if (statusRow && (statusRow as any).status) {
            const norm = normalizeAccountStatus((statusRow as any).status);
            if (norm === "blocked") {
              return NextResponse.json({ error: "Account is disabled", status: "blocked" }, { status: 403 });
            }
          }
          if ((statusRow as any)?.phone) {
            phone = phone || (statusRow as any).phone;
          }
        } catch {}
      }
    }

    const profilePayload = buildUserProfileFromContext(ctx, {
      role,
      status,
      avatar_url: avatarUrl,
      phone,
      full_name: fullName || ctx.fullName || "Foydalanuvchi",
    });

    return NextResponse.json({ success: true, profile: profilePayload });
  } catch (err: any) {
    console.error("[User Profile GET] Exception:", err);
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const googleUser = await getVerifiedGoogleUser(request);
    if (!googleUser) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }

    const body = await request.json().catch(() => ({}));

    // Explicitly prohibit client updates to protected fields
    if (body.role !== undefined || body.status !== undefined || body.id !== undefined || body.email !== undefined) {
      return NextResponse.json(
        { error: "Unauthorized: Cannot modify protected profile fields (role, status, id, email)" },
        { status: 403 }
      );
    }

    const allowedUpdates: Record<string, any> = {
      updated_at: new Date().toISOString(),
    };
    if (typeof body.full_name === "string") allowedUpdates.full_name = body.full_name.trim();
    if (typeof body.avatar_url === "string") allowedUpdates.avatar_url = body.avatar_url.trim();

    const { data: updated, error: updateError } = await supabaseAdmin
      .from("profiles")
      .update(allowedUpdates)
      .eq("id", googleUser.id)
      .select("id, email, full_name, avatar_url, role, updated_at")
      .single();

    if (updateError) {
      return NextResponse.json({ error: "Failed to update profile" }, { status: 500 });
    }

    return NextResponse.json({ success: true, profile: updated });
  } catch (err: any) {
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
