import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  buildChannelPostCaption,
  buildChannelPostHeadline,
  checkTelegramChannelPost,
  formatUzPhone,
  joinAddressParts,
  syncTelegramChannelStatus,
} from "@/lib/telegramNotifications";
import { Property } from "@/lib/types";

// Owner request 2026-12-13: a post deleted from the channel left «Kanal» lit in the admin
// list; the post should read: bold headline, description, address, price, then buttons.

const base = {
  id: "prop-1",
  slug: "p1",
  title_uz: "5/1-A dahada remontsiz 3 xonali kvartira",
  title_ru: "3-комнатная квартира без ремонта в 5/1-А квартале",
  description_uz: "Uy g‘isht, 3-qavat. Hujjatlari tayyor <tez> sotiladi & kelishamiz.",
  description_ru: "Кирпичный дом, 3 этаж. Документы готовы.",
  property_type: "apartment",
  deal_type: "sale",
  rooms: 3,
  area_sqm: 70,
  floor: 3,
  total_floors: 5,
  renovation: "euro",
  district_name_uz: "5/1-A daha",
  address_uz: "Angren shahar",
  price: 37800,
  price_usd: 37800,
  currency: "USD",
  status: "published",
  images: [],
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
} as unknown as Property;

// Reads the bold sans-serif letters back as plain text, for assertions.
const unstyle = (s: string) =>
  Array.from(s)
    .map((ch) => {
      const c = ch.codePointAt(0)!;
      if (c >= 0x1d5d4 && c <= 0x1d5ed) return String.fromCharCode(65 + c - 0x1d5d4);
      if (c >= 0x1d5ee && c <= 0x1d607) return String.fromCharCode(97 + c - 0x1d5ee);
      if (c >= 0x1d7ec && c <= 0x1d7f5) return String.fromCharCode(48 + c - 0x1d7ec);
      return ch;
    })
    .join("");

