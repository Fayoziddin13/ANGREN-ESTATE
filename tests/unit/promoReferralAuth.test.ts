import fs from "fs";
import path from "path";
import { describe, it, expect } from "vitest";
import { normalizeReferralCode, referralLinks } from "@/lib/monetization/referrals";
import { normalizePromoCode, PROMO_CODE_RE } from "@/lib/monetization/simplePricing";
import { MonetizationError } from "@/lib/monetization/errors";

const root = path.resolve(__dirname, "../..");
const read = (p: string) => fs.readFileSync(path.join(root, p), "utf8");
const MIGRATION = read("supabase/migrations/20261207120000_monetization_promo_referrals.sql");
const LINKS = read("supabase/migrations/20261207150000_referral_registration_links.sql");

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
  it("on its own (before 20261207150000) rewards only on the qualifying event, never on registration", () => {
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

describe("migration 20261207150000 — admin-issued links paid per registration", () => {
  it("is additive: no dropped tables/columns, no deleted or truncated rows", () => {
    expect(LINKS).not.toMatch(/DROP\s+TABLE/i);
    expect(LINKS).not.toMatch(/DROP\s+COLUMN/i);
    expect(LINKS).not.toMatch(/DROP\s+FUNCTION/i);
    expect(LINKS).not.toMatch(/DELETE\s+FROM/i);
    expect(LINKS).not.toMatch(/TRUNCATE/i);
    expect(LINKS).toMatch(/ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true/);
  });
  it("keeps the signatures the live code already calls", () => {
    for (const sig of [
      "mon_referral_attach(p_account_id uuid, p_code text, p_channel text, p_ip_hash text)",
      "mon_referral_capture_telegram(p_telegram_user_id bigint, p_code text)",
      "mon_referral_on_listing_approved(p_submission_id uuid)",
    ]) expect(LINKS).toContain(`CREATE OR REPLACE FUNCTION public.${sig}`);
  });
  it("only an active link issued by the admin attaches anyone", () => {
    expect(LINKS).toContain("FROM public.referral_codes WHERE code = v_code AND is_active;");
    expect(LINKS).toContain("FROM public.referral_codes WHERE code = v_code AND is_active) THEN");
    expect(LINKS).toMatch(/FUNCTION public\.mon_referral_issue_code\(p_account_id uuid, p_note text, p_actor_id text\)/);
  });
  it("counts Google sign-ins and Telegram accounts with a verified phone, with the anti-fraud checks", () => {
    expect(LINKS).toContain("bool_or(i.provider = 'google')");
    expect(LINKS).toContain("bool_or(i.provider = 'telegram' AND i.phone_verified AND i.phone_e164 IS NOT NULL)");
    for (const reason of ["same_phone_as_referrer", "phone_already_rewarded", "referrer_inactive", "account_blocked"]) {
      expect(LINKS).toContain(`'${reason}'`);
    }
  });
  it("payout and cancellation go through the append-only ledger under the per-account lock", () => {
    expect(LINKS).toContain("CHECK (entry_type IN ('reward_approved', 'payout', 'reversal'))");
    expect(LINKS.match(/pg_advisory_xact_lock\(hashtextextended\('referral_balance:'/g)?.length).toBeGreaterThanOrEqual(3);
    const pay = LINKS.slice(LINKS.indexOf("FUNCTION public.mon_referral_pay_account("));
    expect(pay).toContain("RAISE EXCEPTION 'MON:reference_required'");
    expect(pay).toContain("RAISE EXCEPTION 'MON:invalid_state'");
  });
  it("every function is callable by the service role only", () => {
    const fns = LINKS.match(/CREATE OR REPLACE FUNCTION public\.(\w+)\(/g) || [];
    expect(fns.length).toBeGreaterThanOrEqual(9);
    for (const f of fns) {
      const name = f.replace(/CREATE OR REPLACE FUNCTION public\.|\(/g, "");
      expect(LINKS).toMatch(new RegExp(`REVOKE EXECUTE ON FUNCTION public\\.${name}\\([^)]*\\) FROM PUBLIC, anon, authenticated;`));
      expect(LINKS).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}\\([^)]*\\) TO service_role;`));
    }
  });
  it("the app never creates links on its own and keeps the programme off until the migration", () => {
    const lib = read("src/lib/monetization/referrals.ts");
    const settings = read("src/lib/monetization/settings.ts");
    expect(lib).not.toContain("mon_referral_code\"");
    expect(lib).toContain("if (!codeRow?.is_active) return { available: false as const };");
    expect(settings).toContain("!(await hasReferralLinksSchema())");
    const route = read("src/app/api/admin/monetization/[...path]/route.ts");
    expect(route).toContain('resource === "referral-codes"');
    expect(route).toContain('throw new MonetizationError("reference_required")');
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
  it("the admin «Монетизация» menu has the six subsections, labelled in the admin's language", () => {
    const shared = read("src/components/admin/monetization/shared.tsx");
    const labels: Array<[string, string, string]> = [
      ["karta", "Karta", "Карта"], ["stiker", "Stiker", "Стикеры"], ["tolov", "To‘lov", "Оплата"],
      ["promokod", "Promokod", "Промокоды"], ["referal", "Referal", "Рефералы"], ["chek", "Chek", "Чеки"],
    ];
    for (const [slug, uz, ru] of labels) expect(shared).toContain(`{ slug: "${slug}", label: { uz: "${uz}", ru: "${ru}" }`);
    // No Uzbek Cyrillic word in the Russian menu (the owner saw «Тўлов» in RU mode).
    expect(shared).not.toMatch(/label: "[^"]*[ЎўҚқҒғҲҳ]/);
    expect(read("src/app/admin/layout.tsx")).toContain('label: locale === "uz" ? "Monetizatsiya" : "Монетизация"');
    expect(read("src/app/admin/layout.tsx")).toContain('sec.label[locale === "ru" ? "ru" : "uz"]');
    expect(read("src/app/admin/tolovlar/page.tsx")).toContain('redirect("/admin/monetizatsiya/chek")');
  });
});
