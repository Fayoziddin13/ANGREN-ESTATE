import fs from "fs";
import path from "path";
import { describe, it, expect, vi } from "vitest";
import { devToolsAllowed, mockPaymentsAllowed } from "@/lib/env/safety";
import { signMockCheckout, verifyMockSignature, getPaymentProvider } from "@/lib/monetization/payments";
import { sniffImage, isOwnPhotoPath } from "@/lib/monetization/uploads";
import { normalizeE164 } from "@/lib/monetization/customer";
import { validateSubmissionInput } from "@/lib/monetization/submissions";
import { validateSettingsPatch } from "@/lib/monetization/settings";
import { validateBoostInput } from "@/lib/monetization/boosts";
import { fromDbError, MonetizationError } from "@/lib/monetization/errors";

const TEST_URL = "https://lesaumhlzjagrcfvjqqf.supabase.co";
const PROD_URL = "https://gemozzkmoogjxtdwvepz.supabase.co";
const ACC = "0fab0acb-329b-4902-ac5c-8f5299d198a6";
const PHOTO = `${ACC}/11111111-2222-4333-8444-555555555555.jpg`;

describe("dev tools guard (test login, mock page)", () => {
  const ok = { NODE_ENV: "development", NEXT_PUBLIC_SUPABASE_URL: TEST_URL };
  it("allowed locally against the test project", () => expect(devToolsAllowed(ok).allowed).toBe(true));
  it("refused on Vercel", () => expect(devToolsAllowed({ ...ok, VERCEL: "1" }).allowed).toBe(false));
  it("refused in production builds", () => expect(devToolsAllowed({ ...ok, NODE_ENV: "production" }).allowed).toBe(false));
  it("refused against production", () => expect(devToolsAllowed({ ...ok, NEXT_PUBLIC_SUPABASE_URL: PROD_URL }).allowed).toBe(false));
});

