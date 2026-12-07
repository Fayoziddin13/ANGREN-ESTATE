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
