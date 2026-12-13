import { describe, expect, it } from "vitest";
import {
  chooseFrames,
  composeDescription,
  extractFeatures,
  fillAreas,
  firstMissingField,
  mergeWithDescription,
  summarizeFields,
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

describe("video frames for the listing", () => {
  const person = (area: number, score = 0.9) => [{ score, area }];
  const at = (time: number, score: number, people: { score: number; area: number }[] | null = []) => ({ time, score, people });
  const times = (frames: { time: number }[]) => frames.map((f) => f.time);

  it("puts frames without people first, even at lower quality", () => {
    const frames = chooseFrames([at(5, 0.9, person(0.2)), at(20, 0.5), at(35, 0.88, person(0.15)), at(50, 0.6), at(65, 0.4)], 74);
    // Four photos: the three without people come first; the one with a person only fills the
    // last place (the worker leaves it unselected).
    expect(times(frames)).toEqual([20, 50, 65, 35]);
    expect(frames.map((f) => f.hasPerson)).toEqual([false, false, false, true]);
  });
  it("fills the rest with the smallest person and marks it", () => {
    const frames = chooseFrames([at(5, 0.9, person(0.3)), at(30, 0.5), at(45, 0.7, person(0.05)), at(70, 0.8, person(0.2))], 74);
    expect(times(frames)).toEqual([30, 5, 45, 70]);
    expect(frames.map((f) => f.hasPerson)).toEqual([false, true, true, true]);
  });
  it("takes close people-free frames before frames with a person", () => {
    const frames = chooseFrames([at(10, 0.9, person(0.2)), at(40, 0.6), at(43, 0.5), at(60, 0.9, person(0.2))], 74);
    expect(times(frames)).toEqual([40, 43, 10, 60]);
  });
  it("ignores far-away figures and weak hits", () => {
    const frames = chooseFrames([at(10, 0.6, [{ score: 0.9, area: 0.001 }]), at(40, 0.6, [{ score: 0.3, area: 0.2 }])], 74);
    expect(frames.map((f) => f.hasPerson)).toEqual([false, false]);
  });
  it("chooses as before when the person check could not run", () => {
    const frames = chooseFrames([at(5, 0.9, null), at(8, 0.85, null), at(40, 0.7, null), at(70, 0.1, null)], 74);
    expect(times(frames)).toEqual([5, 40]);
    expect(frames.every((f) => f.hasPerson === null)).toBe(true);
  });
  it("takes four frames from a video, three from a very short one, none without a duration", () => {
    expect(chooseFrames([at(5, 0.8), at(20, 0.8), at(35, 0.8), at(50, 0.8), at(65, 0.8)], 74)).toHaveLength(4);
    expect(chooseFrames([at(1, 0.8), at(3.5, 0.8), at(6, 0.8)], 7)).toHaveLength(3);
    expect(chooseFrames([at(0, 0.8)], 0)).toEqual([]);
  });
});

describe("what a listing cannot do without", () => {
  it("asks by type: floor of how many for a flat, sotix for a house or land, always price and address", () => {
    expect(firstMissingField({})).toBe("property_type");
    expect(firstMissingField({ property_type: "apartment" })).toBe("deal_type");
    const flat = { property_type: "apartment", deal_type: "sale", price: 50000, currency: "USD", rooms: 2 } as const;
    expect(firstMissingField(flat)).toBe("floor");
    expect(firstMissingField({ ...flat, floor: 3 })).toBe("total_floors");
    expect(firstMissingField({ ...flat, floor: 3, total_floors: 9 })).toBe("renovation");
    expect(firstMissingField({ ...flat, floor: 3, total_floors: 9, renovation: "euro" })).toBe("address");
    expect(firstMissingField({ ...flat, floor: 3, total_floors: 9, renovation: "euro", address: "5-mavze" })).toBeNull();
    expect(firstMissingField({ property_type: "house_yard", deal_type: "sale", price: 1, currency: "USD", rooms: 4 })).toBe("area_sotikh");
    expect(firstMissingField({ property_type: "land", deal_type: "sale", price: 1, currency: "USD", area_sqm: 600, address: "x" })).toBeNull();
    expect(firstMissingField({ property_type: "commercial", deal_type: "rent", price: 300 })).toBe("currency");
  });
  it("turns sotix into m² and back for a house or land only", () => {
    expect(fillAreas({ property_type: "house_yard", area_sotikh: 6 })).toMatchObject({ area_sqm: 600 });
    expect(fillAreas({ property_type: "land", area_sqm: 450 })).toMatchObject({ area_sotikh: 4.5 });
    expect(fillAreas({ property_type: "house_yard", area_sotikh: 6, area_sqm: 120 })).toMatchObject({ area_sotikh: 6, area_sqm: 120 });
    expect(fillAreas({ property_type: "apartment", area_sqm: 70 })).toEqual({ property_type: "apartment", area_sqm: 70 });
  });
});

describe("the listing description is written from what the seller said", () => {
  const flat = { property_type: "apartment", deal_type: "sale", rooms: 3, floor: 4, total_floors: 9, area_sqm: 75, renovation: "euro", address: "5-mavze", price: 55000, currency: "USD" } as const;
  it("Uzbek, with the facts the form has no field for", () => {
    const d = composeDescription(flat, ["Gaz, suv bor. Mebel qoladi. Maktab va bozor yaqin. Mo'ljal: Kapital bank. Hujjatlari tayyor."], "uz");
    expect(d).toBe(
      "Sotiladi: 3 xonali kvartira, 5-mavze. 9 qavatli binoning 4-qavatida joylashgan. Umumiy maydoni 75 m². Holati: yevro ta’mirli. " +
        "Mavjud: gaz, suv, mebel. Yaqinida: maktab, bozor. Mo‘ljal: Kapital bank. Hujjatlari tayyor. Narxi: 55 000 $."
    );
  });
  it("Russian, a house with its land in sotix and m²", () => {
    const d = composeDescription({ property_type: "house_yard", deal_type: "sale", rooms: 4, area_sotikh: 6, price: 80000, currency: "USD", price_negotiable: true }, ["Есть газ и гараж"], "ru");
    expect(d).toContain("Продаётся: дом, 4 комн.");
    expect(d).toContain("Участок 6 сот. (600 м²).");
    expect(d).toContain("Есть: газ, гараж.");
    expect(d).toContain("торг уместен");
  });
  it("says nothing it was not told; «mebelsiz» is not furniture", () => {
    expect(extractFeatures(["Uy mebelsiz, gaz yo'q emas"]).keys).not.toContain("furniture");
    expect(composeDescription({ property_type: "land", deal_type: "sale" }, [], "uz")).toBe("Sotiladi: yer uchastkasi.");
  });
  it("the admin's own description wins", () => {
    const m = mergeWithDescription([], { user: flat, admin: { description: "Admin matni" } }, ["gaz bor"], "uz");
    expect(m.fields.description).toBe("Admin matni");
    expect(mergeWithDescription([], { user: flat }, ["gaz bor"], "uz").field_sources.description).toBe("generated");
  });
  it("the summary shows the floor of how many and both land units", () => {
    const text = summarizeFields(fillAreas({ property_type: "house_yard", area_sotikh: 6, rooms: 4 }), "uz");
    expect(text).toContain("600 m²");
    expect(text).toContain("6 sotix");
    expect(summarizeFields(flat, "uz")).toContain("4/9");
  });
});