describe("channel post format", () => {
  it("leads with a short headline", () => {
    expect(buildChannelPostHeadline(base, "uz")).toBe("3 xonali kvartira sotiladi");
    expect(buildChannelPostHeadline(base, "ru")).toBe("Продаётся 3-комнатная квартира");
    expect(buildChannelPostHeadline({ ...base, deal_type: "rent" } as Property, "uz")).toBe("3 xonali kvartira ijaraga beriladi");
    expect(
      buildChannelPostHeadline({ ...base, property_type: "land", rooms: 0, area_sotikh: 8 } as Property, "uz")
    ).toBe("8 sotix yer uchastkasi sotiladi");
    expect(buildChannelPostHeadline({ ...base, property_type: "other" } as Property, "uz")).toBe(base.title_uz);
  });

  it("writes Uzbek posts in bold sans-serif letters, headline in capitals, phones tappable", () => {
    const owner = { ...base, owner_phone: "947558383", owner_phone_visible: true } as Property;
    const html = buildChannelPostCaption(owner, "uz");
    expect(html.startsWith("🏠 <b>𝟯 𝗫𝗢𝗡𝗔𝗟𝗜 𝗞𝗩𝗔𝗥𝗧𝗜𝗥𝗔 𝗦𝗢𝗧𝗜𝗟𝗔𝗗𝗜</b>\n\n")).toBe(true);
    const text = unstyle(html);
    expect(text).toContain("&lt;tez&gt; sotiladi &amp; kelishamiz");
    expect(text).toContain("📍 <b>Manzil: 5/1-A daha, Angren shahar</b>");
    expect(text).toContain("📐 <b>Ma’lumot: 70 m² • 3/5 qavat • Yevro ta’mir</b>");
    expect(text).toMatch(/💰 <b>Narxi: [^<]+<\/b>/);
    // phone digits stay ordinary characters
    expect(html).toContain("📞 <b>𝗘𝗴𝗮𝘀𝗶: </b><b>+998 94 755 83 83</b>");
    expect(html).toContain("📢 @angren_estate");
    const order = ["SOTILADI", "Uy g‘isht", "Manzil:", "Narxi:", "@angren_estate"].map((s) => text.indexOf(s));
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(text).not.toMatch(/undefined|null|NaN/);
  });

  it("keeps Russian posts in plain bold", () => {
    const html = buildChannelPostCaption(base, "ru");
    expect(html.startsWith("🏠 <b>Продаётся 3-комнатная квартира</b>")).toBe(true);
    expect(html).not.toMatch(/[\u{1D5D4}-\u{1D7FF}]/u);
  });

  it("names each place of the address once", () => {
    expect(joinAddressParts("5/1A daha", "Angren shahri, 5/1-A daha.")).toBe("5/1A daha, Angren shahri");
    expect(joinAddressParts("46 daha", "46 daha")).toBe("46 daha");
    expect(joinAddressParts("", "Angren, Angren")).toBe("Angren");
    expect(formatUzPhone("947558383")).toBe("+998 94 755 83 83");
    expect(formatUzPhone("+998 20-008-88-66")).toBe("+998 20 008 88 66");
    expect(formatUzPhone("12345")).toBe("12345");
  });

  it("keeps the visible text within Telegram's 1024-unit caption limit", () => {
    const long = { ...base, description_uz: "Juda yaxshi uy. ".repeat(200) } as Property;
    const html = buildChannelPostCaption(long, "uz");
    const visibleText = html.replace(/<\/?b>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    expect(visibleText.length).toBeLessThanOrEqual(1024);
    expect(html).toContain("…");
    expect(unstyle(html)).toContain("Narxi:");
  });
});

describe("deleted channel post", () => {
  const posted = { ...base, telegram_channel_status: "published", telegram_channel_post_id: 42 } as Property;
  const answer = (body: unknown, status = 400) =>
    vi.fn(async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

  it("reads Telegram's answer to a no-op button edit", async () => {
    const opts = { botToken: "t", channelId: "@c" };
    expect(
      (await checkTelegramChannelPost(posted, { ...opts, fetchFn: answer({ ok: false, description: "Bad Request: message is not modified: specified new message content and reply markup are exactly the same" }) })).state
    ).toBe("exists");
    expect((await checkTelegramChannelPost(posted, { ...opts, fetchFn: answer({ ok: true, result: {} }, 200) })).state).toBe("exists");
    expect(
      (await checkTelegramChannelPost(posted, { ...opts, fetchFn: answer({ ok: false, description: "Bad Request: message to edit not found" }) })).state
    ).toBe("deleted");
    expect(
      (await checkTelegramChannelPost(posted, { ...opts, fetchFn: answer({ ok: false, error_code: 429, description: "Too Many Requests: retry after 5" }, 429) })).state
    ).toBe("unknown");
  });

  it("un-marks the listing only when the post is gone", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const update = vi.fn(async (id: string, u: Partial<Property>) => ({ ...posted, ...u }) as Property);
    const gone = { ...posted, amenities: { telegram_channel_post_id: 42, telegram_channel_status: "published", green_zone: true } } as unknown as Property;
    const res = await syncTelegramChannelStatus(gone, {
      botToken: "t",
      fetchFn: answer({ ok: false, description: "Bad Request: message to edit not found" }),
      updatePropertyFn: update,
    });
    expect(res).toEqual({ status: "not_published", state: "deleted", reset: true });
    const saved = update.mock.calls[0][1];
    expect(saved.telegram_channel_status).toBe("not_published");
    expect(saved.amenities).toEqual({ green_zone: true });

    update.mockClear();
    const still = await syncTelegramChannelStatus({ ...posted } as Property, {
      botToken: "t",
      fetchFn: answer({ ok: false, description: "Bad Request: message is not modified" }),
      updatePropertyFn: update,
    });
    expect(still.reset).toBe(false);
    expect(update).not.toHaveBeenCalled();
  });

  it("is checked when the admin list and the channel window open", () => {
    const read = (p: string) => readFileSync(join(process.cwd(), p), "utf-8");
    expect(read("src/app/admin/properties/page.tsx")).toContain("/api/admin/properties/telegram-channel-sync");
    expect(read("src/app/api/admin/properties/[id]/telegram-channel/route.ts")).toContain("syncTelegramChannelStatus(property)");
  });
});
