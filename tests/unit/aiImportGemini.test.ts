import { describe, expect, it } from "vitest";
import { GEMINI_DEFAULT_MODELS, geminiConfig, parseGeminiAnswer, understandListing } from "@/lib/aiImport/gemini";
import { channelPostUrl, postVideoToChannel, videoChannel } from "@/lib/aiImport/telegramApi";
import { channelCaption, draftToPropertyInput, isAnalysableVideo } from "@/lib/aiImport/core";

const ENV = { GEMINI_API_KEY: "test-key" };
const answer = (obj: unknown) => ({ candidates: [{ content: { parts: [{ text: JSON.stringify(obj) }] } }] });
const json = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeFetch(replies: Array<(url: string, body: any) => Response>) {
  const calls: Array<{ url: string; body: any; headers: any }> = [];
  const impl = (async (url: string, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, headers: init.headers });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    return r(url, body);
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe("Gemini: what the seller said → listing fields", () => {
  it("is off without a key; GEMINI_MODEL goes first", () => {
    expect(geminiConfig({})).toBeNull();
    expect(geminiConfig({ GEMINI_API_KEY: "k", GEMINI_MODEL: "gemini-x, bad model!" })!.models).toEqual(["gemini-x", ...GEMINI_DEFAULT_MODELS]);
  });

  it("keeps only valid fields from the answer (code fences tolerated)", () => {
    const body = { candidates: [{ content: { parts: [{ text: "```json\n" + JSON.stringify({ property_type: "apartment", deal_type: "swap", price: 55000, currency: "USD", rooms: 3, floor: null, transcript: " uch xonali " }) + "\n```" }] } }] };
    expect(parseGeminiAnswer(body)).toEqual({ fields: { property_type: "apartment", price: 55000, currency: "USD", rooms: 3 }, transcript: "uch xonali" });
    expect(parseGeminiAnswer({ candidates: [{ content: { parts: [{ text: "not json" }] } }] })).toBeNull();
    expect(parseGeminiAnswer({})).toBeNull();
  });

  it("sends the voice note inline with the key in a header, never in the URL", async () => {
    const { impl, calls } = fakeFetch([() => json(200, answer({ property_type: "house_yard", deal_type: "sale", area_sotikh: 6, transcript: "hovli sotiladi" }))]);
    const r = await understandListing({ audio: { data: new Uint8Array([1, 2, 3]), mime: "audio/ogg" }, lang: "uz" }, { env: ENV, fetchImpl: impl });
    expect(r).toEqual({ fields: { property_type: "house_yard", deal_type: "sale", area_sotikh: 6 }, transcript: "hovli sotiladi", model: GEMINI_DEFAULT_MODELS[0] });
    expect(calls[0].url).toBe(`https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_DEFAULT_MODELS[0]}:generateContent`);
    expect(calls[0].url).not.toContain("test-key");
    expect(calls[0].headers["x-goog-api-key"]).toBe("test-key");
    const parts = calls[0].body.contents[0].parts;
    expect(parts[0]).toEqual({ inlineData: { mimeType: "audio/ogg", data: "AQID" } });
    expect(calls[0].body.generationConfig).toMatchObject({ temperature: 0, responseMimeType: "application/json" });
    expect(calls[0].body.generationConfig.responseSchema.properties.property_type.enum).toContain("apartment");
  });

  it("moves to the next model when one is missing or out of free quota", async () => {
    const { impl, calls } = fakeFetch([
      () => json(404, { error: { message: "model not found" } }),
      () => json(429, { error: { message: "quota" } }),
      () => json(200, answer({ rooms: 2 })),
    ]);
    const r = await understandListing({ text: "2 xonali", lang: "uz" }, { env: ENV, fetchImpl: impl });
    expect(r?.fields).toEqual({ rooms: 2 });
    expect(r?.model).toBe(GEMINI_DEFAULT_MODELS[2]);
    expect(calls).toHaveLength(3);
  });

  it("retries without the schema when the request shape is refused", async () => {
    const { impl, calls } = fakeFetch([() => json(400, { error: { message: "Invalid JSON payload: responseSchema" } }), () => json(200, answer({ rooms: 4 }))]);
    const r = await understandListing({ text: "4 xona", lang: "ru" }, { env: ENV, fetchImpl: impl });
    expect(r?.fields).toEqual({ rooms: 4 });
    expect(calls[0].body.generationConfig.responseSchema).toBeDefined();
    expect(calls[1].body.generationConfig.responseSchema).toBeUndefined();
    expect(calls[1].url).toBe(calls[0].url);
  });

  it("stops at once on a bad key and reports why; nothing is called without input or key", async () => {
    const reasons: string[] = [];
    const { impl, calls } = fakeFetch([() => json(403, { error: { message: "denied" } })]);
    expect(await understandListing({ text: "x", lang: "uz" }, { env: ENV, fetchImpl: impl, onError: (r) => reasons.push(r) })).toBeNull();
    expect(calls).toHaveLength(1);
    expect(reasons).toEqual(["http_403"]);
    expect(await understandListing({ text: "  ", lang: "uz" }, { env: ENV, fetchImpl: impl })).toBeNull();
    expect(await understandListing({ text: "x", lang: "uz" }, { env: {}, fetchImpl: impl })).toBeNull();
    expect(calls).toHaveLength(1);
  });

  it("a network failure on every model gives null", async () => {
    const impl = (async () => {
      throw new Error("offline");
    }) as unknown as typeof fetch;
    const reasons: string[] = [];
    expect(await understandListing({ text: "x", lang: "uz" }, { env: ENV, fetchImpl: impl, onError: (r) => reasons.push(r) })).toBeNull();
    expect(reasons).toEqual(["no_model_answered"]);
  });
});

describe("the listings channel", () => {
  it("accepts the channel in the usual spellings", () => {
    expect(videoChannel({ AI_IMPORT_VIDEO_CHANNEL: "@angren_uylar" })).toEqual({ chatId: "@angren_uylar", publicName: "angren_uylar", numericId: null });
    expect(videoChannel({ AI_IMPORT_VIDEO_CHANNEL: "https://t.me/angren_uylar" })?.chatId).toBe("@angren_uylar");
    expect(videoChannel({ AI_IMPORT_VIDEO_CHANNEL: "angren_uylar" })?.chatId).toBe("@angren_uylar");
    expect(videoChannel({ AI_IMPORT_VIDEO_CHANNEL: "-1001234567890" })).toEqual({ chatId: "-1001234567890", publicName: null, numericId: "1234567890" });
    expect(videoChannel({ AI_IMPORT_VIDEO_CHANNEL: "bad name" })).toBeNull();
    expect(videoChannel({})).toBeNull();
    expect(channelPostUrl({ publicName: "angren_uylar", numericId: null }, 15)).toBe("https://t.me/angren_uylar/15");
    expect(channelPostUrl({ publicName: null, numericId: "1234567890" }, 15)).toBe("https://t.me/c/1234567890/15");
  });

  const env = { TELEGRAM_BOT_TOKEN: "123:abc", AI_IMPORT_VIDEO_CHANNEL: "@angren_uylar" };

  it("posts the video by its file_id and returns the post's link", async () => {
    const { impl, calls } = fakeFetch([() => json(200, { ok: true, result: { message_id: 42 } })]);
    expect(await postVideoToChannel({ fileId: "vid-1", caption: "🏠 Sotiladi" }, { env, fetchImpl: impl })).toEqual({ ok: true, url: "https://t.me/angren_uylar/42", messageId: 42 });
    expect(calls[0].url).toMatch(/\/sendVideo$/);
    expect(calls[0].body).toMatchObject({ chat_id: "@angren_uylar", video: "vid-1", caption: "🏠 Sotiladi", supports_streaming: true });
  });

  it("a video sent as a file is posted as a document; missing rights are not retried", async () => {
    const doc = fakeFetch([() => json(400, { ok: false, description: "Bad Request: can't use file of type Document as Video" }), () => json(200, { ok: true, result: { message_id: 7 } })]);
    expect(await postVideoToChannel({ fileId: "doc-1", caption: "x" }, { env, fetchImpl: doc.impl })).toMatchObject({ ok: true, messageId: 7 });
    expect(doc.calls[1].url).toMatch(/\/sendDocument$/);
    expect(doc.calls[1].body.document).toBe("doc-1");

    const rights = fakeFetch([() => json(400, { ok: false, description: "Bad Request: not enough rights to send videos to the chat" })]);
    expect(await postVideoToChannel({ fileId: "v", caption: "x" }, { env, fetchImpl: rights.impl })).toMatchObject({ ok: false });
    expect(rights.calls).toHaveLength(1);
    expect(await postVideoToChannel({ fileId: "v", caption: "x" }, { env: { TELEGRAM_BOT_TOKEN: "1:a" }, fetchImpl: rights.impl })).toEqual({ ok: false, error: "no_channel" });
  });

  it("the caption has the listing facts and no phone number", () => {
    const caption = channelCaption({ property_type: "apartment", deal_type: "sale", rooms: 3, area_sqm: 75, floor: 4, total_floors: 9, renovation: "euro", price: 55000, currency: "USD", address: "5-mavze", contact_phone: "+998901112233" });
    expect(caption).toBe("🏠 Sotiladi: Kvartira, 3 xonali\n📍 5-mavze\n📐 75 m² · 4/9-qavat · yevro ta’mir\n💵 55 000 $\n\n🌐 angrenestate.uz");
    expect(caption).not.toContain("998");
    expect(channelCaption({ property_type: "house_yard", deal_type: "rent", price: 3_000_000, currency: "UZS", price_negotiable: true })).toContain("💵 3 000 000 so‘m / oy (kelishiladi)");
  });

  it("the property gets the video link; only an analysable video goes to the worker", () => {
    expect(draftToPropertyInput({ property_type: "apartment" }, [], "https://t.me/angren_uylar/42").video_url).toBe("https://t.me/angren_uylar/42");
    expect(draftToPropertyInput({ property_type: "apartment" }, []).video_url).toBeUndefined();
    expect(isAnalysableVideo({ size: 8_000_000, duration: 40 })).toBe(true);
    expect(isAnalysableVideo({ size: 30_000_000, duration: 40 })).toBe(false);
    expect(isAnalysableVideo({ size: 8_000_000, duration: 400 })).toBe(false);
    expect(isAnalysableVideo({})).toBe(true);
  });
});