describe("mock payment signature", () => {
  it("accepts the server-signed amount only", () => {
    const sig = signMockCheckout("order-1", 45000);
    expect(verifyMockSignature("order-1", 45000, sig)).toBe(true);
    expect(verifyMockSignature("order-1", 1000, sig)).toBe(false); // tampered amount
    expect(verifyMockSignature("order-2", 45000, sig)).toBe(false); // other order
    expect(verifyMockSignature("order-1", 45000, "00".repeat(32))).toBe(false); // forged
    expect(verifyMockSignature("order-1", 45000, undefined)).toBe(false);
  });
  it("a payment provider exists only where the Mock is allowed", () => {
    expect(Boolean(getPaymentProvider())).toBe(mockPaymentsAllowed().allowed);
    const saved = { VERCEL: process.env.VERCEL };
    process.env.VERCEL = "1";
    expect(getPaymentProvider()).toBeNull(); // Vercel (production / preview): never the Mock
    if (saved.VERCEL === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = saved.VERCEL;
  });
});

describe("photo checks", () => {
  it("detects real image bytes, not the file name", () => {
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.ext).toBe("jpg");
    expect(sniffImage(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.ext).toBe("png");
    expect(sniffImage(new TextEncoder().encode("RIFF1234WEBPVP8 "))?.ext).toBe("webp");
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(sniffImage(new TextEncoder().encode("%PDF-1.7"))).toBeNull();
  });
  it("a customer can only reference photos in their own folder", () => {
    expect(isOwnPhotoPath(ACC, PHOTO)).toBe(true);
    expect(isOwnPhotoPath("99999999-0000-4000-8000-000000000000", PHOTO)).toBe(false);
    expect(isOwnPhotoPath(ACC, `${ACC}/../other/x.jpg`)).toBe(false);
  });
});

describe("phone normalisation", () => {
  it("normalises Uzbek numbers to E.164", () => {
    expect(normalizeE164("+998 90 123-45-67")).toBe("+998901234567");
    expect(normalizeE164("998901234567")).toBe("+998901234567");
    expect(normalizeE164("901234567")).toBe("+998901234567");
    expect(normalizeE164("+998")).toBeNull();
    expect(normalizeE164("abc")).toBeNull();
  });
});

describe("application validation", () => {
  const base = {
    deal_type: "sale", property_type: "apartment", location: "Angren 5", description: "3 xonali",
    contact_name: "Ali", contact_phone: "+998901234567", photos: [PHOTO], idempotency_key: "abcdefgh-123",
  };
  it("keeps only known fields; prices from the browser are ignored", () => {
    const v = validateSubmissionInput({ ...base, amount: 1, final_amount_uzs: 1, billing: "free", user_id: "x" }, ACC);
    expect(Object.keys(v.payload).sort()).toEqual(["area", "currency", "deal_type", "description", "location", "price", "property_type", "rooms", "latitude", "longitude", "plot", "floor", "total_floors"].sort());
    expect((v as any).billing).toBeUndefined();
  });
  it("rejects photos of another account and unknown types", () => {
    expect(() => validateSubmissionInput({ ...base, photos: ["someone/else.jpg"] }, ACC)).toThrow(MonetizationError);
    expect(() => validateSubmissionInput({ ...base, property_type: "castle" }, ACC)).toThrow(MonetizationError);
    expect(() => validateSubmissionInput({ ...base, contact_phone: "123" }, ACC)).toThrow(MonetizationError);
  });
  it("normalises the promo code (read separately; never part of the listing payload)", async () => {
    const { normalizePromoCode } = await import("@/lib/monetization/simplePricing");
    expect(normalizePromoCode(" check10 ")).toBe("CHECK10");
    expect(normalizePromoCode("")).toBeNull();
    expect(normalizePromoCode(undefined)).toBeNull();
    expect(() => normalizePromoCode("a'; drop")).toThrow(MonetizationError);
    expect(() => normalizePromoCode(123)).toThrow(MonetizationError);
    expect((validateSubmissionInput({ ...base, promo_code: "CHECK10" }, ACC) as any).promoCode).toBeUndefined();
  });
});

describe("admin settings and sticker input", () => {
  it("validates types and ranges", () => {
    expect(validateSettingsPatch({ enabled: true, free_listing_limit: 2 })).toEqual({ enabled: true, free_listing_limit: 2 });
    expect(() => validateSettingsPatch({ enabled: "yes" })).toThrow(MonetizationError);
    expect(() => validateSettingsPatch({ order_ttl_minutes: 1 })).toThrow(MonetizationError);
    expect(() => validateSettingsPatch({ unknown: 1 })).toThrow(MonetizationError);
  });
  it("sticker request needs a known sticker and a sane duration", () => {
    expect(validateBoostInput({ property_id: "prop-1", sticker_type: "top", duration_days: 7 }).days).toBe(7);
    expect(() => validateBoostInput({ property_id: "prop-1", sticker_type: "vip", duration_days: 7 })).toThrow();
    expect(() => validateBoostInput({ property_id: "prop-1", sticker_type: "top", duration_days: 0 })).toThrow();
  });
});

describe("database errors", () => {
  it("maps MON:* to business errors and hides the rest", () => {
    expect(fromDbError({ message: "MON:account_blocked" }).code).toBe("account_blocked");
    expect(fromDbError({ message: "MON:account_blocked" }).status).toBe(403);
    expect(fromDbError({ message: "relation does not exist" }).code).toBe("internal");
  });
});

describe("manual card payment (server)", () => {
  it("receipt type comes from the bytes, not the name", async () => {
    const { sniffReceipt, formatCardNumber } = await import("@/lib/monetization/manualPayments");
    expect(sniffReceipt(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]))?.mime).toBe("image/jpeg");
    expect(sniffReceipt(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))?.ext).toBe("png");
    expect(sniffReceipt(new TextEncoder().encode("%PDF-1.4"))?.mime).toBe("application/pdf");
    expect(sniffReceipt(new TextEncoder().encode("<html><script>"))).toBeNull();
    expect(sniffReceipt(new TextEncoder().encode("RIFF1234WEBPVP8 "))).toBeNull(); // webp is not a receipt type
    expect(formatCardNumber("0000111122223333")).toBe("0000 1111 2222 3333");
  });

  it("the admin sees only the last four digits of the order's card snapshot", async () => {
    const { maskPaymentSnapshot } = await import("@/lib/monetization/manualPayments");
    const masked = maskPaymentSnapshot({
      card_number: "8600111122223333", holder_name: "QA", bank_name: "Bank", captured_at: "2026-12-06T00:00:00Z", payment_method_id: "x",
    });
    expect(masked).toEqual({ last4: "3333", holder_name: "QA", bank_name: "Bank", captured_at: "2026-12-06T00:00:00Z" });
    expect(JSON.stringify(masked)).not.toContain("8600111122223333");
    expect(maskPaymentSnapshot(null)).toBeNull(); // orders created before simple pricing
    expect(maskPaymentSnapshot({})).toBeNull();
  });

  it("Standard / Premium settings are no longer accepted; referral settings are validated", () => {
    expect(() => validateSettingsPatch({ premium_features: ["Premium belgisi"] })).toThrow(MonetizationError);
    expect(validateSettingsPatch({ order_ttl_minutes: 2880 })).toEqual({ order_ttl_minutes: 2880 });
    expect(validateSettingsPatch({ referral_enabled: true, referral_reward_uzs: 10000, referral_qualify: "paid_listing" })).toEqual({
      referral_enabled: true,
      referral_reward_uzs: 10000,
      referral_qualify: "paid_listing",
    });
    expect(() => validateSettingsPatch({ referral_qualify: "registered" })).toThrow(MonetizationError);
    // Owner model 2026-12-07: a referral counts when the person registers through the link.
    expect(validateSettingsPatch({ referral_qualify: "registration" })).toEqual({ referral_qualify: "registration" });
    expect(() => validateSettingsPatch({ referral_reward_uzs: -1 })).toThrow(MonetizationError);
    expect(() => validateSettingsPatch({ referral_attach_window_days: 0 })).toThrow(MonetizationError);
    expect(() => validateSettingsPatch({ promo_codes_enabled: "yes" })).toThrow(MonetizationError);
    expect(validateSettingsPatch({ free_listing_limit: 0 })).toEqual({ free_listing_limit: 0 });
    expect(() => validateSettingsPatch({ free_listing_limit: 11 })).toThrow(MonetizationError);
  });

  it("no listing tier is read from the browser any more", () => {
    const base = {
      deal_type: "sale", property_type: "apartment", location: "Angren 5", description: "3 xonali",
      contact_name: "Ali", contact_phone: "+998901234567", photos: [],
    };
    expect((validateSubmissionInput({ ...base, listing_tier: "premium" }, ACC) as any).listingTier).toBeUndefined();
  });
});

