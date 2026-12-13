import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf-8");

describe("admin layout and language (owner report 2026-12-07)", () => {
  it("the page does not become a scroll container, so the admin sidebar stays sticky", () => {
    const css = read("src/app/globals.css");
    expect(css).toMatch(/overflow-x: hidden;\s*\/\*[^*]*\*\/\s*overflow-x: clip;/);
    expect(read("src/app/admin/layout.tsx")).toContain("sticky top-0 h-screen");
  });

  it("the monetization sections are not listed in the sidebar (owner report 2026-12-13)", () => {
    const layout = read("src/app/admin/layout.tsx");
    expect(layout).not.toContain("item.children.map");
    expect(read("src/app/admin/monetizatsiya/layout.tsx")).toContain("mon-nav-");
  });

  it("admin screens fit a phone (owner screen recording 2026-12-13)", () => {
    // Objects: phones get cards, the wide table only from lg up.
    const props = read("src/app/admin/properties/page.tsx");
    expect(props).toContain("hidden lg:block bg-white rounded-3xl");
    expect(props).toContain('data-testid="admin-properties-cards"');
    expect(props).toContain('renderActions(prop, "card")');
    // The mobile menu covers the page and scrolls on its own.
    expect(read("src/app/admin/layout.tsx")).toContain("lg:hidden fixed inset-x-0 top-14 bottom-0 overflow-y-auto");
    // Users and leads tables become cards on phones.
    expect(read("src/app/globals.css")).toContain(".admin-stack-table thead { display: none; }");
    for (const f of ["users", "leads"]) expect(read(`src/app/admin/${f}/page.tsx`)).toContain("admin-stack-table");
    // Tab rows wrap instead of hiding tabs off the right edge.
    for (const f of [
      "src/app/admin/monetizatsiya/layout.tsx",
      "src/components/admin/monetization/CheckSection.tsx",
      "src/app/admin/arizalar/page.tsx",
      "src/app/admin/realtors/page.tsx",
      "src/app/admin/analytics/page.tsx",
      "src/app/admin/content/page.tsx",
      "src/app/admin/settings/page.tsx",
    ]) {
      expect(read(f)).toContain("flex-wrap");
    }
  });

  it("two-column monetization panels do not stretch the short column", () => {
    for (const f of ["ReferralSection", "CardSection", "PaymentSection", "StickerSection"]) {
      expect(read(`src/components/admin/monetization/${f}.tsx`)).toMatch(/xl:grid-cols-\[[^\]]+\] items-start"/);
    }
  });

  it("strings found in one language only now follow the chosen language", () => {
    const users = read("src/app/admin/users/page.tsx");
    for (const ru of ["Бот подключён", "Получатель", "Текст сообщения:", "Отправить"]) expect(users).toContain(ru);
    const picker = read("src/components/admin/AdminLocationPicker.tsx");
    for (const ru of ["Спутник", "Нарисовать полигон", "Широта (latitude):"]) expect(picker).toContain(ru);
    expect(read("src/components/map/FloatingSearchPanel.tsx")).toContain("Мин. сум");
    expect(read("src/app/not-found.tsx")).not.toContain("Bosh sahifa / Главная");
  });
});

describe("admin can delete an unused referral link (owner request 2026-12-07)", () => {
  const lib = read("src/lib/monetization/referrals.ts");
  it("only a link with no registrations, rewards or ledger entries is deleted", () => {
    expect(lib).toContain("export async function deleteReferralCode(");
    for (const t of ['from("referrals")', 'from("referral_rewards")', 'from("referral_ledger")']) expect(lib).toContain(t);
    expect(lib).toContain('throw new MonetizationError("referral_link_in_use")');
    // switched off before the delete, and switched back if someone attached meanwhile
    const body = lib.slice(lib.indexOf("export async function deleteReferralCode("));
    expect(body.indexOf("p_active: false")).toBeLessThan(body.indexOf('.delete()'));
    expect(body).toContain("p_active: true");
    expect(body).toContain('action: "referral_code.deleted"');
  });
  it("the admin route and the error message exist", () => {
    expect(read("src/app/api/admin/monetization/[...path]/route.ts")).toContain('resource === "referral-codes") await referrals.deleteReferralCode(id(sub), who)');
    expect(read("src/lib/monetization/errors.ts")).toContain("referral_link_in_use");
    const ui = read("src/components/admin/monetization/ReferralSection.tsx");
    expect(ui).toContain('{ method: "DELETE" }');
    expect(ui).toContain("disabled={linkUsed(l)}");
  });
});

