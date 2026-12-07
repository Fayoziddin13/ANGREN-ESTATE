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
