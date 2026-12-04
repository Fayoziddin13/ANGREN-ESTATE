import { NextRequest, NextResponse } from "next/server";
import {
  attachCustomerSessionCookie,
  buildUserProfileFromContext,
  createCustomerSessionToken,
  fetchAccountSummary,
  getVerifiedGoogleUser,
  isAccountBlocked,
  resolveCustomerAccountViaRpc,
  resolveVerifiedCustomerContext,
} from "@/lib/customerAuth";
import {
  checkAndConsumeTelegramChallenge,
  createTelegramAuthChallenge,
} from "@/lib/telegramAuthChallenge";
import { isTelegramUserRegistered } from "@/lib/telegramServer";
import { hasIdentityLinkingSchema } from "@/lib/monetization/db";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  try {
    const body = await req.json().catch(() => ({}));
    let requestedPurpose: "link_telegram_to_google" | "telegram_login" =
      body?.purpose === "link_telegram_to_google" ? "link_telegram_to_google" : "telegram_login";

    // Linking needs the Phase 2 schema (mon_link_customer_identity). Without it the bot
    // could only fail the link, leaving a Google user unable to confirm Telegram and
    // therefore unable to post. Fall back to a plain Telegram login: the user gets a
    // Telegram-verified session; the accounts are NOT linked (reported via link_unavailable).
    let linkUnavailable = false;
    if (requestedPurpose === "link_telegram_to_google" && !(await hasIdentityLinkingSchema())) {
      requestedPurpose = "telegram_login";
      linkUnavailable = true;
    }

    let initiatorAccountId: string | null = null;
    let initiatorGoogleUid: string | null = null;

    if (requestedPurpose === "link_telegram_to_google") {
      const googleUser = await getVerifiedGoogleUser(req);
      if (!googleUser) {
        return NextResponse.json(
          { error: "Google hisobiga kirilgan bo‘lishi kerak" },
          { status: 401 }
        );
      }
      const ctx = await resolveVerifiedCustomerContext(req);
      if (ctx?.isBlocked) {
        return NextResponse.json({ error: "ACCOUNT_DISABLED" }, { status: 403 });
      }
      initiatorGoogleUid = googleUser.id;
      initiatorAccountId =
        ctx?.accountId ||
        (
          await resolveCustomerAccountViaRpc({
            provider: "google",
            subject: googleUser.id,
            email: googleUser.email,
            displayName: googleUser.fullName,
          })
        )?.accountId ||
        null;

      if (!initiatorAccountId) {
        return NextResponse.json(
          {
            error: "CUSTOMER_ACCOUNTS_NOT_READY",
            message: "Hisob bog‘lash tizimi hali faollashtirilmagan.",
          },
          { status: 503 }
        );
      }
    }

    const challenge = await createTelegramAuthChallenge({
      purpose: requestedPurpose,
      initiatorAccountId,
      initiatorGoogleUid,
    });

    return NextResponse.json({
      success: true,
      purpose: requestedPurpose,
      link_unavailable: linkUnavailable,
      challengeId: challenge.challengeId,
      pollSecret: challenge.pollSecret,
      deepLink: challenge.deepLink,
      expiresAt: challenge.expiresAt,
    });
  } catch (err: any) {
    console.error("[Telegram Challenge POST] Exception:", err);
    return NextResponse.json({ error: "Failed to create Telegram login challenge" }, { status: 500 });
  }
}

export async function GET(req: NextRequest) {
  try {
    const challengeId = req.nextUrl.searchParams.get("id") || "";
    const pollSecret =
      req.headers.get("x-challenge-secret") || req.nextUrl.searchParams.get("secret") || "";

    if (!challengeId || !pollSecret) {
      return NextResponse.json({ error: "Missing challenge credentials" }, { status: 400 });
    }

    const result = await checkAndConsumeTelegramChallenge(challengeId, pollSecret);
    if (result.status === "not_found") {
      return NextResponse.json({ status: "not_found" }, { status: 404 });
    }
    if (result.status === "expired") {
      return NextResponse.json({ status: "expired" }, { status: 410 });
    }
    if (result.status === "blocked") {
      return NextResponse.json({ status: "blocked", error: "ACCOUNT_DISABLED" }, { status: 403 });
    }
    if (result.status === "pending") {
      return NextResponse.json({ status: "pending", purpose: result.purpose });
    }

    // Challenge verified & consumed: resolve Telegram profile + mint HttpOnly session cookie
    const tgUserId = result.tgUserId!;
    const reg = await isTelegramUserRegistered(tgUserId);
    const sub = reg.user;
    if (!reg.is_registered || !sub?.phone || isAccountBlocked((sub as any)?.status)) {
      return NextResponse.json({ status: "blocked", error: "ACCOUNT_DISABLED" }, { status: 403 });
    }

    const fullName =
      [sub.first_name, sub.last_name].filter(Boolean).join(" ") ||
      sub.username ||
      "Telegram User";

    const canonicalAccountId =
      result.accountId ||
      (
        await resolveCustomerAccountViaRpc({
          provider: "telegram",
          subject: String(tgUserId),
          phoneE164: sub.phone,
          phoneVerified: true,
          telegramUsername: sub.username || null,
          displayName: fullName,
        })
      )?.accountId ||
      `tg_${tgUserId}`;

    const summary =
      canonicalAccountId && !canonicalAccountId.startsWith("tg_")
        ? await fetchAccountSummary(canonicalAccountId)
        : null;

    if (isAccountBlocked(summary?.status)) {
      return NextResponse.json({ status: "blocked", error: "ACCOUNT_DISABLED" }, { status: 403 });
    }

    const sessionToken = createCustomerSessionToken({
      accountId: canonicalAccountId,
      provider: "telegram",
      tgUserId,
      googleUid: summary?.googleUid,
    });

    const userProfile = buildUserProfileFromContext({
      accountId: canonicalAccountId.startsWith("tg_") ? null : canonicalAccountId,
      authUserId: summary?.googleUid || `tg_${tgUserId}`,
      primarySource: "telegram",
      status: "active",
      isBlocked: false,
      telegramVerified: true,
      googleLinked: Boolean(summary?.googleLinked || result.purpose === "link_telegram_to_google"),
      telegramUserId: tgUserId,
      telegramUsername: sub.username || null,
      email: summary?.email || (sub.username ? `@${sub.username}` : `tg_${tgUserId}@angrenestate.uz`),
      phone: summary?.phone || sub.phone,
      fullName: summary?.displayName || fullName,
    });

    const res = NextResponse.json({
      status: "completed",
      success: true,
      purpose: result.purpose,
      user: userProfile,
    });
    attachCustomerSessionCookie(res, sessionToken);
    return res;
  } catch (err: any) {
    console.error("[Telegram Challenge GET] Exception:", err);
    return NextResponse.json({ error: "Failed to poll challenge" }, { status: 500 });
  }
}