describe("monetization admin polish and sticker names (owner request 2026-12-07)", () => {
  it("a Russian sticker name that is not in Cyrillic or equals the Uzbek one is flagged", async () => {
    const { looksUntranslatedRu } = await import("@/components/admin/monetization/shared");
    expect(looksUntranslatedRu("ARZON", "ARZON")).toBe(true);
    expect(looksUntranslatedRu("SROCHNO SOTILADI", "SROCHNO SOTILADI")).toBe(true);
    expect(looksUntranslatedRu("TOP", "TOP")).toBe(true);
    expect(looksUntranslatedRu("НЕДОРОГО", "ARZON")).toBe(false);
    expect(looksUntranslatedRu("", "ARZON")).toBe(false);
    expect(read("src/components/admin/monetization/StickerSection.tsx")).toContain("looksUntranslatedRu(d.label_ru, d.label_uz)");
  });
  it("panels and stats carry icons; entrance motion is short and respects reduced motion", () => {
    const shared = read("src/components/admin/monetization/shared.tsx");
    expect(shared).toContain("icon?: LucideIcon");
    expect(shared).toContain("mon-rise rounded-3xl");
    const css = read("src/app/globals.css");
    expect(css).toMatch(/@keyframes mon-rise \{\s*from \{ opacity: 0; translate: 0 6px; \}/);
    expect(css).toMatch(/prefers-reduced-motion: reduce\)[\s\S]*animation-duration: 0\.01ms/);
    for (const f of ["Overview", "CardSection", "CheckSection", "PaymentSection", "PromoSection", "ReferralSection", "StickerSection"]) {
      expect(read(`src/components/admin/monetization/${f}.tsx`)).toMatch(/<Panel[^>]*icon=\{|icon=\{[A-Z]/);
    }
  });
});

describe("Uzbek names stay Uzbek (owner report: «SROCHNO SOTILADI»)", () => {
  it("flags Russian words or Cyrillic in an Uzbek name", async () => {
    const { looksNotUzbek } = await import("@/components/admin/monetization/shared");
    expect(looksNotUzbek("SROCHNO SOTILADI")).toBe(true);
    expect(looksNotUzbek("VYGODNO")).toBe(true);
    expect(looksNotUzbek("СРОЧНО")).toBe(true);
    expect(looksNotUzbek("TEZ SOTILADI")).toBe(false);
    expect(looksNotUzbek("FOYDALI")).toBe(false);
    expect(looksNotUzbek("ARZON")).toBe(false);
  });
  it("Uzbek UI strings use typographic apostrophes, not ASCII ones", () => {
    const uz = read("src/locales/uz.ts");
    expect(uz).not.toMatch(/:\s*"[^"]*[A-Za-z]'[A-Za-z][^"]*"/);
  });
});

describe("migration 20261207180000 — admin deletes stickers and applications safely", () => {
  const sql = read("supabase/migrations/20261207180000_admin_delete_stickers_submissions.sql");
  it("is additive and service-role only", () => {
    expect(sql).not.toMatch(/DROP\s+(TABLE|COLUMN|FUNCTION)/i);
    expect(sql).not.toMatch(/TRUNCATE|ALTER\s+TABLE/i);
    for (const fn of ["mon_admin_delete_sticker(text, text)", "mon_admin_delete_submission(uuid, text, text)"]) {
      expect(sql).toContain(`REVOKE EXECUTE ON FUNCTION public.${fn} FROM PUBLIC, anon, authenticated;`);
      expect(sql).toContain(`GRANT EXECUTE ON FUNCTION public.${fn} TO service_role;`);
    }
    expect(sql.match(/SET search_path = ''/g)?.length).toBe(2);
  });
  it("never deletes payment history", () => {
    expect(sql).toContain("RAISE EXCEPTION 'MON:sticker_in_use'");
    expect(sql).toContain("RAISE EXCEPTION 'MON:submission_published'");
    expect(sql).toContain("RAISE EXCEPTION 'MON:submission_has_payments'");
    for (const t of ["payment_receipts", "payment_transactions", "payment_reviews", "refunds", "promo_redemptions", "listing_stickers", "property_boosts"]) {
      expect(sql).toContain(`FROM public.${t} WHERE`);
    }
    expect(sql).toContain("status NOT IN ('PENDING', 'REJECTED', 'FAILED', 'CANCELLED')");
    expect(sql).toContain("'submission.deleted'");
    expect(sql).toContain("'sticker.deleted'");
  });
  it("app routes, messages and buttons", () => {
    const route = read("src/app/api/admin/monetization/[...path]/route.ts");
    expect(route).toContain('resource === "sticker-types" && sub) await admin.deleteStickerType(sub, who)');
    expect(route).toContain('resource === "submissions") await admin.deleteSubmission(id(sub), note(body, true) || "", who)');
    const errors = read("src/lib/monetization/errors.ts");
    for (const c of ["sticker_in_use", "submission_published", "submission_has_payments", "delete_unavailable"]) expect(errors).toContain(c);
    expect(read("src/components/admin/monetization/StickerSection.tsx")).toContain("sticker-types/${encodeURIComponent(s.code)}");
    expect(read("src/app/admin/moderatsiya/page.tsx")).toContain('data-testid="mod-delete"');
  });
});

describe("phone status-bar area matches the green header (owner report 2026-12-07)", () => {
  it("theme-color is the brand green and the top overscroll is green", () => {
    expect(read("src/app/layout.tsx")).toContain('themeColor: "#167d4f"');
    expect(read("src/app/globals.css")).toMatch(/html \{\s*background: linear-gradient\(to bottom, #167d4f 0, #167d4f 50%, #fbfcfb 50%/);
  });
});

describe("owner report 2026-12-08: map start, one listing flow, payment page", () => {
  it("the site map starts at the admin's centre, zoom and layer", () => {
    const store = read("src/lib/mapStore.ts");
    expect(store).toContain("export function applyAdminMapDefaults(");
    expect(store).toContain("export function hasUserMovedMap()");
    const map = read("src/components/map/AngrenMap.tsx");
    expect(map).toContain('fetchJsonShared("/api/content")');
    expect(map).toContain("applyAdminMapDefaults(d.content.settings)");
    expect(map).toContain("[defaults.center[1], defaults.center[0]]");
    expect(map).not.toMatch(/center: \[ANGREN_CENTER\[1\], ANGREN_CENTER\[0\]\]/);
  });
  it("one listing form everywhere; the old request form cannot bypass the free limit", () => {
    const modal = read("src/components/property/PublicListingSubmissionModal.tsx");
    expect(modal).toContain('data-testid="listing-modal-loading"');
    expect(read("src/app/kontaktlar/page.tsx")).toContain("<MonetizedListingForm");
    const leads = read("src/app/api/leads/route.ts");
    expect(leads).toContain('error: "use_listing_form"');
    const form = read("src/components/monetization/MonetizedListingForm.tsx");
    expect(form).toContain("setNeedAuth(true)");
    expect(form).toContain('data-testid="listing-price-hero"');
    expect(read("src/app/api/monetization/terms/route.ts")).toContain("customer.verifiedPhone !== phone");
  });
  it("My listings does not open an editor for an application without a property", () => {
    expect(read("src/app/kabinet/page.tsx")).toContain("editingProperty && s.property && editingProperty.id === s.property.id");
  });
  it("payment page: plastic card, only the number is copied, back-to-map button", () => {
    const pay = read("src/app/kabinet/tolov/[orderId]/page.tsx");
    expect(pay).toContain('data-testid="pay-card"');
    expect(pay.match(/onClick=\{\(\) => copy\(/g)?.length).toBe(1);
    expect(pay).toContain('data-testid="back-to-map"');
  });
});
