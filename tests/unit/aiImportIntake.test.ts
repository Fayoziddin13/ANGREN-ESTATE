import { beforeEach, describe, expect, it } from "vitest";
import {
  continueAfterRegistration,
  handleIntakeCallback,
  handleIntakeMessage,
  requestVideo,
  startIntake,
  type DraftInput,
  type IntakeContext,
  type IntakeDeps,
  type IntakeMedia,
  type IntakeSession,
  type IntakeStore,
  type IntakeUser,
  type NewJobInput,
  type UnderstoodMessage,
} from "@/lib/aiImport/intake";
import { T } from "@/lib/aiImport/botTexts";
import { MAX_INTAKE_MEDIA, type ImportJobStatus } from "@/lib/aiImport/core";

/** In-memory store with the same contract as the Supabase one (see src/lib/aiImport/store.ts). */
class FakeStore implements IntakeStore {
  sessions = new Map<number, IntakeSession>();
  jobs: Array<NewJobInput & { id: string }> = [];
  media: Array<IntakeMedia & { job_id: string }> = [];
  drafts = new Map<string, DraftInput>();
  logs: Array<{ jobId: string | null; event: string }> = [];
  async getSession(u: number) {
    const s = this.sessions.get(u);
    return s ? JSON.parse(JSON.stringify(s)) : null;
  }
  async startSession(u: number, step: any, data: any, jobId: string | null = null) {
    this.sessions.set(u, { step, data, media: [], job_id: jobId });
  }
  async saveSession(u: number, step: any, data: any) {
    const s = this.sessions.get(u);
    if (s) this.sessions.set(u, { ...s, step, data });
  }
  async clearSession(u: number) {
    this.sessions.delete(u);
  }
  async appendMedia(u: number, m: IntakeMedia) {
    const s = this.sessions.get(u);
    if (!s) return -1;
    if (s.media.some((x) => x.file_unique_id === m.file_unique_id)) return s.media.length;
    if (s.media.length >= MAX_INTAKE_MEDIA) return -2;
    s.media.push(m);
    return s.media.length;
  }
  async findJobByShortcode(code: string) {
    const j = this.jobs.find((x) => x.source_shortcode === code);
    return j ? { id: j.id } : null;
  }
  async createJob(input: NewJobInput) {
    if (input.source_shortcode && this.jobs.some((j) => j.source_shortcode === input.source_shortcode)) {
      return { duplicateOf: this.jobs.find((j) => j.source_shortcode === input.source_shortcode)!.id };
    }
    const id = `job-${this.jobs.length + 1}`;
    this.jobs.push({ ...input, id });
    return { id };
  }
  async addJobMedia(jobId: string, list: IntakeMedia[]) {
    const dup = this.media.filter((m) => m.job_id !== jobId && list.some((x) => x.kind === "video" && x.file_unique_id === m.file_unique_id)).map((m) => m.job_id);
    let added = 0;
    for (const m of list) {
      if (this.media.some((x) => x.job_id === jobId && x.file_unique_id === m.file_unique_id)) continue;
      this.media.push({ ...m, job_id: jobId });
      added++;
    }
    return { added, duplicateVideoJobs: Array.from(new Set(dup)) };
  }
  async setJobStatus(jobId: string, to: ImportJobStatus, from: ImportJobStatus[]) {
    const j = this.jobs.find((x) => x.id === jobId);
    if (!j || !from.includes(j.status)) return false;
    j.status = to;
    return true;
  }
  async saveDraft(jobId: string, d: DraftInput) {
    this.drafts.set(jobId, d);
  }
  async findSimilarJobs() {
    return [];
  }
  async log(jobId: string | null, _level: string, event: string) {
    this.logs.push({ jobId, event });
  }
}

const UID = 5550001;
const ctx: IntakeContext = { chatId: UID, userId: UID, from: { username: "tester", first_name: "Test", last_name: "User" } };

let store: FakeStore;
let sent: Array<{ text: string; markup?: any }>;
let user: IntakeUser;
let accountBlocked: boolean;
let allowed: boolean;
let notified: number;
let queuedJobs: string[];
/** Gemini stand-in: null = «not configured» (no understand dep), otherwise the next answers. */
let gemini: null | ((input: { text?: string | null; voice?: unknown; lang: string }) => UnderstoodMessage | null);
let geminiCalls: Array<{ text?: string | null; voice?: unknown }>;

