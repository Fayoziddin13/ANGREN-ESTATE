import crypto from "crypto";
import { cookies } from "next/headers";
import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { supabaseAdmin } from "./supabaseServer";
import { isSupabaseConfigured } from "./supabase";
import { validateTelegramInitData, isTelegramUserRegistered, normalizePhoneNumber } from "./telegramServer";
import { TELEGRAM_INIT_DATA_HEADER } from "./requestIdentity";

import type { UserProfile } from "./types";

export const CUSTOMER_COOKIE_NAME = "angren_customer_token";
const DEFAULT_DEV_SESSION_SECRET = "angren_estate_dev_customer_session_secret_2026";
const SESSION_TTL_SECONDS = 14 * 24 * 60 * 60; // 14 days

export interface CustomerSessionPayload {
  accountId: string;
  provider: "telegram" | "google";
  tgUserId?: number;
  googleUid?: string;
  iat: number;
  exp: number;
}

export interface VerifiedCustomerContext {
  accountId: string | null;
  authUserId: string | null;
  primarySource: "telegram" | "google";
  status: "active" | "blocked";
  isBlocked: boolean;
  telegramVerified: boolean;
  googleLinked: boolean;
  telegramUserId?: number;
  telegramUsername?: string | null;
  email?: string | null;
  phone?: string | null;
  fullName?: string | null;
}

export function normalizeAccountStatus(raw?: string | null): "active" | "blocked" {
  if (raw === "blocked" || raw === "disabled") return "blocked";
  return "active";
}

export function isAccountBlocked(raw?: string | null): boolean {
  return raw === "blocked" || raw === "disabled";
}

function getCustomerSessionSecret(): string {
  const jwtSecret = process.env.ADMIN_JWT_SECRET?.trim();
  if (jwtSecret && jwtSecret.length >= 32) {
    return crypto.createHash("sha256").update(`customer-session:${jwtSecret}`).digest("hex");
  }
  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (botToken) {
    return crypto.createHash("sha256").update(`customer-session:${botToken}`).digest("hex");
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("[CustomerAuth] Fatal: ADMIN_JWT_SECRET or TELEGRAM_BOT_TOKEN must be configured in production.");
  }
  return DEFAULT_DEV_SESSION_SECRET;
}

export function hashChallengeSecret(secret: string): string {
  return crypto.createHash("sha256").update(`challenge:${secret}`).digest("hex");
}

