import { NextRequest, NextResponse } from "next/server";
import { supabaseAdmin } from "@/lib/supabaseServer";
import {
  CUSTOMER_COOKIE_NAME,
  getVerifiedGoogleUser,
  isAccountBlocked,
  resolveCustomerAccountViaRpc,
  verifyCustomerSessionToken,
  attachCustomerSessionCookie,
  createCustomerSessionToken,
} from "@/lib/customerAuth";
import { TELEGRAM_INIT_DATA_HEADER } from "@/lib/requestIdentity";
import { isTelegramUserRegistered, validateTelegramInitData } from "@/lib/telegramServer";
import { isMissingSchemaError } from "@/lib/monetization/db";

export const dynamic = "force-dynamic";

/**
 * Explicit Google <-> Telegram account linking endpoint.
 * Requires verified Google session AND verified Telegram identity (initData or signed cookie).
 * Strictly NEVER merges accounts automatically by phone number alone.
 */
export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    const googleUser = await getVerifiedGoogleUser(req);
    if (!googleUser) {
      return NextResponse.json(
        { error: "Google sessiyasi topilmadi. Avval Google orqali kiring." },
        { status: 401 }
      );
    }

    // Verify caller also controls the Telegram session (either via signed initData or signed cookie)
    let tgUserId: number | undefined;
    let tgUsername: string | null = null;
    let tgPhone: string | null = null;
    let tgDisplayName: string | null = null;

    const rawInitData = body?.initData || req.headers.get(TELEGRAM_INIT_DATA_HEADER);
    if (rawInitData && typeof rawInitData === "string") {
      const val = validateTelegramInitData(rawInitData);
      if (val.valid && val.user) {
        tgUserId = val.user.id;
        tgUsername = val.user.username || null;
        tgDisplayName = [val.user.first_name, val.user.last_name].filter(Boolean).join(" ") || null;
      }
    }

    if (!tgUserId) {
      const cookieSession = verifyCustomerSessionToken(req.cookies.get(CUSTOMER_COOKIE_NAME)?.value);
      if (cookieSession?.tgUserId) {
        tgUserId = cookieSession.tgUserId;
      }
    }

    if (!tgUserId) {
      return NextResponse.json(
        { error: "TELEGRAM_VERIFICATION_REQUIRED", message: "Avval Telegram bot orqali tasdiqlang." },
        { status: 403 }
      );
    }

    const reg = await isTelegramUserRegistered(tgUserId);
    if (!reg.is_registered || !reg.user?.phone) {
      return NextResponse.json(
        { error: "TELEGRAM_PHONE_REQUIRED", message: "Telegram botda telefon raqamingizni ulashing." },
        { status: 403 }
      );
    }
    if (isAccountBlocked((reg.user as any)?.status)) {
      return NextResponse.json({ error: "ACCOUNT_DISABLED" }, { status: 403 });
    }
    tgPhone = reg.user.phone;
    tgUsername = tgUsername || reg.user.username || null;

    // Resolve canonical Telegram account first (preferred anchor because phone is verified)
    const tgResolved = await resolveCustomerAccountViaRpc({
      provider: "telegram",
      subject: String(tgUserId),
      phoneE164: tgPhone,
      phoneVerified: true,
      telegramUsername: tgUsername,
      displayName: tgDisplayName || reg.user.first_name || googleUser.fullName || null,
    });

    if (!tgResolved?.accountId) {
      return NextResponse.json(
        { error: "CUSTOMER_ACCOUNTS_NOT_READY", message: "Hisob bog‘lash tizimi hali faollashtirilmagan." },
        { status: 503 }
      );
    }
    if (tgResolved.status === "blocked") {
      return NextResponse.json({ error: "ACCOUNT_DISABLED" }, { status: 403 });
    }

    const { error: linkErr } = await supabaseAdmin.rpc("mon_link_customer_identity", {
      p_account_id: tgResolved.accountId,
      p_provider: "google",
      p_subject: googleUser.id,
      p_email: googleUser.email || null,
      p_phone_e164: null,
      p_phone_verified: false,
      p_telegram_username: null,
      p_actor_id: `google:${googleUser.id}`,
    });

    if (linkErr) {
      const msg = String(linkErr.message || "");
      if (msg.includes("identity_already_linked_other_account")) {
        return NextResponse.json(
          {
            error: "IDENTITY_CONFLICT",
            message: "Ushbu Google akkaunti allaqachon boshqa hisobga ulangan.",
          },
          { status: 409 }
        );
      }
      if (msg.includes("account_blocked")) {
        return NextResponse.json({ error: "ACCOUNT_DISABLED" }, { status: 403 });
      }
      if (isMissingSchemaError(linkErr)) {
        // Phase 2 linking migration is not applied: say so instead of a 500 with the raw DB error.
        return NextResponse.json(
          { error: "CUSTOMER_ACCOUNTS_NOT_READY", message: "Hisob bog‘lash tizimi hali faollashtirilmagan." },
          { status: 503 }
        );
      }
      console.error("[Auth Link API] mon_link_customer_identity failed:", linkErr.code, msg);
      return NextResponse.json({ error: "LINK_FAILED", message: "Hisoblarni bog‘lab bo‘lmadi." }, { status: 500 });
    }

    const sessionToken = createCustomerSessionToken({
      accountId: tgResolved.accountId,
      provider: "telegram",
      tgUserId,
      googleUid: googleUser.id,
    });
    const res = NextResponse.json({
      success: true,
      account_id: tgResolved.accountId,
      telegram_verified: true,
      google_linked: true,
    });
    attachCustomerSessionCookie(res, sessionToken);
    return res;
  } catch (err: any) {
    console.error("[Auth Link API] Exception:", err);
    return NextResponse.json({ error: "Failed to link identities" }, { status: 500 });
  }
}