function deps(): IntakeDeps {
  return {
    store,
    bot: { send: async (_c, text, markup) => void sent.push({ text, markup }) },
    getUser: async () => user,
    resolveAccount: async () => ({ accountId: accountBlocked ? null : "acc-1", blocked: accountBlocked }),
    allowSubmission: async () => allowed,
    notifyAdmin: async () => void notified++,
    onQueued: async (jobId) => void queuedJobs.push(jobId),
    ...(gemini
      ? {
          understand: async (input: { text?: string | null; voice?: unknown; lang: "uz" | "ru" }) => {
            geminiCalls.push({ text: input.text, voice: input.voice });
            return gemini!(input);
          },
        }
      : {}),
  };
}
const last = () => sent[sent.length - 1];
const say = (text: string) => handleIntakeMessage(deps(), ctx, { text });
const tap = (data: string) => handleIntakeCallback(deps(), ctx, data);

beforeEach(() => {
  store = new FakeStore();
  sent = [];
  user = { registered: true, phone: "+998901112233", blocked: false, lang: "uz" };
  accountBlocked = false;
  allowed = true;
  notified = 0;
  queuedJobs = [];
  gemini = null;
  geminiCalls = [];
});

const REEL = "https://www.instagram.com/reel/C9xYz12AbCd/?igsh=xyz";
const VOICE = { voice: { file_id: "voice1", file_unique_id: "vu-voice1", duration: 25, mime_type: "audio/ogg" } };
const PHOTO = { photo: [{ file_id: "p-small", file_unique_id: "pu1s", width: 90, height: 90 }, { file_id: "p1", file_unique_id: "pu1", width: 1280, height: 960 }] };
const VIDEO = { video: { file_id: "v1", file_unique_id: "vu1", file_size: 8_000_000, duration: 40, mime_type: "video/mp4" } };
const BIG_VIDEO = { video: { file_id: "v-big", file_unique_id: "vu-big", file_size: 300_000_000, duration: 400, mime_type: "video/mp4" } };
const POINT = { location: { latitude: 41.0167, longitude: 70.1436 } };
const HEARD = "Sotiladi, beshinchi mavzeda uch xonali kvartira, to'rtinchi qavat, narxi ellik besh ming dollar";
const FLAT = { property_type: "apartment", deal_type: "sale", rooms: 3, price: 55000, currency: "USD", floor: 4, address: "5-mavze" } as const;
const step = async () => (await store.getSession(UID))?.step;
const texts = () => sent.map((m) => m.text);

/** start → link → description (text) → ✅ → no media → location skipped: an application without a video. */
async function quickApplication(link = true) {
  await tap("tg_ariza");
  if (link) await say(REEL);
  else await tap("tgi:link:skip");
  await say("Sotiladi 2 xonali kvartira 45000$ 3-mavze");
  await tap("tgi:info:ok");
  await tap("tgi:media:done");
  await say("⏭ O‘tkazib yuborish");
  return store.jobs[store.jobs.length - 1];
}

describe("access", () => {
  it("an unregistered user is asked to share the phone and cannot continue", async () => {
    user = { registered: false, phone: null, blocked: false, lang: "uz" };
    await tap("tg_ariza");
    expect(last().text).toBe(T.registrationNeeded("uz"));
    expect(last().markup.keyboard[0][0].request_contact).toBe(true);
    expect(await step()).toBe("await_registration");
    // Any answer or Instagram link is refused until the contact is shared.
    await say(REEL);
    expect(store.jobs).toHaveLength(0);
    expect(last().text).toBe(T.registrationNeeded("uz"));
  });
  it("continues after the phone is verified", async () => {
    user = { registered: false, phone: null, blocked: false, lang: "uz" };
    await tap("tg_ariza");
    user = { registered: true, phone: "+998901112233", blocked: false, lang: "uz" };
    expect(await continueAfterRegistration(deps(), ctx)).toBe(true);
    expect(await step()).toBe("link");
    expect(last().text).toBe(T.askLink("uz").text);
  });
  it("blocked users (bot registry or customer account) are refused", async () => {
    user.blocked = true;
    await tap("tg_ariza");
    expect(last().text).toBe(T.blocked("uz"));
    user.blocked = false;
    accountBlocked = true;
    await tap("tg_ariza");
    expect(last().text).toBe(T.blocked("uz"));
    expect(await store.getSession(UID)).toBeNull();
  });
  it("messages without an application are left to the existing bot", async () => {
    expect(await say("salom")).toBe(false);
  });
  it("a /command ends the application and falls through", async () => {
    await tap("tg_ariza");
    expect(await say("/start")).toBe(false);
    expect(await store.getSession(UID)).toBeNull();
  });
  it("cancel ends it at any step", async () => {
    await tap("tg_ariza");
    await say(REEL);
    await tap("tgi:cancel");
    expect(last().text).toBe(T.cancelled("uz"));
    expect(await store.getSession(UID)).toBeNull();
    expect(store.jobs).toHaveLength(0);
  });
});

