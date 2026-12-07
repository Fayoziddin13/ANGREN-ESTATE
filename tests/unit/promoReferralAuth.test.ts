import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";
import { normalizeReferralCode, referralLinks } from "@/lib/monetization/referrals";
import { normalizePromoCode, PROMO_CODE_RE } from "@/lib/monetization/simplePricing";
import { MonetizationError } from "@/lib/monetization/errors";

const root = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const MIGRATION = read("supabase/migrations/20261207120000_monetization_promo_referrals.sql");

describe("promo codes — browser input", () => {
  it("only a well-formed code is sent to the database", () => {
    expect(normalizePromoCode("  yangi10 ")).toBe("YANGI10");
    expect(normalizePromoCode(null)).toBeNull();
    expect(() => normalizePromoCode("ab")).toThrow(MonetizationError);
    expect(() => normalizePromoCode("x".repeat(33))).toThrow(MonetizationError);
    expect(PROMO_CODE_RE.test("SALE-2026_A")).toBe(true);
  });
});

describe("referrals — codes and links", () => {
  it("normalises shared codes (website ?ref= and bot ref_ prefix)", () => {
    expect(normalizeReferralCode("ab12cd34")).toBe("AB12CD34");
    expect(normalizeReferralCode("ref_AB12CD34")).toBe("AB12CD34");
    expect(normalizeReferralCode("AB")).toBeNull();
    expect(normalizeReferralCode("AB12CD34;drop")).toBeNull();
    expect(normalizeReferralCode(42)).toBeNull();
  });
  it("links point to the public site and the bot, never to localhost", () => {
    const l = referralLinks("AB12CD34");
    expect(l.web).toMatch(/^https:\/\/[^/]+\/\?ref=AB12CD34$/);
    expect(l.web).not.toContain("localhost");
    expect(l.telegram).toMatch(/^https:\/\/t\.me\/[A-Za-z0-9_]+\?start=ref_AB12CD34$/);
  });
});

