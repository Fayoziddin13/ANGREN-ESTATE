import { describe, expect, it } from "vitest";
import {
  draftToPropertyInput,
  extractFromText,
  findInstagramUrl,
  isLikelySameObject,
  mentionsInstagramWithoutPost,
  mergeCandidates,
  objectFingerprint,
  sanitizeDraftFields,
} from "@/lib/aiImport/core";

const pick = (text: string) => {
  const m = mergeCandidates(extractFromText(text, "user_text"));
  return m;
};

describe("Instagram link detection", () => {
  it("finds reels, posts and share links and returns a canonical URL", () => {
    expect(findInstagramUrl("qarang https://www.instagram.com/reel/C9xYz12AbCd/?igsh=abc123 rahmat")).toMatchObject({
      kind: "reel",
      shortcode: "C9xYz12AbCd",
      url: "https://www.instagram.com/reel/C9xYz12AbCd/",
    });
    expect(findInstagramUrl("instagram.com/p/AbCdEf12345/")?.kind).toBe("post");
    expect(findInstagramUrl("https://instagram.com/someuser/reel/AbCdEf12345")?.shortcode).toBe("AbCdEf12345");
    expect(findInstagramUrl("https://www.instagram.com/share/reel/BAxyz12345")?.shortcode).toBe("share-BAxyz12345");
  });
  it("ignores stories, profiles and other sites", () => {
    expect(findInstagramUrl("https://www.instagram.com/stories/user/123456789/")).toBeNull();
    expect(findInstagramUrl("https://www.instagram.com/angren_estate/")).toBeNull();
    expect(findInstagramUrl("https://example.com/reel/AbCdEf12345")).toBeNull();
    expect(mentionsInstagramWithoutPost("https://www.instagram.com/angren_estate/")).toBe(true);
  });
});

describe("rules extractor (uz / ru)", () => {
  it("reads an Uzbek Latin caption", () => {
    const m = pick("Sotiladi! 3 xonali kvartira, 6-mavze, 4/9 qavat, 75 m², yevro remont. Narxi 52 000$ kelishiladi. Tel: 90 123 45 67");
    expect(m.fields).toMatchObject({
      property_type: "apartment", deal_type: "sale", rooms: 3, floor: 4, total_floors: 9, area_sqm: 75,
      renovation: "euro", price: 52000, currency: "USD", price_negotiable: true, contact_phone: "+998901234567",
    });
    expect(m.conflicts).toEqual([]);
    expect(m.unknown_fields).toEqual(["location"]);
  });
  it("reads spoken Russian (whisper output)", () => {
    const m = pick("Продается трёхкомнатная квартира в Ангрене, 6-й микрорайон Площадь 75 квадратных метров, 4-й этаж из 9 Сделан евроремонт Цена 55 тысяч долларов, торг уместен");
    expect(m.fields).toMatchObject({
      property_type: "apartment", deal_type: "sale", rooms: 3, area_sqm: 75, floor: 4, total_floors: 9,
      renovation: "euro", price: 55000, currency: "USD", price_negotiable: true, address: "6-мкр",
    });
    expect(m.conflicts).toEqual([]);
  });
  it("reads spoken Uzbek as Whisper writes it (dialect spelling)", () => {
    // Shape of a real Reel transcript: "xanali" for xonali, "dolar", "bez rimond".
    const m = pick("Kirpijni domda 3 xanali kvartiramiz bor. Bez rimond. Hazir kunda egalari 39.800 dolar sorayapti.");
    expect(m.fields).toMatchObject({ property_type: "apartment", rooms: 3, price: 39800, currency: "USD", renovation: "none" });
    expect(pick("ikki xanali uy, bezremont").fields).toMatchObject({ rooms: 2, renovation: "none" });
  });
  it("reads an Uzbek Cyrillic house with land", () => {
    const m = pick("Ҳовли уй сотилади, 6 сотих, уй 180 кв.м, 2 қаватли. Нархи 650 млн сўм");
    expect(m.fields).toMatchObject({ property_type: "house_yard", area_sotikh: 6, area_sqm: 180, total_floors: 2, price: 650_000_000, currency: "UZS" });
  });
  it("reads rent", () => {
    expect(pick("Ijaraga beriladi 2 xonali kvartira, oyiga 300$").fields).toMatchObject({ deal_type: "rent", rooms: 2, price: 300, currency: "USD" });
  });
  it("does not misread a labelled area", () => {
    expect(pick("Площадь 75 квадратных метров").fields.area_sqm).toBe(75);
    expect(pick("Площадь: 120").fields.area_sqm).toBe(120);
  });
  it("treats a landmark as weaker than a district", () => {
    const m = pick("Angren 6-mavze kvartira sotiladi, mo'ljal: maktab yonida");
    expect(m.fields.address).toBe("6-mavze");
    expect(m.conflicts.find((c) => c.field === "address")?.options.map((o) => o.value)).toContain("maktab yonida");
  });
});