describe("the conversation: link → what the seller says → confirm → photos or video → location", () => {
  it("a voice note is understood, confirmed and sent to the admin with the photos and the map point", async () => {
    gemini = () => ({ fields: { ...FLAT }, transcript: HEARD, engine: "gemini:test" });
    await tap("tg_ariza");
    expect(last().text).toBe(T.askLink("uz").text);
    await say(REEL);
    expect(texts()).toContain(T.linkAccepted("uz"));
    expect(last().text).toBe(T.askInfo("uz").text);
    expect(await step()).toBe("info");

    await handleIntakeMessage(deps(), ctx, VOICE);
    expect(geminiCalls[0].voice).toMatchObject({ file_id: "voice1", mime: "audio/ogg", duration: 25 });
    expect(texts()).toContain(T.thinking("uz"));
    expect(last().text).toContain("Men shunday tushundim");
    expect(last().text).toContain("Kvartira");
    expect(last().text).toContain("55 000");
    expect(last().text).toContain(HEARD);
    // The verified phone of the registration is the contact; no question about it.
    expect(last().text).toContain("+998901112233");
    expect(last().markup.inline_keyboard[0][0].callback_data).toBe("tgi:info:ok");
    expect(last().markup.inline_keyboard[1][0].callback_data).toBe("tgi:info:fix");
    expect(await step()).toBe("info_confirm");

    await tap("tgi:info:ok");
    // Type, deal and price are known: straight to the photos.
    expect(last().text).toBe(T.askMedia("uz").text);
    await handleIntakeMessage(deps(), ctx, PHOTO);
    expect(last().text).toBe(T.mediaAck("uz", 1));
    await tap("tgi:media:done");
    expect(last().text).toBe(T.askLocation("uz").text);
    expect(last().markup.keyboard[0][0].request_location).toBe(true);
    expect(store.jobs).toHaveLength(0);

    await handleIntakeMessage(deps(), ctx, POINT);
    expect(store.jobs).toHaveLength(1);
    const job = store.jobs[0];
    expect(job).toMatchObject({
      source: "instagram", status: "draft_ready", source_url: "https://www.instagram.com/reel/C9xYz12AbCd/", source_shortcode: "C9xYz12AbCd",
      property_type: "apartment", deal_type: "sale", contact_phone: "+998901112233", phone_verified: true, account_id: "acc-1",
      user_location: { lat: 41.0167, lng: 70.1436 },
    });
    expect(job.user_data).toMatchObject({ info_text: HEARD, voice_notes: 1, extractor: "gemini:test" });
    expect((job.user_data as any).answers).toMatchObject({ ...FLAT, latitude: 41.0167, longitude: 70.1436 });
    const draft = store.drafts.get(job.id)!;
    expect(draft.fields).toMatchObject({ ...FLAT, contact_phone: "+998901112233", latitude: 41.0167 });
    expect(draft.field_sources.price).toBe("user");
    expect(draft.source_text).toBe(HEARD);
    expect(draft.extractor).toBe("gemini:test");
    expect(store.media).toEqual([expect.objectContaining({ kind: "photo", file_id: "p1", job_id: job.id })]);
    expect(last().text).toBe(T.submitted("uz"));
    expect(notified).toBe(1);
    expect(queuedJobs).toEqual([]);
    expect(await store.getSession(UID)).toBeNull();
  });

  it("text without a link is read by the rules when Gemini is not set up", async () => {
    const job = await quickApplication(false);
    expect(job).toMatchObject({ source: "telegram_form", status: "draft_ready", source_url: null, property_type: "apartment", deal_type: "sale" });
    expect(store.drafts.get(job.id)!.fields).toMatchObject({ property_type: "apartment", deal_type: "sale", rooms: 2, price: 45000, currency: "USD" });
    expect(job.user_data).toMatchObject({ info_text: "Sotiladi 2 xonali kvartira 45000$ 3-mavze", extractor: "rules" });
  });

  it("a description typed instead of the link skips the link", async () => {
    gemini = ({ text }) => ({ fields: text?.includes("2 xonali") ? { property_type: "apartment", deal_type: "sale", rooms: 2, price: 45000, currency: "USD" } : {}, engine: "gemini:test" });
    await tap("tg_ariza");
    await say("Sotiladi 2 xonali kvartira 45000$");
    expect(await step()).toBe("info_confirm");
    expect(geminiCalls).toHaveLength(1);
  });

  it("a link with the description in one message reads both", async () => {
    await tap("tg_ariza");
    await say(`${REEL} Sotiladi 3 xonali kvartira 55000$`);
    expect(texts()).toContain(T.linkAccepted("uz"));
    expect(await step()).toBe("info_confirm");
    expect(last().text).toContain("55 000");
  });

  it("a correction (text or voice) changes only what it names", async () => {
    let call = 0;
    gemini = () => (call++ === 0 ? { fields: { ...FLAT }, transcript: HEARD, engine: "gemini:test" } : { fields: { price: 52000, currency: "USD" }, transcript: "narxi ellik ikki ming", engine: "gemini:test" });
    await tap("tg_ariza");
    await say(REEL);
    await handleIntakeMessage(deps(), ctx, VOICE);
    await tap("tgi:info:fix");
    expect(last().text).toBe(T.askFix("uz"));
    await handleIntakeMessage(deps(), ctx, { voice: { file_id: "voice2", file_unique_id: "vu-voice2", duration: 4 } });
    expect(last().text).toContain("52 000");
    expect(last().text).toContain("Xonalar: 3");
    await tap("tgi:info:ok");
    await tap("tgi:media:done");
    await handleIntakeMessage(deps(), ctx, POINT);
    const job = store.jobs[0];
    expect((job.user_data as any).answers).toMatchObject({ price: 52000, rooms: 3, floor: 4 });
    expect((job.user_data as any).info_text).toBe(`${HEARD}\n\nnarxi ellik ikki ming`);
  });

  it("only a missing type, deal or price is asked, with buttons", async () => {
    gemini = () => ({ fields: { rooms: 2, area_sqm: 60 }, engine: "gemini:test" });
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say("2 xonali, 60 kvadrat");
    await tap("tgi:info:ok");
    expect(texts()).toContain(T.missingIntro("uz"));
    expect(last().text).toBe(T.askType("uz").text);
    await tap("tgi:type:apartment");
    expect(last().text).toBe(T.askDeal("uz").text);
    await tap("tgi:deal:rent");
    expect(last().text).toBe(T.askPrice("uz", true).text);
    await say("300$");
    expect(last().text).toBe(T.askMedia("uz").text);
    await tap("tgi:media:done");
    await say("⏭ O‘tkazib yuborish");
    expect(store.jobs[0]).toMatchObject({ property_type: "apartment", deal_type: "rent" });
    expect(store.drafts.get(store.jobs[0].id)!.fields).toMatchObject({ rooms: 2, area_sqm: 60, price: 300, currency: "USD" });
  });

  it("a price without a currency asks the currency; the price can be skipped", async () => {
    gemini = () => ({ fields: { property_type: "land", deal_type: "sale" }, engine: "gemini:test" });
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say("yer sotiladi");
    await tap("tgi:info:ok");
    await say("45000");
    expect(last().text).toBe(T.askCurrency("uz").text);
    await tap("tgi:cur:USD");
    expect(last().text).toBe(T.askMedia("uz").text);

    store = new FakeStore();
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say("yer sotiladi");
    await tap("tgi:info:ok");
    await tap("tgi:skip");
    expect(last().text).toBe(T.askMedia("uz").text);
  });

  it("without Gemini a voice note is refused politely and text still works", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await handleIntakeMessage(deps(), ctx, VOICE);
    expect(last().text).toBe(T.voiceUnavailable("uz"));
    expect(texts()).not.toContain(T.thinking("uz"));
    expect(await step()).toBe("info");
  });

  it("when Gemini fails, text falls back to the rules and a voice note asks for text", async () => {
    gemini = () => null;
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await handleIntakeMessage(deps(), ctx, VOICE);
    expect(last().text).toBe(T.voiceUnavailable("uz"));
    await say("Sotiladi 2 xonali kvartira 45000$");
    expect(await step()).toBe("info_confirm");
    expect(last().text).toContain("45 000");
  });

  it("too long a voice note and a message with nothing about the property are refused", async () => {
    gemini = () => ({ fields: {}, engine: "gemini:test" });
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await handleIntakeMessage(deps(), ctx, { voice: { file_id: "long", file_unique_id: "long", duration: 600 } });
    expect(last().text).toBe(T.voiceTooLong("uz"));
    expect(geminiCalls).toHaveLength(0);
    await say("salom");
    expect(last().text).toBe(T.notUnderstood("uz"));
    expect(await step()).toBe("info");
  });

  it("details added at the location step bring the seller back there after confirming", async () => {
    let call = 0;
    gemini = () => (call++ === 0 ? { fields: { ...FLAT }, engine: "gemini:test" } : { fields: { renovation: "euro" }, transcript: "yevro ta'mir", engine: "gemini:test" });
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say("3 xonali kvartira sotiladi 55000$");
    await tap("tgi:info:ok");
    await tap("tgi:media:done");
    expect(last().text).toBe(T.askLocation("uz").text);
    await handleIntakeMessage(deps(), ctx, VOICE);
    expect(last().text).toContain("yevro");
    await tap("tgi:info:ok");
    expect(last().text).toBe(T.askLocation("uz").text);
    await handleIntakeMessage(deps(), ctx, POINT);
    expect((store.jobs[0].user_data as any).answers).toMatchObject({ renovation: "euro", rooms: 3 });
  });

  it("an application of the earlier questionnaire continues as a description", async () => {
    await store.startSession(UID, "rooms" as any, { lang: "uz", property_type: "apartment" });
    await say("Sotiladi 3 xonali 55000$");
    expect(await step()).toBe("info_confirm");
    await tap("tgi:rooms:3"); // a stale button of the old questionnaire: ignored
    expect(await step()).toBe("info_confirm");
  });

  it("ignores a stale button from an earlier question", async () => {
    await tap("tg_ariza");
    await tap("tgi:type:land");
    expect(await step()).toBe("link");
    expect(sent).toHaveLength(1);
  });

  it("speaks Russian to a Russian user", async () => {
    user.lang = "ru";
    await tap("tg_ariza");
    expect(last().text).toBe(T.askLink("ru").text);
    await say(REEL);
    expect(texts()).toContain(T.linkAccepted("ru"));
    expect(last().text).toBe(T.askInfo("ru").text);
  });
});

