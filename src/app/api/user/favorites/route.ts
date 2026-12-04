import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { resolveVerifiedCustomerContext, type VerifiedCustomerContext } from "@/lib/customerAuth";
import { mutateAppSetting } from "@/lib/appSettingsCas";

export const dynamic = "force-dynamic";

const APP_SETTINGS_FALLBACK_KEY = "telegram_favorites_fallback";

function sanitizePropertyIds(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of input) {
    if (typeof raw === "string") {
      const trimmed = raw.trim();
      if (trimmed && trimmed.length <= 128 && !seen.has(trimmed)) {
        seen.add(trimmed);
        out.push(trimmed);
      }
    }
  }
  return out;
}

async function syncViaRpc(
  accountId: string,
  action: "list" | "add" | "remove" | "merge",
  propertyId?: string,
  mergePropertyIds?: string[]
): Promise<{ ok: boolean; ids?: string[]; error?: string }> {
  const { data, error } = await supabaseAdmin.rpc("mon_sync_favorites", {
    p_account_id: accountId,
    p_action: action,
    p_property_id: propertyId ?? null,
    p_merge_property_ids: mergePropertyIds && mergePropertyIds.length > 0 ? mergePropertyIds : null,
  });

  if (error) {
    const msg = String(error.message || "");
    if (msg.includes("does not exist") || msg.includes("schema cache") || error.code === "42883") {
      return { ok: false, error: "RPC_UNAVAILABLE" };
    }
    return { ok: false, error: msg };
  }

  const rawList = (data as any)?.favorites ?? (data as any)?.property_ids;
  const ids = Array.isArray(rawList) ? sanitizePropertyIds(rawList) : [];
  return { ok: true, ids };
}

async function syncLegacyGoogleFavorites(
  userId: string,
  action: "list" | "add" | "remove" | "merge",
  propertyId?: string,
  mergePropertyIds?: string[]
): Promise<string[]> {
  if (action === "add" && propertyId) {
    await supabaseAdmin.from("favorites").upsert({ user_id: userId, property_id: propertyId }, { onConflict: "user_id,property_id" });
  } else if (action === "merge" && mergePropertyIds && mergePropertyIds.length > 0) {
    await supabaseAdmin
      .from("favorites")
      .upsert(
        mergePropertyIds.map((pid) => ({ user_id: userId, property_id: pid })),
        { onConflict: "user_id,property_id" }
      );
  } else if (action === "remove" && propertyId) {
    await supabaseAdmin.from("favorites").delete().eq("user_id", userId).eq("property_id", propertyId);
  }

  const { data } = await supabaseAdmin.from("favorites").select("property_id").eq("user_id", userId);
  return sanitizePropertyIds((data || []).map((r: any) => r.property_id));
}

async function syncTelegramFallback(
  tgKey: string,
  action: "list" | "add" | "remove" | "merge",
  propertyId?: string,
  mergePropertyIds?: string[]
): Promise<string[]> {
  const toMap = (value: unknown): Record<string, string[]> =>
    value && typeof value === "object" && !Array.isArray(value)
      ? { ...(value as Record<string, string[]>) }
      : {};

  if (action === "list") {
    const { data: row } = await supabaseAdmin
      .from("app_settings")
      .select("value")
      .eq("key", APP_SETTINGS_FALLBACK_KEY)
      .maybeSingle();
    return sanitizePropertyIds(toMap(row?.value)[tgKey] || []);
  }

  // One document holds every Telegram user's favorites: write it atomically so two
  // users saving at the same moment do not erase each other's lists.
  let current: string[] = [];
  await mutateAppSetting<Record<string, string[]>>(supabaseAdmin, APP_SETTINGS_FALLBACK_KEY, (value) => {
    const map = toMap(value);
    current = sanitizePropertyIds(map[tgKey] || []);
    if (action === "add" && propertyId && !current.includes(propertyId)) {
      current = [...current, propertyId];
    } else if (action === "merge" && mergePropertyIds) {
      current = sanitizePropertyIds([...current, ...mergePropertyIds]);
    } else if (action === "remove" && propertyId) {
      current = current.filter((id) => id !== propertyId);
    }
    map[tgKey] = current;
    return map;
  });
  return current;
}