describe("merge: admin > user > AI, contradictions kept", () => {
  it("records a contradiction instead of guessing", () => {
    const m = mergeCandidates([
      ...extractFromText("Narxi 50000$", "user_text"),
      ...extractFromText("Цена 55 тысяч долларов", "transcript"),
    ]);
    const c = m.conflicts.find((x) => x.field === "price");
    expect(c?.options).toHaveLength(2);
    expect(m.confidence.price).toBeLessThan(0.7);
  });
  it("the user's own answer and the admin's edit outrank the AI", () => {
    const ai = extractFromText("3 xonali, 52000$", "transcript");
    expect(mergeCandidates(ai, { user: { rooms: 2 } }).fields.rooms).toBe(2);
    expect(mergeCandidates(ai, { user: { rooms: 2 }, admin: { rooms: 4 } }).fields.rooms).toBe(4);
    expect(mergeCandidates(ai, { admin: { rooms: 4 } }).field_sources.rooms).toBe("admin");
  });
  it("leaves undetected fields empty and lists them", () => {
    const m = mergeCandidates(extractFromText("kvartira sotiladi", "user_text"));
    expect(m.fields.price).toBeUndefined();
    expect(m.unknown_fields).toEqual(expect.arrayContaining(["price", "rooms", "area_sqm", "address", "location"]));
  });
});

describe("duplicates", () => {
  const a = { property_type: "apartment" as const, deal_type: "sale" as const, rooms: 3, area_sqm: 75, floor: 4, price: 55000, currency: "USD" as const };
  it("same object reposted with a slightly different price/area", () => {
    expect(isLikelySameObject(a, { ...a, area_sqm: 76, price: 54000 })).toBe(true);
    expect(isLikelySameObject(a, { property_type: "apartment", price: 55000 * 12850, currency: "UZS", rooms: 3 })).toBe(true);
  });
  it("different objects are not merged", () => {
    expect(isLikelySameObject(a, { ...a, rooms: 2 })).toBe(false);
    expect(isLikelySameObject(a, { ...a, property_type: "house_yard" })).toBe(false);
    expect(isLikelySameObject(a, { property_type: "apartment", rooms: 3 })).toBe(false);
  });
  it("fingerprint needs a type and two facts", () => {
    expect(objectFingerprint({ property_type: "apartment", rooms: 3 })).toBeNull();
    expect(objectFingerprint(a)).toBe(objectFingerprint({ ...a, area_sqm: 76 }));
  });
});

describe("conversion never publishes", () => {
  it("draftToPropertyInput always returns a draft", () => {
    const p = draftToPropertyInput({ property_type: "apartment", deal_type: "sale", price: 55000, currency: "USD", rooms: 3 }, ["https://x/1.jpg"]);
    expect(p.status).toBe("draft");
    expect(p.price_usd).toBe(55000);
    expect(p.price_uzs).toBe(55000 * 12850);
    expect(p.owner_phone_visible).toBe(false);
    expect(p).not.toHaveProperty("latitude");
  });
  it("sanitizes admin input", () => {
    expect(sanitizeDraftFields({ rooms: "3", price: -5, currency: "USD", property_type: "castle", latitude: 41, longitude: 70, x: 1 })).toEqual({ rooms: 3, latitude: 41, longitude: 70 });
  });
});
