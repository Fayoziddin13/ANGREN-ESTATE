import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { createServerClient, type CookieOptions } from "@supabase/ssr";
import { supabaseAdmin } from "@/lib/supabaseServer";
import {
  attachCustomerSessionCookie,
  createCustomerSessionToken,
  CUSTOMER_COOKIE_NAME,
  isAccountBlocked,
  resolveCustomerAccountViaRpc,
  verifyCustomerSessionToken,
} from "@/lib/customerAuth";
import { isTelegramUserRegistered } from "@/lib/telegramServer";
import { isMissingSchemaError } from "@/lib/monetization/db";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const rawNext = searchParams.get("next") ?? "/";
  const isSafeNext = typeof rawNext === "string" && rawNext.startsWith("/") && !rawNext.startsWith("//") && !rawNext.includes("://");
  const safeNext = isSafeNext ? rawNext : "/";
  const error = searchParams.get("error");
  const error_description = searchParams.get("error_description");

  if (error) {
    console.error("[Auth Callback] OAuth error:", error, error_description);
    return NextResponse.redirect(
      `${origin}/?auth_error=${encodeURIComponent(error_description || error)}`
    );
  }

  if (code) {
    const cookieStore = cookies();
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL || "",
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || "",
      {
        cookies: {
          get(name: string) {
            return cookieStore.get(name)?.value;
          },
          set(name: string, value: string, options: CookieOptions) {
            try {
              cookieStore.set({ name, value, ...options });
            } catch (err) {
              // Server component cookie set guard
            }
          },
          remove(name: string, options: CookieOptions) {
            try {
              cookieStore.delete({ name, ...options });
            } catch (err) {
              // Server component cookie remove guard
            }
          },
        },
      }
    );

    const { data, error: exchangeError } = await supabase.auth.exchangeCodeForSession(code);

    if (exchangeError) {
      console.error("[Auth Callback] exchangeCodeForSession error:", exchangeError.message);
      return NextResponse.redirect(
        `${origin}/?auth_error=${encodeURIComponent(exchangeError.message)}`
      );
    }

    let linkedCookieToken: string | null = null;
    let postAuthRedirect = safeNext;

    if (data?.user) {
      try {
        const u = data.user;
        const fullName =
          u.user_metadata?.full_name ||
          u.user_metadata?.name ||
          (u.email ? u.email.split("@")[0] : "Foydalanuvchi");
        const avatarUrl = u.user_metadata?.avatar_url || u.user_metadata?.picture || null;

        // Idempotent Profile Creation / Sync (Preserving existing role & status)
        const { data: existingProfile } = await supabaseAdmin
          .from("profiles")
          .select("id, role")
          .eq("id", u.id)
          .maybeSingle();

        if (existingProfile) {
          // Update core columns non-destructively (avoids relying on missing extra columns pre-migration)
          const { error: updateError } = await supabaseAdmin
            .from("profiles")
            .update({
              full_name: fullName,
              avatar_url: avatarUrl,
              updated_at: new Date().toISOString(),
            })
            .eq("id", u.id);

          if (updateError) {
            console.warn("[Auth Callback] Profile update warning:", updateError.message);
          }
        } else {
          // Insert new user profile with safe defaults
          const { error: insertError } = await supabaseAdmin
            .from("profiles")
            .insert({
              id: u.id,
              email: u.email || "",
              full_name: fullName,
              avatar_url: avatarUrl,
              role: "user",
              created_at: new Date().toISOString(),
              updated_at: new Date().toISOString(),
            });

          if (insertError) {
            console.warn("[Auth Callback] Profile insert warning:", insertError.message);
          }
        }

        const linkUrl = new URL(safeNext, origin);
        const wantsGoogleLink = linkUrl.searchParams.get("link_google") === "1";
        const tgCookie = verifyCustomerSessionToken(
          cookieStore.get(CUSTOMER_COOKIE_NAME)?.value
        );

        if (wantsGoogleLink && tgCookie?.tgUserId) {
          linkUrl.searchParams.delete("link_google");
          const cleanedPath = `${linkUrl.pathname}${linkUrl.search}${linkUrl.hash}`;
          const sep = cleanedPath.includes("?") ? "&" : "?";

          const reg = await isTelegramUserRegistered(tgCookie.tgUserId);
          if (!reg.is_registered || !reg.user?.phone) {
            await supabase.auth.signOut().catch(() => {});
            return NextResponse.redirect(`${origin}${cleanedPath}${sep}auth_error=TELEGRAM_PHONE_REQUIRED`);
          }
          if (isAccountBlocked((reg.user as any)?.status)) {
            await supabase.auth.signOut().catch(() => {});
            return NextResponse.redirect(`${origin}${cleanedPath}${sep}auth_error=ACCOUNT_DISABLED`);
          }

          const tgDisplayName =
            [reg.user.first_name, reg.user.last_name].filter(Boolean).join(" ") ||
            fullName ||
            null;
          const tgResolved = await resolveCustomerAccountViaRpc({
            provider: "telegram",
            subject: String(tgCookie.tgUserId),
            phoneE164: reg.user.phone,
            phoneVerified: true,
            telegramUsername: reg.user.username || null,
            displayName: tgDisplayName,
          });

          if (!tgResolved?.accountId) {
            await supabase.auth.signOut().catch(() => {});
            return NextResponse.redirect(`${origin}${cleanedPath}${sep}auth_error=CUSTOMER_ACCOUNTS_NOT_READY`);
          }
          if (tgResolved.status === "blocked") {
            await supabase.auth.signOut().catch(() => {});
            return NextResponse.redirect(`${origin}${cleanedPath}${sep}auth_error=ACCOUNT_DISABLED`);
          }

          const { error: linkErr } = await supabaseAdmin.rpc("mon_link_customer_identity", {
            p_account_id: tgResolved.accountId,
            p_provider: "google",
            p_subject: u.id,
            p_email: u.email || null,
            p_phone_e164: null,
            p_phone_verified: false,
            p_telegram_username: null,
            p_actor_id: `google:${u.id}`,
          });

          if (linkErr) {
            const msg = String(linkErr.message || "");
            const code = msg.includes("identity_already_linked_other_account")
              ? "IDENTITY_CONFLICT"
              : msg.includes("account_blocked")
              ? "ACCOUNT_DISABLED"
              : isMissingSchemaError(linkErr)
              ? "CUSTOMER_ACCOUNTS_NOT_READY"
              : "LINK_FAILED";
            await supabase.auth.signOut().catch(() => {});
            return NextResponse.redirect(`${origin}${cleanedPath}${sep}auth_error=${encodeURIComponent(code)}`);
          }

          linkedCookieToken = createCustomerSessionToken({
            accountId: tgResolved.accountId,
            provider: "telegram",
            tgUserId: tgCookie.tgUserId,
            googleUid: u.id,
          });
          postAuthRedirect = `${cleanedPath}${sep}linked=google`;
        } else {
          // Sync canonical customer_accounts entry for Google identity
          await resolveCustomerAccountViaRpc({
            provider: "google",
            subject: u.id,
            email: u.email || null,
            displayName: fullName,
          });
        }
      } catch (profileErr) {
        console.warn("[Auth Callback] Profile upsert exception:", profileErr);
      }
    }

    // Redirect to originating / requested page with strict open redirect guard
    const response = NextResponse.redirect(`${origin}${postAuthRedirect}`);
    if (linkedCookieToken) {
      attachCustomerSessionCookie(response, linkedCookieToken);
    }
    return response;
  }

  return NextResponse.redirect(`${origin}${safeNext}`);
}