async function executeFavoritesSync(
  ctx: VerifiedCustomerContext,
  action: "list" | "add" | "remove" | "merge",
  propertyId?: string,
  mergePropertyIds?: string[]
): Promise<{ ids: string[]; error?: string }> {
  if (ctx.accountId) {
    const rpcRes = await syncViaRpc(ctx.accountId, action, propertyId, mergePropertyIds);
    if (rpcRes.ok) {
      return { ids: rpcRes.ids || [] };
    }
    if (rpcRes.error !== "RPC_UNAVAILABLE") {
      return { ids: [], error: rpcRes.error };
    }
  }

  // Pre-migration fallback for Google UUID user_id
  if (ctx.authUserId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(ctx.authUserId)) {
    const ids = await syncLegacyGoogleFavorites(ctx.authUserId, action, propertyId, mergePropertyIds);
    return { ids };
  }

  // Pre-migration fallback for Telegram users before Phase 2 SQL is applied
  const tgKey = ctx.telegramUserId ? `tg_${ctx.telegramUserId}` : ctx.authUserId || "unknown";
  const ids = await syncTelegramFallback(tgKey, action, propertyId, mergePropertyIds);
  return { ids };
}

export async function GET(request: NextRequest) {
  try {
    const ctx = await resolveVerifiedCustomerContext(request);
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (ctx.isBlocked) return NextResponse.json({ error: "Account is disabled" }, { status: 403 });

    const { ids, error } = await executeFavoritesSync(ctx, "list");
    if (error) return NextResponse.json({ error }, { status: 500 });
    return NextResponse.json({ success: true, favorites: ids });
  } catch {
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const ctx = await resolveVerifiedCustomerContext(request);
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (ctx.isBlocked) return NextResponse.json({ error: "Account is disabled" }, { status: 403 });

    const body = await request.json().catch(() => ({}));
    const propertyId = typeof body?.property_id === "string" ? body.property_id.trim() : "";
    if (!propertyId) {
      return NextResponse.json({ error: "Missing or invalid property_id" }, { status: 400 });
    }

    const { ids, error } = await executeFavoritesSync(ctx, "add", propertyId);
    if (error) {
      const statusCode = error.includes("property_not_found") ? 404 : 500;
      return NextResponse.json({ error }, { status: statusCode });
    }

    return NextResponse.json({ success: true, property_id: propertyId, added: true, favorites: ids });
  } catch {
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function PUT(request: NextRequest) {
  try {
    const ctx = await resolveVerifiedCustomerContext(request);
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (ctx.isBlocked) return NextResponse.json({ error: "Account is disabled" }, { status: 403 });

    const body = await request.json().catch(() => ({}));
    const mergeIds = sanitizePropertyIds(body?.property_ids);
    const { ids, error } = await executeFavoritesSync(ctx, "merge", undefined, mergeIds);
    if (error) return NextResponse.json({ error }, { status: 500 });

    return NextResponse.json({ success: true, merged: mergeIds.length, favorites: ids });
  } catch {
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const ctx = await resolveVerifiedCustomerContext(request);
    if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    if (ctx.isBlocked) return NextResponse.json({ error: "Account is disabled" }, { status: 403 });

    const body = await request.json().catch(() => ({}));
    const propertyId = typeof body?.property_id === "string" ? body.property_id.trim() : "";
    if (!propertyId) {
      return NextResponse.json({ error: "Missing or invalid property_id" }, { status: 400 });
    }

    const { ids, error } = await executeFavoritesSync(ctx, "remove", propertyId);
    if (error) return NextResponse.json({ error }, { status: 500 });

    return NextResponse.json({ success: true, property_id: propertyId, removed: true, favorites: ids });
  } catch {
    return NextResponse.json({ error: "Internal Server Error" }, { status: 500 });
  }
}