export function createCustomerSessionToken(input: {
  accountId: string;
  provider: "telegram" | "google";
  tgUserId?: number;
  googleUid?: string;
}): string {
  const iat = Math.floor(Date.now() / 1000);
  const payload: CustomerSessionPayload = {
    accountId: input.accountId,
    provider: input.provider,
    tgUserId: input.tgUserId,
    googleUid: input.googleUid,
    iat,
    exp: iat + SESSION_TTL_SECONDS,
  };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = crypto
    .createHmac("sha256", getCustomerSessionSecret())
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

export function verifyCustomerSessionToken(token?: string | null): CustomerSessionPayload | null {
  if (!token || typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  try {
    const expected = crypto
      .createHmac("sha256", getCustomerSessionSecret())
      .update(body)
      .digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    const payload = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as CustomerSessionPayload;
    if (!payload?.accountId || !payload?.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function attachCustomerSessionCookie(res: NextResponse, token: string): void {
  res.cookies.set(CUSTOMER_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  });
}

export function clearCustomerSessionCookie(res: NextResponse): void {
  res.cookies.set(CUSTOMER_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}

export async function resolveCustomerAccountViaRpc(params: {
  provider: "telegram" | "google";
  subject: string;
  email?: string | null;
  phoneE164?: string | null;
  phoneVerified?: boolean;
  telegramUsername?: string | null;
  displayName?: string | null;
}): Promise<{ accountId: string; status: "active" | "blocked" } | null> {
  if (!isSupabaseConfigured) return null;
  try {
    const normalizedPhone = params.phoneE164 ? normalizePhoneNumber(params.phoneE164) : null;
    const { data, error } = await supabaseAdmin.rpc("mon_resolve_customer_account", {
      p_provider: params.provider,
      p_subject: params.subject,
      p_email: params.email ?? null,
      p_phone_e164: normalizedPhone,
      p_phone_verified: Boolean(params.phoneVerified && normalizedPhone),
      p_telegram_username: params.telegramUsername ?? null,
      p_display_name: params.displayName ?? null,
    });
    if (error || !data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row?.account_id) return null;
    return {
      accountId: String(row.account_id),
      status: normalizeAccountStatus(row.account_status),
    };
  } catch {
    return null;
  }
}

export async function fetchAccountSummary(accountId: string): Promise<{
  status: "active" | "blocked";
  displayName: string | null;
  telegramVerified: boolean;
  googleLinked: boolean;
  telegramUserId?: number;
  telegramUsername?: string | null;
  googleUid?: string;
  email?: string | null;
  phone?: string | null;
} | null> {
  try {
    const [{ data: acc }, { data: idents }] = await Promise.all([
      supabaseAdmin.from("customer_accounts").select("id, status, display_name").eq("id", accountId).maybeSingle(),
      supabaseAdmin
        .from("customer_identities")
        .select("provider, provider_subject, email, phone_e164, phone_verified, telegram_username")
        .eq("account_id", accountId),
    ]);
    if (!acc) return null;
    const list = Array.isArray(idents) ? idents : [];
    const tg = list.find((i: any) => i.provider === "telegram");
    const gg = list.find((i: any) => i.provider === "google");
    return {
      status: normalizeAccountStatus(acc.status),
      displayName: acc.display_name || null,
      telegramVerified: Boolean(tg?.phone_verified && tg?.phone_e164),
      googleLinked: Boolean(gg),
      telegramUserId: tg?.provider_subject ? Number(tg.provider_subject) : undefined,
      telegramUsername: tg?.telegram_username || null,
      googleUid: gg?.provider_subject || undefined,
      email: gg?.email || null,
      phone: tg?.phone_e164 || gg?.phone_e164 || null,
    };
  } catch {
    return null;
  }
}

export async function getVerifiedGoogleUser(req?: NextRequest): Promise<{
  id: string;
  email?: string | null;
  fullName?: string | null;
} | null> {
  if (!isSupabaseConfigured) return null;
  let authUser: any = null;

  const authHeader = req?.headers.get("authorization");
  if (authHeader?.startsWith("Bearer ")) {
    try {
      const { data } = await supabaseAdmin.auth.getUser(authHeader.slice(7).trim());
      if (data?.user) authUser = data.user;
    } catch {}
  }

  if (!authUser) {
    try {
      const cookieStore = cookies();
      const supabase = createServerClient(
        process.env.NEXT_PUBLIC_SUPABASE_URL || "",
        process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "",
        {
          cookies: {
            get(name: string) {
              return cookieStore.get(name)?.value;
            },
            set() {},
            remove() {},
          },
        }
      );
      const { data } = await supabase.auth.getUser();
      if (data?.user) authUser = data.user;
    } catch {}
  }

  if (!authUser?.id) return null;
  return {
    id: authUser.id,
    email: authUser.email || null,
    fullName:
      authUser.user_metadata?.full_name ||
      authUser.user_metadata?.name ||
      (authUser.email ? String(authUser.email).split("@")[0] : null),
  };
}

/**
 * Resolves the caller across Telegram Mini App initData, HttpOnly customer session cookie,
 * and optional Supabase Google Auth JWT. Never trusts client-supplied account or user IDs.
 */
export async function resolveVerifiedCustomerContext(
  req?: NextRequest,
  bodyInitData?: string
): Promise<VerifiedCustomerContext | null> {
  // 1. Signed Telegram Mini App initData
  const initData = bodyInitData || req?.headers.get(TELEGRAM_INIT_DATA_HEADER) || undefined;
  if (initData) {
    const tgVal = validateTelegramInitData(initData);
    if (tgVal.valid && tgVal.user) {
      const tg = tgVal.user;
      const displayName = [tg.first_name, tg.last_name].filter(Boolean).join(" ") || tg.username || "Telegram User";
      const { is_registered, user: sub } = await isTelegramUserRegistered(tg.id);
      const resolved = await resolveCustomerAccountViaRpc({
        provider: "telegram",
        subject: String(tg.id),
        phoneE164: sub?.phone || null,
        phoneVerified: is_registered && Boolean(sub?.phone),
        telegramUsername: tg.username || null,
        displayName,
      });

      const summary = resolved ? await fetchAccountSummary(resolved.accountId) : null;
      const blocked =
        isAccountBlocked(resolved?.status) ||
        isAccountBlocked(summary?.status) ||
        isAccountBlocked((sub as any)?.status);

      return {
        accountId: resolved?.accountId || null,
        authUserId: `tg_${tg.id}`,
        primarySource: "telegram",
        status: blocked ? "blocked" : "active",
        isBlocked: blocked,
        telegramVerified: Boolean(summary?.telegramVerified || (is_registered && sub?.phone)),
        googleLinked: Boolean(summary?.googleLinked),
        telegramUserId: tg.id,
        telegramUsername: tg.username || null,
        email: summary?.email || (tg.username ? `@${tg.username}` : `tg_${tg.id}@angrenestate.uz`),
        phone: summary?.phone || sub?.phone || null,
        fullName: summary?.displayName || displayName,
      };
    }
  }

  // 2. Signed HttpOnly Customer Session Cookie (issued by Telegram Mini App or Web Bot Login)
  try {
    const cookieToken = req?.cookies?.get(CUSTOMER_COOKIE_NAME)?.value ?? cookies().get(CUSTOMER_COOKIE_NAME)?.value;
    const session = verifyCustomerSessionToken(cookieToken);
    if (session?.accountId) {
      const summary = await fetchAccountSummary(session.accountId);
      if (summary) {
        let tgBotActive = true;
        if (summary.telegramUserId) {
          const reg = await isTelegramUserRegistered(summary.telegramUserId);
          if (isAccountBlocked((reg.user as any)?.status)) tgBotActive = false;
        }
        const blocked = isAccountBlocked(summary.status) || !tgBotActive;
        return {
          accountId: session.accountId,
          authUserId: summary.googleUid || (summary.telegramUserId ? `tg_${summary.telegramUserId}` : session.accountId),
          primarySource: session.provider,
          status: blocked ? "blocked" : "active",
          isBlocked: blocked,
          telegramVerified: summary.telegramVerified,
          googleLinked: summary.googleLinked,
          telegramUserId: summary.telegramUserId,
          telegramUsername: summary.telegramUsername,
          email: summary.email,
          phone: summary.phone,
          fullName: summary.displayName,
        };
      }

      // Pre-migration / non-UUID fallback when customer_accounts table is not yet deployed
      if (session.tgUserId) {
        const reg = await isTelegramUserRegistered(session.tgUserId);
        const sub = reg.user;
        const blocked = isAccountBlocked((sub as any)?.status);
        const displayName =
          [sub?.first_name, sub?.last_name].filter(Boolean).join(" ") ||
          sub?.username ||
          "Telegram User";
        return {
          accountId: null,
          authUserId: `tg_${session.tgUserId}`,
          primarySource: "telegram",
          status: blocked ? "blocked" : "active",
          isBlocked: blocked,
          telegramVerified: Boolean(reg.is_registered && sub?.phone),
          googleLinked: false,
          telegramUserId: session.tgUserId,
          telegramUsername: sub?.username || null,
          email: sub?.username ? `@${sub.username}` : `tg_${session.tgUserId}@angrenestate.uz`,
          phone: sub?.phone || null,
          fullName: displayName,
        };
      }
    }
  } catch {}

  // 3. Optional Google Supabase Session
  const googleUser = await getVerifiedGoogleUser(req);
  if (!googleUser) return null;

  let profileBlocked = false;
  try {
    const { data: prof } = await supabaseAdmin
      .from("profiles")
      .select("status")
      .eq("id", googleUser.id)
      .maybeSingle();
    if (isAccountBlocked((prof as any)?.status)) profileBlocked = true;
  } catch {}

  const resolved = await resolveCustomerAccountViaRpc({
    provider: "google",
    subject: googleUser.id,
    email: googleUser.email,
    displayName: googleUser.fullName,
  });
  const summary = resolved ? await fetchAccountSummary(resolved.accountId) : null;
  const blocked = profileBlocked || isAccountBlocked(resolved?.status) || isAccountBlocked(summary?.status);

  return {
    accountId: resolved?.accountId || null,
    authUserId: googleUser.id,
    primarySource: "google",
    status: blocked ? "blocked" : "active",
    isBlocked: blocked,
    telegramVerified: Boolean(summary?.telegramVerified),
    googleLinked: true,
    telegramUserId: summary?.telegramUserId,
    telegramUsername: summary?.telegramUsername,
    email: googleUser.email || summary?.email || null,
    phone: summary?.phone || null,
    fullName: googleUser.fullName || summary?.displayName || null,
  };
}

export function buildUserProfileFromContext(
  ctx: VerifiedCustomerContext,
  overrides?: Partial<UserProfile>
): UserProfile {
  return {
    id: ctx.authUserId || ctx.accountId || "",
    email: ctx.email || (ctx.telegramUserId ? `tg_${ctx.telegramUserId}@angrenestate.uz` : ""),
    full_name: ctx.fullName || ctx.telegramUsername || "Foydalanuvchi",
    avatar_url: overrides?.avatar_url,
    phone: ctx.phone || undefined,
    role: overrides?.role || "user",
    status: ctx.isBlocked ? "blocked" : "active",
    customer_account_id: ctx.accountId || undefined,
    telegram_verified: ctx.telegramVerified,
    google_linked: ctx.googleLinked,
    telegram_user_id: ctx.telegramUserId,
    telegram_username: ctx.telegramUsername || undefined,
    ...overrides,
  };
}
