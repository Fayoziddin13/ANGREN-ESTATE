import { describe, expect, it } from "vitest";
import { getTelegramRegistrationSuccessPayload, getTelegramWelcomePayload } from "@/lib/telegramServer";

const texts = (p: { reply_markup: { inline_keyboard: any[][] } }) => p.reply_markup.inline_keyboard.map((row) => row[0]);

describe("bot main menu", () => {
  for (const make of [getTelegramWelcomePayload, getTelegramRegistrationSuccessPayload]) {
    it(`${make.name}: the existing three buttons stay exactly as they were`, () => {
      for (const lang of ["uz", "ru"] as const) {
        const base = texts(make(lang, "https://angrenestate.uz"));
        const withIntake = texts(make(lang, "https://angrenestate.uz", { telegramIntake: true }));
        // Default (feature off): the old 4-row menu, unchanged.
        expect(base).toHaveLength(4);
        // Feature on: the same first three rows, the new row, then the language row.
        expect(withIntake.slice(0, 3)).toEqual(base.slice(0, 3));
        expect(withIntake[4]).toEqual(base[3]);
        expect(base[0].web_app.url).toBe(`https://angrenestate.uz?lang=${lang}`);
        expect(base[1].url).toBe(`https://angrenestate.uz/${lang}`);
        expect(base[2].web_app.url).toBe(`https://angrenestate.uz?action=ariza&lang=${lang}`);
        expect(withIntake[3]).toEqual({
          text: lang === "uz" ? "📲 Telegram orqali ariza qoldirish" : "📲 Оставить заявку через Telegram",
          callback_data: "tg_ariza",
        });
      }
    });
  }
});
