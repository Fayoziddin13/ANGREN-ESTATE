import { NextRequest } from "next/server";
import { getTrustedClientIp, hashForRateLimit } from "@/lib/requestIdentity";
import { resolveVerifiedCustomerContext } from "@/lib/customerAuth";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { monRpc } from "./db";
import { MonetizationError } from "./errors";

export interface Customer {
  accountId: string;
  identityId: string;
  status: "active" | "blocked";
  provider: "google" | "telegram";
  email: string | null;
  /** Telegram contact phone shared with the bot (verified by Telegram). */
  verifiedPhone: string | null;
  telegramVerified: boolean;
  telegramUserId?: number;
}

/** Normalise a phone to E.164 (+998901234567). Returns null when it is not a valid number. */
export function normalizeE164(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  let digits = raw.replace(/[\s()\-.]/g, "");
  if (!digits) return null;
  if (!digits.startsWith("+")) {
    digits = digits.replace(/^00/, "");
    if (/^998\d{9}$/.test(digits)) digits = `+${digits}`;
    else if (/^\d{9}$/.test(digits)) digits = `+998${digits}`;
    else digits = `+${digits}`;
  }
  return /^\+[1-9]\d{7,14}$/.test(digits) ? digits : null;
}

/** Non-reversible client identifier for audit logs and rate limits. */
export function requestIpHash(req: NextRequest): string {
  return hashForRateLimit(getTrustedClientIp(req));
}

/**
 * The customer behind this request, from credentials the server verifies itself
 * (signed Telegram initData, HttpOnly customer session cookie, or Supabase JWT/cookie).
 * Client-supplied user or account IDs are never trusted.
 */
export async function resolveCustomer(
  req: NextRequest,
  opts: { requireActive?: boolean; requireTelegramVerified?: boolean } = {}
): Promise<Customer> {
  const ctx = await resolveVerifiedCustomerContext(req);
  if (!ctx) throw new MonetizationError("registration_required");
  if (opts.requireActive && ctx.isBlocked) throw new MonetizationError("account_blocked");
  if (opts.requireTelegramVerified && !ctx.telegramVerified) {
    throw new MonetizationError("telegram_registration_required");
  }
  if (!ctx.accountId) {
    throw new MonetizationError("internal", "customer account not provisioned");
  }

  const { data: identRows } = await supabaseAdmin
    .from("customer_identities")
    .select("id, provider, phone_e164, phone_verified")
    .eq("account_id", ctx.accountId)
    .order("last_seen_at", { ascending: false });

  const idents = Array.isArray(identRows) ? identRows : [];
  const preferred =
    idents.find((i: any) => i.provider === ctx.primarySource) ||
    idents.find((i: any) => i.provider === "telegram") ||
    idents[0];

  if (!preferred?.id) {
    const rows = await monRpc<Array<{ account_id: string; identity_id: string; account_status: string }>>(
      "mon_resolve_customer_account",
      {
        p_provider: ctx.primarySource,
        p_subject: ctx.primarySource === "telegram" && ctx.telegramUserId ? String(ctx.telegramUserId) : ctx.authUserId || ctx.accountId,
        p_email: ctx.email ?? null,
        p_phone_e164: ctx.phone ?? null,
        p_phone_verified: ctx.telegramVerified,
        p_telegram_username: ctx.telegramUsername ?? null,
        p_display_name: ctx.fullName ?? null,
      }
    );
    const created = rows?.[0];
    if (!created?.identity_id) throw new MonetizationError("internal", "identity resolution returned nothing");
    return {
      accountId: created.account_id,
      identityId: created.identity_id,
      status: created.account_status === "blocked" ? "blocked" : "active",
      provider: ctx.primarySource,
      email: ctx.email ?? null,
      verifiedPhone: ctx.telegramVerified ? normalizeE164(ctx.phone) : null,
      telegramVerified: ctx.telegramVerified,
      telegramUserId: ctx.telegramUserId,
    };
  }

  return {
    accountId: ctx.accountId,
    identityId: preferred.id,
    status: ctx.status,
    provider: ctx.primarySource,
    email: ctx.email ?? null,
    verifiedPhone: ctx.telegramVerified ? normalizeE164(ctx.phone || preferred.phone_e164) : null,
    telegramVerified: ctx.telegramVerified,
    telegramUserId: ctx.telegramUserId,
  };
}

/** Shared rate limit (database backed, works across serverless instances). */
export async function enforceRateLimit(key: string, max: number, windowSeconds: number): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc("check_rate_limit", {
    p_key: key,
    p_max: max,
    p_window_seconds: windowSeconds,
  });
  if (error) {
    console.warn("[monetization] rate limit check failed:", error.message);
    return;
  }
  if (data === false) throw new MonetizationError("rate_limited");
}
