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

function deps(): IntakeDeps {
  return {
    store,
    bot: { send: async (_c, text, markup) => void sent.push({ text, markup }) },
    getUser: async () => user,
    resolveAccount: async () => ({ accountId: accountBlocked ? null : "acc-1", blocked: accountBlocked }),
    allowSubmission: async () => allowed,
    notifyAdmin: async () => void notified++,
    onQueued: async (jobId) => void queuedJobs.push(jobId),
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
});

describe("access", () => {
  it("an unregistered user is asked to share the phone and cannot continue", async () => {
    user = { registered: false, phone: null, blocked: false, lang: "uz" };
    await tap("tg_ariza");
    expect(last().text).toBe(T.registrationNeeded("uz"));
    expect(last().markup.keyboard[0][0].request_contact).toBe(true);
    expect((await store.getSession(UID))?.step).toBe("await_registration");
    // Any answer or Instagram link is refused until the contact is shared.
    await say("https://www.instagram.com/reel/AbCdEf12345/");
    expect(store.jobs).toHaveLength(0);
    expect(last().text).toBe(T.registrationNeeded("uz"));
  });
  it("continues after the phone is verified", async () => {
    user = { registered: false, phone: null, blocked: false, lang: "uz" };
    await tap("tg_ariza");
    user = { registered: true, phone: "+998901112233", blocked: false, lang: "uz" };
    expect(await continueAfterRegistration(deps(), ctx)).toBe(true);
    expect((await store.getSession(UID))?.step).toBe("type");
    expect(last().text).toBe(T.askType("uz").text);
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
});

describe("Scenario A — the questionnaire", () => {
  it("asks the site's categories and collects an apartment", async () => {
    await tap("tg_ariza");
    const typeButtons = last().markup.inline_keyboard.flat().map((b: any) => b.callback_data);
    expect(typeButtons).toEqual(expect.arrayContaining(["tgi:type:apartment", "tgi:type:house_yard", "tgi:type:land", "tgi:type:commercial", "tgi:type:new_build", "tgi:type:other"]));
    await tap("tgi:type:apartment");
    expect(last().text).toBe(T.askDeal("uz").text);
    await tap("tgi:deal:sale");
    await say("55 000$");
    await say("3");
    await say("75");
    await say("4/9");
    await tap("tgi:ren:euro");
    await say("6-mavze, 12-uy");
    await handleIntakeMessage(deps(), ctx, { location: { latitude: 41.01, longitude: 70.08 } });
    await tap("tgi:phone:own");
    await say("Yangi ta'mirlangan, mebel bilan");
    await handleIntakeMessage(deps(), ctx, { photo: [{ file_id: "f1s", file_unique_id: "u1s" }, { file_id: "f1", file_unique_id: "u1", width: 1280, height: 960 }] });
    await tap("tgi:media:done");
    expect((await store.getSession(UID))?.step).toBe("confirm");
    await tap("tgi:confirm");

    expect(store.jobs).toHaveLength(1);
    const job = store.jobs[0];
    expect(job).toMatchObject({ source: "telegram_form", status: "draft_ready", property_type: "apartment", deal_type: "sale", phone_verified: true, contact_phone: "+998901112233", account_id: "acc-1" });
    expect(job.user_location).toEqual({ lat: 41.01, lng: 70.08 });
    const draft = store.drafts.get(job.id)!;
    expect(draft.fields).toMatchObject({ price: 55000, currency: "USD", rooms: 3, area_sqm: 75, floor: 4, total_floors: 9, renovation: "euro", address: "6-mavze, 12-uy" });
    expect(draft.extractor).toBe("form");
    expect(store.media).toEqual([expect.objectContaining({ kind: "photo", file_id: "f1", job_id: job.id })]);
    expect(last().text).toBe(T.submitted("uz"));
    expect(await store.getSession(UID)).toBeNull();
    expect(notified).toBe(1);
  });
  it("land skips rooms and floors; answers can be skipped", async () => {
    await tap("tg_ariza");
    await tap("tgi:type:land");
    await tap("tgi:deal:sale");
    await tap("tgi:skip");
    expect((await store.getSession(UID))?.step).toBe("area");
    await say("8");
    expect((await store.getSession(UID))?.data.area_sotikh).toBe(8);
    expect((await store.getSession(UID))?.step).toBe("address");
  });
  it("rejects a video over the Telegram limit and a wrong format", async () => {
    await tap("tg_ariza");
    await handleIntakeMessage(deps(), ctx, { video: { file_id: "v", file_unique_id: "vu", file_size: 25 * 1024 * 1024, duration: 30, mime_type: "video/mp4" } });
    expect(last().text).toBe(T.videoTooBig("uz", 25));
    await handleIntakeMessage(deps(), ctx, { document: { file_id: "d", file_unique_id: "du", mime_type: "application/pdf" } });
    expect(last().text).toBe(T.videoBadFormat("uz"));
    expect((await store.getSession(UID))?.media).toHaveLength(0);
  });
  it("ignores a stale button from an earlier question", async () => {
    await tap("tg_ariza");
    await tap("tgi:type:apartment");
    const before = sent.length;
    await tap("tgi:type:land");
    expect(sent.length).toBe(before);
    expect((await store.getSession(UID))?.data.property_type).toBe("apartment");
  });
});

describe("Scenario B — an Instagram link at any step", () => {
  const REEL = "https://www.instagram.com/reel/C9xYz12AbCd/?igsh=xyz";

  it("stops the questions, saves the link and answers, and replies with the agreed text", async () => {
    await tap("tg_ariza");
    await tap("tgi:type:apartment");
    await tap("tgi:deal:sale");
    await say(`Mana e'lon ${REEL} 3 xonali, 52000$`);

    expect(store.jobs).toHaveLength(1);
    const job = store.jobs[0];
    expect(job).toMatchObject({
      source: "instagram", status: "new", source_url: "https://www.instagram.com/reel/C9xYz12AbCd/", source_shortcode: "C9xYz12AbCd",
      telegram_user_id: UID, telegram_username: "tester", property_type: "apartment", deal_type: "sale", account_id: "acc-1",
    });
    expect((job.user_data as any).stopped_at_step).toBe("price");
    expect(sent.some((m) => m.text === "✅ Ma’lumot qabul qilindi! Obyekt ma’lumotlari tahlil uchun qabul qilindi. Administrator tekshirib chiqadi.")).toBe(true);
    const draft = store.drafts.get(job.id)!;
    expect(draft.fields).toMatchObject({ property_type: "apartment", deal_type: "sale", rooms: 3, price: 52000 });
    expect(draft.unknown_fields).toEqual(expect.arrayContaining(["area_sqm", "address", "location"]));
    // The rest of the form is not forced: the bot only offers to send the video.
    expect(last().text).toBe(T.askVideo("uz").text);
    expect((await store.getSession(UID))?.step).toBe("await_video");
  });

  it("a video sent afterwards is attached and queued for analysis", async () => {
    await tap("tg_ariza");
    await say(REEL);
    await handleIntakeMessage(deps(), ctx, { video: { file_id: "vid1", file_unique_id: "vu1", file_size: 8_000_000, duration: 40, mime_type: "video/mp4" } });
    const job = store.jobs[0];
    expect(job.status).toBe("queued");
    expect(store.media).toEqual([expect.objectContaining({ kind: "video", file_id: "vid1", job_id: job.id })]);
    expect(last().text).toBe(T.videoQueued("uz"));
    expect(await store.getSession(UID)).toBeNull();
  });

  it("a video sent before the link makes the job go straight to the queue", async () => {
    await tap("tg_ariza");
    await handleIntakeMessage(deps(), ctx, { video: { file_id: "vid2", file_unique_id: "vu2", file_size: 5_000_000, duration: 20, mime_type: "video/mp4" } });
    await say(REEL);
    expect(store.jobs[0].status).toBe("queued");
    expect(store.media[0]).toMatchObject({ kind: "video", job_id: store.jobs[0].id });
  });

  it("the same link is not processed twice", async () => {
    await tap("tg_ariza");
    await say(REEL);
    await tap("tg_ariza");
    await say("https://instagram.com/reel/C9xYz12AbCd");
    expect(store.jobs).toHaveLength(1);
    expect(last().text).toBe(T.instagramDuplicate("uz"));
    expect(store.logs.some((l) => l.event === "duplicate_link")).toBe(true);
  });

  it("profile links are refused; the rate limit is respected", async () => {
    await tap("tg_ariza");
    await say("https://www.instagram.com/angren_estate/");
    expect(last().text).toBe(T.instagramNotPost("uz"));
    allowed = false;
    await say(REEL);
    expect(store.jobs).toHaveLength(0);
    expect(last().text).toBe(T.rateLimited("uz"));
  });

  it("speaks Russian to a Russian user", async () => {
    user.lang = "ru";
    await tap("tg_ariza");
    expect(last().text).toBe(T.askType("ru").text);
    await say(REEL);
    expect(sent.some((m) => m.text === T.instagramAccepted("ru"))).toBe(true);
  });
});

describe("the admin asks for the video of an Instagram application", () => {
  const REEL = "https://www.instagram.com/reel/C9xYz12AbCd/";
  async function linkOnly() {
    await tap("tg_ariza");
    await say(REEL);
    await tap("tgi:vid:skip");
    const job = store.jobs[0];
    return { id: job.id, userId: UID, chatId: UID, lang: "uz" as const, url: job.source_url };
  }

  it("skipping the video is logged; the request reopens the chat and the next video goes to that job", async () => {
    const job = await linkOnly();
    expect(store.logs.some((l) => l.event === "video_skipped")).toBe(true);
    expect(await store.getSession(UID)).toBeNull();

    expect(await requestVideo(deps(), job, "admin")).toBe("sent");
    expect(last().text).toBe(T.videoRequested("uz", REEL).text);
    expect(last().text).toContain(REEL);
    expect(await store.getSession(UID)).toMatchObject({ step: "await_video", job_id: job.id });
    expect(store.logs.some((l) => l.event === "video_requested")).toBe(true);

    await handleIntakeMessage(deps(), ctx, { video: { file_id: "vid9", file_unique_id: "vu9", file_size: 9_000_000, duration: 45, mime_type: "video/mp4" } });
    expect(store.jobs[0].status).toBe("queued");
    expect(store.media).toEqual([expect.objectContaining({ kind: "video", job_id: job.id })]);
    expect(last().text).toBe(T.videoQueued("uz"));
    expect(await store.getSession(UID)).toBeNull();
  });

  it("does not interrupt a user who is filling in another application", async () => {
    const job = await linkOnly();
    await tap("tg_ariza");
    const before = sent.length;
    expect(await requestVideo(deps(), job, "admin")).toBe("busy");
    expect(sent.length).toBe(before);
    expect((await store.getSession(UID))?.job_id ?? null).toBeNull();
  });

  it("asking again while the bot already waits for that video is fine", async () => {
    const job = await linkOnly();
    expect(await requestVideo(deps(), job, "admin")).toBe("sent");
    expect(await requestVideo(deps(), job, "admin")).toBe("sent");
    expect(await store.getSession(UID)).toMatchObject({ step: "await_video", job_id: job.id });
  });

  it("when Telegram does not deliver the message, no waiting state is left behind", async () => {
    const job = await linkOnly();
    const failing = { ...deps(), bot: { send: async () => false } };
    expect(await requestVideo(failing, job, "admin")).toBe("send_failed");
    expect(await store.getSession(UID)).toBeNull();
    expect(store.logs.some((l) => l.event === "video_request_failed")).toBe(true);
  });

  it("speaks the user's language", async () => {
    const job = await linkOnly();
    await requestVideo(deps(), { ...job, lang: "ru" }, "admin");
    expect(last().text).toBe(T.videoRequested("ru", REEL).text);
  });
});

describe("the cloud analysis starts when a video is queued", () => {
  const REEL = "https://www.instagram.com/reel/C9xYz12AbCd/";
  const VIDEO = { video: { file_id: "v1", file_unique_id: "u1", file_size: 6_000_000, duration: 30, mime_type: "video/mp4" } };

  it("a link alone does not start it; the video sent afterwards does", async () => {
    await tap("tg_ariza");
    await say(REEL);
    expect(queuedJobs).toEqual([]);
    await handleIntakeMessage(deps(), ctx, VIDEO);
    expect(queuedJobs).toEqual([store.jobs[0].id]);
  });

  it("a video sent before the link starts it once", async () => {
    await tap("tg_ariza");
    await handleIntakeMessage(deps(), ctx, VIDEO);
    await say(REEL);
    expect(queuedJobs).toEqual([store.jobs[0].id]);
  });

  it("a questionnaire without a link never starts it", async () => {
    await tap("tg_ariza");
    await handleIntakeMessage(deps(), ctx, VIDEO);
    expect(queuedJobs).toEqual([]);
  });

  it("a failing start does not break the conversation", async () => {
    await tap("tg_ariza");
    await say(REEL);
    const d = { ...deps(), onQueued: async () => { throw new Error("github down"); } };
    await handleIntakeMessage(d, ctx, VIDEO);
    expect(store.jobs[0].status).toBe("queued");
    expect(last().text).toBe(T.videoQueued("uz"));
  });
});