describe("phase 2 revenue, order formatting & error codes", () => {
  it("computeRevenueStats handles REFUNDED orders without double-subtracting refunds", async () => {
    const { computeRevenueStats } = await import("@/lib/monetization/admin");
    const now = Date.now();
    const iso = new Date(now - 1000).toISOString();
    const stats = computeRevenueStats(
      [
        { id: "o1", service: "listing", status: "PAID", final_amount_uzs: 120000, paid_at: iso },
        { id: "o2", service: "bundle", status: "REFUNDED", final_amount_uzs: 50000, paid_at: iso },
      ],
      [{ order_id: "o2", amount_uzs: 50000, status: "MANUAL_CONFIRMED", completed_at: iso }],
      now
    );
    expect(stats.all_time.gross).toBe(170000);
    expect(stats.all_time.refunded).toBe(50000);
    expect(stats.all_time.net).toBe(120000);
    expect(stats.by_service.listing).toBe(120000);
  });

  it("formatOrderSummary formats bundle, upgrade_boost, renewal, repost, listing, and sticker", async () => {
    const { formatOrderSummary } = await import("@/lib/monetization/client");
    // Old orders keep working but show no tier name (Standard / Premium were removed).
    expect(formatOrderSummary({ service: "listing", plan_snapshot: { listing_tier: "premium" } }, "uz")).toBe("E’lon");
    expect(
      formatOrderSummary(
        { service: "listing", plan_snapshot: { base_code: "next_listing", stickers: [{ code: "top", label_uz: "TOP", label_ru: "TOP" }], promo: { code: "YANGI10" } } },
        "uz"
      )
    ).toBe("E’lon + TOP · promokod YANGI10");
    expect(
      formatOrderSummary(
        {
          service: "bundle",
          order_kind: "upgrade_boost",
          plan_snapshot: { addons: [{ sticker_type: "narxi_tushirildi", duration_days: 7 }] },
        },
        "uz"
      )
    ).toContain("Narxi tushirildi 7 kun");
    expect(
      formatOrderSummary(
        {
          service: "renewal",
          plan_snapshot: { listing_tier: "standard", addons: [{ sticker_type: "top", duration_days: 3 }] },
        },
        "ru"
      )
    ).toContain("Продление");
  });

  it("maps Phase 2 anti-fake price drop & Telegram gate MON:* errors cleanly", () => {
    expect(fromDbError({ message: "MON:SUSPICIOUS_FAKE_PRICE_DROP" }).status).toBe(400);
    expect(fromDbError({ message: "MON:PRICE_NOT_LOWER" }).status).toBe(400);
    expect(fromDbError({ message: "MON:CURRENCY_MATCH_ERR" }).status).toBe(400);
    expect(fromDbError({ message: "MON:duplicate_sticker" }).status).toBe(400);
    expect(fromDbError({ message: "MON:submission_required" }).status).toBe(400);
    expect(fromDbError({ message: "MON:telegram_registration_required" }).status).toBe(403);
  });

  it("Phase 2 SQL migrations preserve strict safety invariants (search_path, service_role-only RPCs, no destructive DDL)", () => {
    const migDir = path.resolve(__dirname, "../../supabase/migrations");
    const phase2Files = [
      "20261129120000_phase2_security_auth_favorites.sql",
      "20261129121000_phase2_monetization_schema_fixes.sql",
      "20261129122000_phase2_monetization_rpcs.sql",
    ];
    for (const file of phase2Files) {
      const sql = fs.readFileSync(path.join(migDir, file), "utf8");
      expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
      expect(sql).not.toMatch(/\bTRUNCATE\b/i);
      expect(sql).not.toMatch(/current_setting\([^)]+\)::jsonb/i);
    }

    const rpcsSql = fs.readFileSync(path.join(migDir, phase2Files[2]), "utf8");
    expect(rpcsSql).not.toMatch(/\bSECURITY\s+DEFINER\b/i);
    expect(rpcsSql).toContain("SET search_path = ''");
    expect(rpcsSql).toContain("FROM PUBLIC, anon, authenticated");
    expect(rpcsSql).toContain("TO service_role");

    const schemaSql = fs.readFileSync(path.join(migDir, phase2Files[1]), "utf8");
    expect(schemaSql).toMatch(/duration_days\s+<>\s+1/);
    expect(schemaSql).toContain("'narxi_tushirildi'");

    // Profile guard: a SECURITY DEFINER trigger sees current_user = owner (postgres), so its
    // role/status check never fired. It must run as the caller, and authenticated users may
    // only UPDATE their display columns.
    const authSql = fs.readFileSync(path.join(migDir, phase2Files[0]), "utf8");
    const guardFn = authSql.slice(
      authSql.indexOf("CREATE OR REPLACE FUNCTION public.protect_profile_fields_update()"),
      authSql.indexOf("REVOKE EXECUTE ON FUNCTION public.protect_profile_fields_update()")
    );
    expect(guardFn).toContain("SECURITY INVOKER");
    expect(guardFn).not.toMatch(/SECURITY\s+DEFINER/i);
    expect(authSql).not.toMatch(/GRANT\s+[^;]*\bUPDATE\b\s+ON\s+public\.profiles\s+TO\s+authenticated/i);
    expect(authSql).toMatch(/GRANT UPDATE \(full_name, avatar_url\) ON public\.profiles TO authenticated/);
  });

  it("Phase 2 bundle refunds are per line: one rejected sticker never refunds or revokes the others", () => {
    const sql = fs.readFileSync(
      path.resolve(__dirname, "../../supabase/migrations/20261204120000_phase2_bundle_line_refunds.sql"),
      "utf8"
    ).replace(/\r\n/g, "\n"); // Windows checkouts use CRLF
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bSECURITY\s+DEFINER\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    // one active refund per line (and one per whole order) instead of one per order
    expect(sql).toContain("uq_refunds_active_line");
    expect(sql).toContain("uq_refunds_active_whole_order");
    // every function is service_role-only with an empty search_path
    const fnCount = (sql.match(/CREATE OR REPLACE FUNCTION/g) || []).length;
    expect((sql.match(/SET search_path = ''/g) || []).length).toBe(fnCount);
    expect((sql.match(/TO service_role;/g) || []).length).toBe(fnCount);
    // rejection / cancellation of a bundle sticker goes through the line refund
    const moderate = sql.slice(sql.indexOf("FUNCTION public.mon_moderate_boost"), sql.indexOf("FUNCTION public.mon_cancel_boost"));
    expect(moderate).toContain("mon_request_item_refund(v_item_id");
    const cancel = sql.slice(sql.indexOf("FUNCTION public.mon_cancel_boost"));
    expect(cancel).toContain("mon_request_item_refund(v_item_id");
    // the line share uses what was actually paid; the last open line takes the remainder
    expect(sql).toContain("(v_item.line_total_uzs * v_order.final_amount_uzs) / v_order.base_amount_uzs");
    expect(sql).toContain("IF v_open_other = 0 THEN\n    v_amount := v_remaining;");
    // the order is REFUNDED only when completed refunds cover the paid amount
    const settle = sql.slice(sql.indexOf("FUNCTION public.mon_settle_refund"), sql.indexOf("FUNCTION public.mon_moderate_boost"));
    expect(settle).toContain("IF v_done >= v_final THEN");
    expect(settle).toContain("AND sticker_type = v_item.sticker_type");
  });

  it("owner property DELETE route enforces Telegram verification, ownership, and archives safely", () => {
    const routeSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/app/api/listings/properties/[id]/route.ts"),
      "utf8"
    );
    expect(routeSrc).toContain("export async function DELETE");
    expect(routeSrc).toContain("requireTelegramVerified: true");
    expect(routeSrc).toContain('throw new MonetizationError("not_owner")');
    expect(routeSrc).toContain('status: "archived"');
    expect(routeSrc).toContain("property_archived");

    const authModalSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/components/auth/AuthModal.tsx"),
      "utf8"
    );
    expect(authModalSrc).toContain('fetch("/api/auth/link"');
    expect(authModalSrc).toContain("user && !user.telegram_verified");
    expect(authModalSrc).toContain("link_google");
  });

  it("mapRowToProperty shows no Premium badge (tier removed) and validates sticker expiry", async () => {
    const { mapRowToProperty, sanitizePublicProperty } = await import("@/lib/properties");
    const { getBadgeLabel } = await import("@/lib/propertyFormatters");
    const future = new Date(Date.now() + 7 * 86400_000).toISOString();
    const past = new Date(Date.now() - 86400_000).toISOString();

    const mapped = mapRowToProperty({
      id: "prop-unit-1",
      status: "published",
      title_uz: "Kvartira",
      title_ru: "Квартира",
      price: 642_500_000,
      price_uzs: 642_500_000,
      price_usd: 50_000,
      currency: "USD",
      tariff_tier: "premium",
      published_until: future,
      top_until: past,
      price_drop_until: future,
      owner_phone: "+998901234567",
      owner_phone_visible: false,
      created_at: past,
      published_at: past,
    });

    expect(mapped.badges).not.toContain("premium");
    expect(mapped.badges).toContain("narxi_tushirildi");
    expect(mapped.badges).not.toContain("top");
    expect(getBadgeLabel("narxi_tushirildi", "uz")).toBe("Narxi tushirildi");

    const sanitized = sanitizePublicProperty(mapped);
    expect(sanitized.owner_phone).toBeUndefined();
  });

  it("customer session tokens preserve linked Telegram + Google IDs and reject tampering", async () => {
    const { createCustomerSessionToken, verifyCustomerSessionToken } = await import("@/lib/customerAuth");
    const token = createCustomerSessionToken({
      accountId: ACC,
      provider: "telegram",
      tgUserId: 123456789,
      googleUid: "99999999-1111-4222-8333-444444444444",
    });
    const decoded = verifyCustomerSessionToken(token);
    expect(decoded).not.toBeNull();
    expect(decoded?.accountId).toBe(ACC);
    expect(decoded?.tgUserId).toBe(123456789);
    expect(decoded?.googleUid).toBe("99999999-1111-4222-8333-444444444444");

    const [body, sig] = token.split(".");
    const tampered = `${body}.${sig.slice(0, -1)}${sig.endsWith("A") ? "B" : "A"}`;
    expect(verifyCustomerSessionToken(tampered)).toBeNull();
  });

  it("Phase 2 USD price drop, auth linking & Mini App fixes stay intact", () => {
    const schemaSql = fs.readFileSync(
      path.resolve(__dirname, "../../supabase/migrations/20261129121000_phase2_monetization_schema_fixes.sql"),
      "utf8"
    );
    const triggerBody = schemaSql.slice(schemaSql.indexOf("trg_properties_price_history()"));
    expect(triggerBody.indexOf("CASE WHEN v_cur = 'USD' THEN NULLIF(NEW.price_usd, 0)")).toBeLessThan(
      triggerBody.indexOf("NULLIF(NEW.price, 0)")
    );

    const rpcsSql = fs.readFileSync(
      path.resolve(__dirname, "../../supabase/migrations/20261129122000_phase2_monetization_rpcs.sql"),
      "utf8"
    );
    const dropFn = rpcsSql.slice(rpcsSql.indexOf("mon_validate_price_drop("));
    expect(dropFn.indexOf("CASE WHEN v_cur = 'USD' THEN NULLIF(v_prop.price_usd, 0)")).toBeLessThan(
      dropFn.indexOf("NULLIF(v_prop.price, 0)")
    );
    expect(rpcsSql).toContain("SET price = CASE WHEN v_cur = 'UZS' THEN v_drop_price ELSE round(v_drop_price * 12850) END");

    const callbackSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/app/auth/callback/route.ts"),
      "utf8"
    );
    expect(callbackSrc).toContain("mon_link_customer_identity");
    expect(callbackSrc).toContain("IDENTITY_CONFLICT");

    const challengeSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/app/api/auth/telegram/challenge/route.ts"),
      "utf8"
    );
    expect(challengeSrc).toContain("CUSTOMER_ACCOUNTS_NOT_READY");
    expect(challengeSrc).toContain("fetchAccountSummary");

    const guardSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/components/telegram/TelegramMiniAppGuard.tsx"),
      "utf8"
    );
    expect(guardSrc).toContain("handleTelegramWebSession");
    expect(guardSrc).not.toContain("handleTelegramLogin(initData)");
    expect(guardSrc).toContain("Hisob bloklangan");

    const kabinetSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/app/kabinet/page.tsx"),
      "utf8"
    );
    expect(kabinetSrc).toContain("property.price_usd");

    const ownerPatchSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/app/api/listings/properties/[id]/route.ts"),
      "utf8"
    );
    expect(ownerPatchSrc).toContain("patch.price = priceUzs");

    expect(
      fs.existsSync(path.resolve(__dirname, "../../public/maplibre/maplibre-gl-worker.mjs"))
    ).toBe(true);
    expect(
      fs.existsSync(path.resolve(__dirname, "../../public/maplibre/maplibre-gl-shared.mjs"))
    ).toBe(true);
    const analyticsSrc = fs.readFileSync(
      path.resolve(__dirname, "../../src/app/api/analytics/route.ts"),
      "utf8"
    );
    expect(analyticsSrc).toContain("isSupabaseConfigured");
  });

  it("validateTelegramInitData verifies Telegram WebAppData HMAC-SHA256 signatures and rejects tampering/expired sessions", async () => {
    const crypto = await import("crypto");
    const { validateTelegramInitData } = await import("@/lib/telegramServer");
    const botToken = "999999999:TEST_TELEGRAM_BOT_TOKEN_FOR_UNIT_TEST";

    const sign = (paramsObj: Record<string, string>) => {
      const sp = new URLSearchParams(paramsObj);
      const pairs: string[] = [];
      sp.forEach((v, k) => pairs.push(`${k}=${v}`));
      pairs.sort();
      const secretKey = crypto.createHmac("sha256", "WebAppData").update(botToken).digest();
      const hash = crypto.createHmac("sha256", secretKey).update(pairs.join("\n")).digest("hex");
      sp.set("hash", hash);
      return sp.toString();
    };

    const nowSec = Math.floor(Date.now() / 1000);
    const validInit = sign({
      auth_date: String(nowSec),
      query_id: "AAEAAAE",
      user: JSON.stringify({ id: 777001, first_name: "Ali", username: "ali_angren" }),
    });
    const ok = validateTelegramInitData(validInit, botToken);
    expect(ok.valid).toBe(true);
    expect(ok.user?.id).toBe(777001);
    expect(ok.user?.username).toBe("ali_angren");

    const tampered = validInit.replace("777001", "777002");
    expect(validateTelegramInitData(tampered, botToken).valid).toBe(false);

    const staleInit = sign({
      auth_date: String(nowSec - 90000),
      user: JSON.stringify({ id: 777001, first_name: "Ali" }),
    });
    expect(validateTelegramInitData(staleInit, botToken).valid).toBe(false);

    const missingAuthDate = sign({
      user: JSON.stringify({ id: 777001, first_name: "Ali" }),
    });
    expect(validateTelegramInitData(missingAuthDate, botToken).valid).toBe(false);
  });

  it("maps missing Phase 2 DB schema errors to 503 phase2_required and falls back safely for /kabinet and orders", async () => {
    const { isMissingSchemaError, normalizeOrderCompat, ORDER_COLS_BASE, resetPhase2SchemaCache, hasPhase2MonetizationSchema } =
      await import("@/lib/monetization/db");
    const { getCustomerDashboard } = await import("@/lib/monetization/submissions");
    const { listPaymentOrders } = await import("@/lib/monetization/manualPayments");
    const { getPublicPriceList } = await import("@/lib/monetization/boosts");
    const { supabaseAdmin } = await import("@/lib/supabaseServer");

    expect(isMissingSchemaError({ code: "42703", message: "column payment_orders.order_kind does not exist" })).toBe(true);
    expect(isMissingSchemaError({ code: "42P01", message: 'relation "public.customer_auth_challenges" does not exist' })).toBe(true);
    expect(isMissingSchemaError({ code: "42883", message: "function public.mon_create_bundle_order does not exist" })).toBe(true);
    expect(isMissingSchemaError({ code: "PGRST204", message: "Could not find the 'order_kind' column in the schema cache" })).toBe(true);
    expect(fromDbError({ message: "relation does not exist" }).code).toBe("internal");
    expect(new MonetizationError("phase2_required").status).toBe(503);

    expect(ORDER_COLS_BASE).not.toContain("order_kind");
    expect(ORDER_COLS_BASE).not.toContain("parent_property_id");
    expect(ORDER_COLS_BASE).not.toContain("owner_phone_visible");
    expect(normalizeOrderCompat({ id: "o1", service: "listing" })).toEqual({
      id: "o1",
      service: "listing",
      order_kind: null,
      parent_property_id: null,
    });

    resetPhase2SchemaCache();
    const seenOrderSelects: string[] = [];
    const seenPropSelects: string[] = [];
    const makeChain = (table: string) => {
      let selectCols = "";
      const chain: any = {
        select(cols: string) {
          selectCols = cols;
          if (table === "payment_orders") seenOrderSelects.push(cols);
          if (table === "properties") seenPropSelects.push(cols);
          return chain;
        },
        eq() { return chain; },
        in() { return chain; },
        neq() { return chain; },
        order() { return chain; },
        limit() { return chain; },
        maybeSingle() { return Promise.resolve({ data: null, error: null }); },
        then(resolve: any, reject?: any) {
          if (selectCols.includes("order_kind") || selectCols.includes("owner_account_id") || selectCols.includes("daily_price_uzs")) {
            return Promise.resolve({
              data: null,
              error: { code: "42703", message: `column ${table} phase2 field does not exist` },
            }).then(resolve, reject);
          }
          if (table === "payment_orders") {
            return Promise.resolve({
              data: [
                {
                  id: "ord-1",
                  account_id: ACC,
                  service: "listing",
                  submission_id: "sub-1",
                  boost_id: null,
                  plan_snapshot: { listing_tier: "standard" },
                  base_amount_uzs: 20000,
                  discount_uzs: 0,
                  final_amount_uzs: 20000,
                  discount_source: null,
                  status: "PENDING",
                  status_reason: null,
                  provider: "manual_card",
                  expires_at: new Date(Date.now() + 3600_000).toISOString(),
                  paid_at: null,
                  reviewed_at: null,
                  reviewed_by: null,
                  created_at: new Date().toISOString(),
                  updated_at: new Date().toISOString(),
                },
              ],
              error: null,
            }).then(resolve, reject);
          }
          if (table === "pricing_plans") {
            return Promise.resolve({
              data: [
                { id: "p1", service: "listing", listing_tier: "standard", sticker_type: null, duration_days: null, price_uzs: 20000 },
                { id: "p2", service: "sticker", listing_tier: null, sticker_type: "top", duration_days: 7, price_uzs: 50000 },
                { id: "p3", service: "sticker", listing_tier: null, sticker_type: "narxi_tushirildi", duration_days: 7, price_uzs: 28000 },
              ],
              error: null,
            }).then(resolve, reject);
          }
          if (table === "listing_submissions") {
            return Promise.resolve({
              data: [{ id: "sub-1", property_id: "prop-1", photos: [] }],
              error: null,
            }).then(resolve, reject);
          }
          if (table === "properties") {
            return Promise.resolve({
              data: [{ id: "prop-1", status: "published", amenities: { owner_phone_visible: true } }],
              error: null,
            }).then(resolve, reject);
          }
          return Promise.resolve({ data: [], error: null }).then(resolve, reject);
        },
      };
      return chain;
    };

    const spy = vi.spyOn(supabaseAdmin, "from").mockImplementation((table: any) => makeChain(String(table)));
    try {
      expect(await hasPhase2MonetizationSchema()).toBe(false);
      const dash = await getCustomerDashboard({
        accountId: ACC,
        identityId: "id-1",
        status: "active",
        provider: "telegram",
        email: null,
        verifiedPhone: "+998901234567",
        telegramVerified: true,
        telegramUserId: 123,
      });
      expect(dash.orders).toHaveLength(1);
      expect(dash.orders[0].order_kind).toBeNull();
      expect(dash.orders[0].parent_property_id).toBeNull();
      expect(dash.properties).toHaveLength(1);
      expect(dash.properties[0].owner_phone_visible).toBe(true);
      expect(seenPropSelects.every((s) => !s.includes("owner_phone_visible"))).toBe(true);

      const adminOrders = await listPaymentOrders("waiting");
      expect(adminOrders).toHaveLength(1);
      expect(adminOrders[0].order_kind).toBeNull();

      const prices = await getPublicPriceList();
      expect(prices.listing).toBe(20000);
      expect(prices.stickers.some((s) => s.sticker_type === "narxi_tushirildi")).toBe(false);
      expect(seenOrderSelects.length).toBeGreaterThan(0);
    } finally {
      spy.mockRestore();
      resetPhase2SchemaCache();
    }
  });
});
