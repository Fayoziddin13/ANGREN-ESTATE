import { NextRequest, NextResponse } from "next/server";
import { validateTelegramInitData, isTelegramUserRegistered } from "@/lib/telegramServer";
import {
  attachCustomerSessionCookie,
  clearCustomerSessionCookie,
  createCustomerSessionToken,
  isAccountBlocked,
  resolveCustomerAccountViaRpc,
} from "@/lib/customerAuth";
import { UserProfile } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const initData = body?.initData;

    if (!initData || typeof initData !== "string") {
      return NextResponse.json({ error: "initData is required" }, { status: 400 });
    }

    // 1. Server-side cryptographic HMAC-SHA256 validation
    const validation = validateTelegramInitData(initData);
    if (!validation.valid || !validation.user) {
      return NextResponse.json(
        { error: validation.error || "Invalid Telegram signature" },
        { status: 401 }
      );
    }

    const tgUser = validation.user;

    // 2. Server-side Registration Gate (must have shared phone via bot)
    const { is_registered, user: subscriber } = await isTelegramUserRegistered(tgUser.id);
    if (!is_registered || !subscriber?.phone) {
      return NextResponse.json(
        {
          success: false,
          access_granted: false,
          is_registered: false,
          error: "NOT_REGISTERED",
          message: "Mini App'dan foydalanish uchun avval botda telefon raqamingizni yuboring.",
        },
        { status: 403 }
      );
    }

    if (isAccountBlocked((subscriber as any)?.status)) {
      return NextResponse.json(
        { error: "Hisob ma’muriyat tomonidan bloklangan" },
        { status: 403 }
      );
    }

    const fullName =
      [tgUser.first_name, tgUser.last_name].filter(Boolean).join(" ") ||
      tgUser.username ||
      "Telegram User";
    const syntheticEmail = tgUser.username
      ? `@${tgUser.username}`
      : `tg_${tgUser.id}@angrenestate.uz`;

    // 3. Resolve canonical customer_accounts row (never auto-merges Google by phone)
    const resolved = await resolveCustomerAccountViaRpc({
      provider: "telegram",
      subject: String(tgUser.id),
      phoneE164: subscriber.phone,
      phoneVerified: true,
      telegramUsername: tgUser.username || null,
      displayName: fullName,
    });

    if (resolved?.status === "blocked") {
      return NextResponse.json(
        { error: "Hisob ma’muriyat tomonidan bloklangan" },
        { status: 403 }
      );
    }

    const canonicalAccountId = resolved?.accountId || `tg_${tgUser.id}`;
    const sessionToken = createCustomerSessionToken({
      accountId: canonicalAccountId,
      provider: "telegram",
      tgUserId: tgUser.id,
    });

    const userProfile: UserProfile = {
      id: `tg_${tgUser.id}`,
      email: syntheticEmail,
      full_name: fullName,
      avatar_url: tgUser.photo_url,
      phone: subscriber.phone,
      role: "user",
      status: "active",
      customer_account_id: resolved?.accountId || undefined,
      telegram_verified: true,
      telegram_user_id: tgUser.id,
      telegram_username: tgUser.username || undefined,
    };

    const res = NextResponse.json({
      success: true,
      access_granted: true,
      is_registered: true,
      user: userProfile,
      subscriber,
    });
    attachCustomerSessionCookie(res, sessionToken);
    return res;
  } catch (err: any) {
    console.error("[Telegram Auth API] Exception:", err);
    return NextResponse.json({ error: "Authentication failed" }, { status: 500 });
  }
}

export async function DELETE() {
  const res = NextResponse.json({ success: true });
  clearCustomerSessionCookie(res);
  return res;
}