describe("migration 20261207120000 — additive, transaction-safe", () => {
  it("never drops tables/columns or deletes business rows", () => {
    expect(MIGRATION).not.toMatch(/DROP\s+TABLE/i);
    expect(MIGRATION).not.toMatch(/DROP\s+COLUMN/i);
    expect(MIGRATION).not.toMatch(/TRUNCATE\s+public\./i);
    // The only DELETE removes a remembered bot referral code once it is attached.
    const deletes = MIGRATION.match(/DELETE\s+FROM\s+public\.(\w+)/gi) || [];
    expect(deletes.every((d) => /referral_pending_telegram/.test(d))).toBe(true);
  });
  it("does not replace the engine used by the code that is live before the migration", () => {
    expect(MIGRATION).not.toMatch(/FUNCTION\s+public\.mon_price_listing\s*\(/i);
    expect(MIGRATION).not.toMatch(/FUNCTION\s+public\.mon_submit_listing_simple\s*\(/i);
    expect(MIGRATION).toMatch(/FUNCTION public\.mon_price_listing_v2\(/);
    expect(MIGRATION).toMatch(/FUNCTION public\.mon_submit_listing_v2\(/);
  });
  it("locks the promo row while an application is created (no parallel limit bypass)", () => {
    expect(MIGRATION).toMatch(/FROM public\.promo_codes WHERE code = v_code FOR UPDATE/);
    expect(MIGRATION).toMatch(/uq_promo_redemptions_submission/);
    expect(MIGRATION).toMatch(/RAISE EXCEPTION 'MON:promo_%'/);
  });
  it("one reward per referral, append-only ledger, per-account balance lock", () => {
    expect(MIGRATION).toMatch(/referral_id\s+uuid NOT NULL UNIQUE/);
    expect(MIGRATION).toMatch(/referred_account_id\s+uuid NOT NULL UNIQUE/);
    expect(MIGRATION).toMatch(/uq_referral_ledger_reward_entry UNIQUE \(reward_id, entry_type\)/);
    expect(MIGRATION).toMatch(/trg_referral_ledger_append_only BEFORE UPDATE OR DELETE ON public\.referral_ledger/);
    expect(MIGRATION).toMatch(/pg_advisory_xact_lock\(hashtextextended\('referral_balance:'/);
    expect(MIGRATION).toMatch(/balance_after_uzs bigint NOT NULL CHECK \(balance_after_uzs >= 0\)/);
  });
  it("rewards only on the qualifying event, never on registration", () => {
    const attach = MIGRATION.slice(MIGRATION.indexOf("FUNCTION public.mon_referral_attach("), MIGRATION.indexOf("FUNCTION public.mon_referral_capture_telegram("));
    expect(attach).not.toMatch(/referral_rewards|referral_ledger/);
    expect(MIGRATION).toMatch(/IF NEW\.moderation_status = 'APPROVED' THEN[\s\S]*mon_referral_on_listing_approved/);
    for (const reason of ["self_referral", "circular", "account_too_old", "existing_customer", "same_phone_as_referrer", "phone_already_rewarded"]) {
      expect(MIGRATION).toContain(`'${reason}'`);
    }
  });
  it("new tables are private (RLS on, no anon / authenticated access)", () => {
    for (const t of ["referral_codes", "referrals", "referral_rewards", "referral_ledger", "referral_pending_telegram"]) {
      expect(MIGRATION).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY;`);
    }
    expect(MIGRATION).toMatch(/REVOKE ALL ON public\.referral_codes, public\.referrals, public\.referral_rewards, public\.referral_ledger,\s*public\.referral_pending_telegram FROM PUBLIC, anon, authenticated;/);
    const fns = MIGRATION.match(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g) || [];
    for (const f of fns) {
      const name = f.replace(/CREATE OR REPLACE FUNCTION public\.|\(/g, "");
      expect(MIGRATION).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`));
    }
  });
});

describe("authentication rules (web, mobile, Mini App)", () => {
  const submissions = read("src/app/api/listings/submissions/route.ts");
  const guard = read("src/components/telegram/TelegramMiniAppGuard.tsx");
  const form = read("src/components/monetization/MonetizedListingForm.tsx");
  const favorites = read("src/app/favorites/page.tsx");
  const kabinet = read("src/app/kabinet/page.tsx");
  const webhook = read("src/app/api/telegram/webhook/route.ts");

  it("submitting a listing requires a Telegram-verified phone on the server", () => {
    expect(submissions).toContain("requireActive: true, requireTelegramVerified: true");
  });
  it("the Mini App does not force registration for browsing, but still stops blocked accounts", () => {
    expect(guard).toContain("Not registered yet (or a temporary error): browse as a guest.");
    expect(guard).toContain("setIsBlocked(true)");
  });
  it("the form unlocks only with telegram_verified (not Google, not just being inside Telegram)", () => {
    expect(form).toContain("const telegramReady = Boolean(user?.telegram_verified);");
    expect(form).not.toMatch(/telegram_verified\)\s*\|\|\s*isTelegram/);
  });
  it("favorites and profile ask for Telegram or Google sign-in", () => {
    expect(favorites).toContain("favorites-auth-gate");
    expect(favorites).toContain("handleGoogleLogin(\"/favorites\")");
    expect(kabinet).toContain("const canUse = Boolean(user);");
  });
  it("the bot still checks contact ownership (contact.user_id === sender)", () => {
    expect(webhook).toContain("Number(contact.user_id) !== Number(senderId)");
  });
});

describe("window stacking", () => {
  it("the sign-in window opens above the listing form and other windows, not behind them", () => {
    const modal = read("src/components/ui/Modal.tsx");
    const auth = read("src/components/auth/AuthModal.tsx");
    const listing = read("src/components/property/PublicListingSubmissionModal.tsx");
    expect(modal).toContain("createPortal(");
    expect(modal).toContain("document.body");
    expect(auth).toContain('layerClassName="z-[200]"');
    // The listing form stays on the normal overlay layer (below the sign-in window).
    expect(listing).toMatch(/fixed inset-0 z-50/);
    // Closing the sign-in window must not unlock the page while the form is still open.
    expect(modal).toContain("document.body.style.overflow = previousOverflow");
  });
});

describe("no hard-coded tariffs, prices or sticker names in the listing form", () => {
  const form = read("src/components/monetization/MonetizedListingForm.tsx");
  it("stickers and prices come from the API", () => {
    expect(form).not.toMatch(/premium/i);
    expect(form).not.toMatch(/\b(20\s?000|5\s?000)\b/);
    for (const code of ["\"top\"", "\"arzon\"", "\"vygodno\"", "\"srochno_sotiladi\""]) expect(form).not.toContain(code);
    expect(form).toContain("catalog.stickers.map");
  });
  it("the admin «Монетизация» menu has the six subsections", () => {
    const shared = read("src/components/admin/monetization/shared.tsx");
    for (const label of ["Карта", "Стикер", "Тўлов", "Промокод", "Рефералка", "Чек"]) expect(shared).toContain(`label: "${label}"`);
    expect(read("src/app/admin/layout.tsx")).toContain('label: "Монетизация"');
    expect(read("src/app/admin/tolovlar/page.tsx")).toContain('redirect("/admin/monetizatsiya/chek")');
  });
});