describe("photos and video", () => {
  it("a video sends the application to the cloud analysis first", async () => {
    gemini = () => ({ fields: { ...FLAT }, engine: "gemini:test" });
    await tap("tg_ariza");
    await say(REEL);
    await say("3 xonali kvartira sotiladi 55000$");
    await tap("tgi:info:ok");
    await handleIntakeMessage(deps(), ctx, VIDEO);
    await tap("tgi:media:done");
    await handleIntakeMessage(deps(), ctx, POINT);
    const job = store.jobs[0];
    expect(job.status).toBe("queued");
    expect(queuedJobs).toEqual([job.id]);
    expect(store.media).toEqual([expect.objectContaining({ kind: "video", file_id: "v1", job_id: job.id })]);
  });

  it("a video over 20 MB is kept for the listing but not analysed", async () => {
    gemini = () => ({ fields: { ...FLAT }, engine: "gemini:test" });
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say("3 xonali kvartira sotiladi 55000$");
    await tap("tgi:info:ok");
    await handleIntakeMessage(deps(), ctx, BIG_VIDEO);
    expect(last().text).toBe(T.mediaAck("uz", 1));
    await tap("tgi:media:done");
    await say("⏭ O‘tkazib yuborish");
    const job = store.jobs[0];
    expect(job.status).toBe("draft_ready");
    expect(queuedJobs).toEqual([]);
    expect(store.media[0]).toMatchObject({ kind: "video", file_id: "v-big" });
    expect(store.logs.some((l) => l.event === "video_not_analysed")).toBe(true);
  });

  it("refuses a wrong format and a video over the limits", async () => {
    await tap("tg_ariza");
    await handleIntakeMessage(deps(), ctx, { document: { file_id: "d1", file_unique_id: "du1", mime_type: "application/pdf" } });
    expect(last().text).toBe(T.videoBadFormat("uz"));
    await handleIntakeMessage(deps(), ctx, { video: { file_id: "huge", file_unique_id: "huge", file_size: 2_500_000_000, mime_type: "video/mp4" } });
    expect(last().text).toContain("2384");
    await handleIntakeMessage(deps(), ctx, { video: { file_id: "long", file_unique_id: "long", duration: 1500, mime_type: "video/mp4" } });
    expect(last().text).toBe(T.videoTooLong("uz"));
  });

  it("an album is acknowledged once; «tayyor» typed works like the button", async () => {
    await tap("tg_ariza");
    await say(REEL);
    await say("Sotiladi 2 xonali kvartira 45000$");
    await tap("tgi:info:ok");
    const before = sent.length;
    await handleIntakeMessage(deps(), ctx, { ...PHOTO, media_group_id: "g1" });
    await handleIntakeMessage(deps(), ctx, { photo: [{ file_id: "p2", file_unique_id: "pu2" }], media_group_id: "g1" });
    expect(sent.length).toBe(before + 1);
    await say("tayyor");
    expect(last().text).toBe(T.askLocation("uz").text);
  });
});

describe("links, duplicates and limits", () => {
  it("the same link is not processed twice", async () => {
    await quickApplication();
    await tap("tg_ariza");
    await say("https://instagram.com/reel/C9xYz12AbCd");
    expect(store.jobs).toHaveLength(1);
    expect(last().text).toBe(T.instagramDuplicate("uz"));
    expect(store.logs.some((l) => l.event === "duplicate_link")).toBe(true);
  });

  it("profile links are refused", async () => {
    await tap("tg_ariza");
    await say("https://www.instagram.com/angren_estate/");
    expect(last().text).toBe(T.instagramNotPost("uz"));
    expect(await step()).toBe("link");
  });

  it("the daily limit is checked when the application is sent", async () => {
    allowed = false;
    await quickApplication();
    expect(store.jobs).toHaveLength(0);
    expect(last().text).toBe(T.rateLimited("uz"));
  });
});

describe("the admin asks for the video of an application that came without one", () => {
  it("the request reopens the chat and the next video goes to that job and the analysis", async () => {
    const created = await quickApplication();
    expect(created.status).toBe("draft_ready");
    const job = { id: created.id, userId: UID, chatId: UID, lang: "uz" as const, url: created.source_url };

    expect(await requestVideo(deps(), job, "admin")).toBe("sent");
    expect(last().text).toBe(T.videoRequested("uz", job.url).text);
    expect(await store.getSession(UID)).toMatchObject({ step: "await_video", job_id: job.id });
    expect(store.logs.some((l) => l.event === "video_requested")).toBe(true);

    await handleIntakeMessage(deps(), ctx, VIDEO);
    expect(store.jobs[0].status).toBe("queued");
    expect(queuedJobs).toEqual([job.id]);
    expect(store.media).toEqual([expect.objectContaining({ kind: "video", job_id: job.id })]);
    expect(last().text).toBe(T.videoQueued("uz"));
    expect(await store.getSession(UID)).toBeNull();
  });

  it("skipping is logged", async () => {
    const created = await quickApplication();
    await requestVideo(deps(), { id: created.id, userId: UID, chatId: UID, lang: "uz", url: null }, "admin");
    await tap("tgi:vid:skip");
    expect(store.logs.some((l) => l.event === "video_skipped")).toBe(true);
    expect(await store.getSession(UID)).toBeNull();
  });

  it("does not interrupt a user who is filling in another application", async () => {
    const created = await quickApplication();
    await tap("tg_ariza");
    const before = sent.length;
    expect(await requestVideo(deps(), { id: created.id, userId: UID, chatId: UID, lang: "uz", url: null }, "admin")).toBe("busy");
    expect(sent.length).toBe(before);
  });

  it("when Telegram does not deliver the message, no waiting state is left behind", async () => {
    const created = await quickApplication();
    const failing = { ...deps(), bot: { send: async () => false } };
    expect(await requestVideo(failing, { id: created.id, userId: UID, chatId: UID, lang: "uz", url: null }, "admin")).toBe("send_failed");
    expect(await store.getSession(UID)).toBeNull();
    expect(store.logs.some((l) => l.event === "video_request_failed")).toBe(true);
  });

  it("a failing start of the analysis does not break the conversation", async () => {
    const created = await quickApplication();
    await requestVideo(deps(), { id: created.id, userId: UID, chatId: UID, lang: "uz", url: null }, "admin");
    const d = { ...deps(), onQueued: async () => { throw new Error("github down"); } };
    await handleIntakeMessage(d, ctx, VIDEO);
    expect(store.jobs[0].status).toBe("queued");
    expect(last().text).toBe(T.videoQueued("uz"));
  });
});
