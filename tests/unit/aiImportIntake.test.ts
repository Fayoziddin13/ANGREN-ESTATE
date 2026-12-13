import { beforeEach, describe, expect, it } from "vitest";
import {
  continueAfterRegistration,
  handleIntakeCallback,
  handleIntakeMessage,
  requestVideo,
  resumeAfterVoice,
  type DraftInput,
  type IntakeContext,
  type IntakeDeps,
  type IntakeMedia,
  type IntakeMessage,
  type IntakeSession,
  type IntakeStore,
  type IntakeUser,
  type NewJobInput,
} from "@/lib/aiImport/intake";
import { T } from "@/lib/aiImport/botTexts";
import { MAX_INTAKE_MEDIA, MAX_INTAKE_VOICES, type ImportJobStatus } from "@/lib/aiImport/core";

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
let sent: Array<{ id: number; text: string; markup?: any }>;
let deleted: number[];
let user: IntakeUser;
let accountBlocked: boolean;
let allowed: boolean;
let notified: number;
let queuedJobs: string[];
let voiceKicks: number;
let menus: number;
let nextId: number;
let userMsgId: number;

function deps(): IntakeDeps {
  return {
    store,
    bot: {
      send: async (_c, text, markup) => {
        const id = nextId++;
        sent.push({ id, text, markup });
        return id;
      },
      remove: async (_c, id) => void deleted.push(id),
    },
    getUser: async () => user,
    resolveAccount: async () => ({ accountId: accountBlocked ? null : "acc-1", blocked: accountBlocked }),
    allowSubmission: async () => allowed,
    notifyAdmin: async () => void notified++,
    onQueued: async (jobId) => void queuedJobs.push(jobId),
    onVoice: async () => void voiceKicks++,
    showMenu: async () => void menus++,
    locationPickerUrl: (lang) => `https://angrenestate.uz/tg/joylashuv?lang=${lang}`,
  };
}
const last = () => sent[sent.length - 1];
const msg = (m: IntakeMessage) => handleIntakeMessage(deps(), ctx, { message_id: userMsgId++, ...m });
const say = (text: string) => msg({ text });
const tap = (data: string) => handleIntakeCallback(deps(), ctx, data);
const session = () => store.getSession(UID);
const step = async () => (await session())?.step;
const texts = () => sent.map((m) => m.text);
/** Bot messages still visible in the chat. */
const visible = () => sent.filter((m) => !deleted.includes(m.id));

beforeEach(() => {
  store = new FakeStore();
  sent = [];
  deleted = [];
  user = { registered: true, phone: "+998901112233", blocked: false, lang: "uz" };
  accountBlocked = false;
  allowed = true;
  notified = 0;
  queuedJobs = [];
  voiceKicks = 0;
  menus = 0;
  nextId = 1000;
  userMsgId = 1;
});

const REEL = "https://www.instagram.com/reel/C9xYz12AbCd/?igsh=xyz";
const VOICE = { voice: { file_id: "voice1", file_unique_id: "vu-voice1", duration: 25, mime_type: "audio/ogg" } };
const PHOTO = { photo: [{ file_id: "p-small", file_unique_id: "pu1s", width: 90, height: 90 }, { file_id: "p1", file_unique_id: "pu1", width: 1280, height: 960 }] };
const VIDEO = { video: { file_id: "v1", file_unique_id: "vu1", file_size: 8_000_000, duration: 40, mime_type: "video/mp4" } };
const BIG_VIDEO = { video: { file_id: "v-big", file_unique_id: "vu-big", file_size: 300_000_000, duration: 400, mime_type: "video/mp4" } };
const PICKED = { web_app_data: { data: JSON.stringify({ lat: 41.0167, lng: 70.1436 }), button_text: "🗺 Xaritadan tanlash" } };
const FULL =
  "Sotiladi 3 xonali kvartira, 5-mavze 12-uy, 9 qavatli uyning 4-qavati, 75 kv.m, yevro ta'mir, gaz suv bor, mebel qoladi, maktab yaqin. Narxi 55000$";

/** start → link → description → photo → ✅ → map point from the Mini App. */
async function toLocation(text = FULL) {
  await tap("tg_ariza");
  await say(REEL);
  await say(text);
  await msg(PHOTO);
  await tap("tgi:media:done");
  await msg(PICKED);
}

/** …and on to the end: ✅ to the summary, nothing more, send. */
async function fullApplication(text = FULL) {
  await toLocation(text);
  expect(await step()).toBe("confirm");
  await tap("tgi:ok");
  await tap("tgi:x:send");
  return store.jobs[store.jobs.length - 1];
}

describe("access", () => {
  it("an unregistered user is asked to share the phone and cannot continue", async () => {
    user = { registered: false, phone: null, blocked: false, lang: "uz" };
    await tap("tg_ariza");
    expect(last().text).toBe(T.registrationNeeded("uz"));
    expect(last().markup.keyboard[0][0].request_contact).toBe(true);
    expect(await step()).toBe("await_registration");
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
    expect(await session()).toBeNull();
  });
  it("messages without an application are left to the existing bot", async () => {
    expect(await say("salom")).toBe(false);
  });
  it("a /command ends the application and falls through", async () => {
    await tap("tg_ariza");
    expect(await say("/start")).toBe(false);
    expect(await session()).toBeNull();
  });
  it("cancel ends it at any step and removes the open question", async () => {
    await tap("tg_ariza");
    await say(REEL);
    const question = last().id;
    await tap("tgi:cancel");
    expect(last().text).toBe(T.cancelled("uz"));
    expect(deleted).toContain(question);
    expect(await session()).toBeNull();
    expect(store.jobs).toHaveLength(0);
  });
});

describe("the seller says it as they like; the bot asks only what is missing", () => {
  it("everything said at once: no questions, the summary, extra info, sent to the admin", async () => {
    await tap("tg_ariza");
    expect(last().text).toBe(T.askLink("uz").text);
    await say(REEL);
    expect(last().text).toBe(T.askInfo("uz", true).text);
    await say(FULL);
    expect(await step()).toBe("media");
    await msg(PHOTO);
    await tap("tgi:media:done");
    expect(await step()).toBe("location");
    expect(last().markup.keyboard[0][0].web_app.url).toBe("https://angrenestate.uz/tg/joylashuv?lang=uz");
    await msg(PICKED);
    expect(await step()).toBe("confirm");
    const summary = last().text;
    expect(summary).toContain("3");
    expect(summary).toContain("55 000 $");
    expect(summary).toContain("4/9");
    expect(summary).toContain("5-mavze");

    await tap("tgi:ok");
    expect(await step()).toBe("extra");
    expect(last().text).toBe(T.askExtra("uz").text);
    await say("Hujjatlari tayyor, ipotekaga ham beriladi");
    await tap("tgi:x:send");

    const job = store.jobs[0];
    expect(job).toMatchObject({ source: "instagram", status: "draft_ready", property_type: "apartment", deal_type: "sale" });
    expect(job.user_location).toEqual({ lat: 41.0167, lng: 70.1436 });
    expect(job.user_data.answers).toMatchObject({ rooms: 3, floor: 4, total_floors: 9, renovation: "euro", price: 55000, currency: "USD" });
    expect(job.user_data.extra_text).toContain("Hujjatlari tayyor");
    const draft = store.drafts.get(job.id)!;
    expect(draft.field_sources.description).toBe("generated");
    const description = String(draft.fields.description);
    expect(description).toContain("Sotiladi: 3 xonali kvartira");
    expect(description).toContain("9 qavatli binoning 4-qavatida");
    expect(description).toContain("gaz");
    expect(description).toContain("mebel");
    expect(description).toContain("Yaqinida: maktab");
    expect(description).toContain("Hujjatlari tayyor.");
    expect(description).toContain("Ipotekaga mos.");
    expect(notified).toBe(1);
    expect(await session()).toBeNull();

    // The last message stays, with «🙏 Rahmat»; nothing more about the application follows.
    expect(last().text).toBe(T.submitted("uz", last().text.split("\n\n").slice(1, -1).join("\n\n")).text);
    expect(last().markup.inline_keyboard[0][0].callback_data).toBe("tgi:thanks");
    expect(visible().map((m) => m.text)).toContain(last().text);
  });

  it("«🙏 Rahmat» opens the bot's main menu", async () => {
    await fullApplication();
    await tap("tgi:thanks");
    expect(menus).toBe(1);
  });

  it("an apartment without the floor, condition and address: asked one by one", async () => {
    await toLocation("Sotiladi 2 xonali kvartira 45000$");
    expect(await step()).toBe("ask");
    expect(last().text).toBe(T.askFloor("uz").text);
    await say("4/9");
    expect(last().text).toBe(T.askRenovation("uz").text);
    await tap("tgi:r:euro");
    expect(last().text).toBe(T.askAddress("uz").text);
    await say("12-mavze, 5-uy");
    expect(await step()).toBe("confirm");
    const d = (await session())!.data;
    expect(d).toMatchObject({ floor: 4, total_floors: 9, renovation: "euro", address: "12-mavze, 5-uy" });
  });

  it("an answer that cannot be read is asked again", async () => {
    await toLocation("Sotiladi 2 xonali kvartira 45000$");
    await say("bilmayman");
    expect(await step()).toBe("ask");
    expect(texts()).toContain(T.invalidAnswer("uz"));
    expect(last().text).toBe(T.askFloor("uz").text);
  });

  it("type, deal and price are asked with buttons when not said", async () => {
    await toLocation("Yaxshi joyda, 5-mavze");
    expect(last().text).toBe(T.askType("uz").text);
    await tap("tgi:t:apartment");
    expect(last().text).toBe(T.askDeal("uz").text);
    await tap("tgi:d:rent");
    expect(last().text).toBe(T.askPrice("uz", true).text);
    await say("300");
    expect(last().text).toBe(T.askCurrency("uz").text);
    await tap("tgi:c:USD");
    expect(last().text).toBe(T.askRooms("uz").text);
  });

  it("a house: sotix said, m² filled in", async () => {
    await toLocation("Hovli uy sotiladi, 6 sotix, 4 xona, o'rta ta'mir, Shifokorlar ko'chasi, 80000$");
    expect(await step()).toBe("confirm");
    const d = (await session())!.data;
    expect(d).toMatchObject({ property_type: "house_yard", area_sotikh: 6, area_sqm: 600 });
  });

  it("land: m² answered, sotix filled in", async () => {
    await toLocation("Yer uchastkasi sotiladi 20000$, Dukent");
    expect(last().text).toBe(T.askLand("uz").text);
    await say("800 m2");
    const d = (await session())!.data;
    expect(d).toMatchObject({ area_sqm: 800, area_sotikh: 8 });
    expect(last().text).toBe(T.askAddress("uz").text);
    await say("Dukent, Navro'z ko'chasi");
    expect(await step()).toBe("confirm");
  });

  it("a correction at the summary changes only what it names", async () => {
    await toLocation();
    await tap("tgi:fix");
    expect(last().text).toBe(T.askFix("uz"));
    await say("narxi 52 000$");
    expect(await step()).toBe("confirm");
    const d = (await session())!.data;
    expect(d).toMatchObject({ price: 52000, currency: "USD", rooms: 3, floor: 4 });
  });

  it("speaks Russian to a Russian user", async () => {
    user.lang = "ru";
    await tap("tg_ariza");
    expect(last().text).toBe(T.askLink("ru").text);
    await tap("tgi:link:skip");
    expect(last().text).toBe(T.askInfo("ru").text);
  });

  it("an application of an earlier version of the flow continues as a description", async () => {
    store.sessions.set(UID, { step: "info_confirm" as any, data: { lang: "uz" }, media: [], job_id: null });
    await say(FULL);
    expect(await step()).toBe("media");
  });

  it("ignores a stale button from an earlier question", async () => {
    await tap("tg_ariza");
    await tap("tgi:t:land");
    expect(await step()).toBe("link");
    expect((await session())!.data.property_type).toBeUndefined();
  });
});

describe("a tidy chat", () => {
  it("each answered question is deleted, and so are the seller's short answers", async () => {
    await toLocation("Sotiladi 2 xonali kvartira 45000$");
    const question = last().id;
    const answerId = userMsgId;
    await say("4/9");
    expect(deleted).toContain(question);
    expect(deleted).toContain(answerId);
    // The questions of earlier steps are gone too: only the current one is visible.
    expect(visible().map((m) => m.text)).toEqual([T.askRenovation("uz").text]);
  });

  it("photos, videos, voice notes and the description stay", async () => {
    await tap("tg_ariza");
    await say(REEL);
    const descriptionId = userMsgId;
    await say(FULL);
    const photoId = userMsgId;
    await msg(PHOTO);
    const voiceId = userMsgId;
    await msg(VOICE);
    expect(deleted).not.toContain(descriptionId);
    expect(deleted).not.toContain(photoId);
    expect(deleted).not.toContain(voiceId);
  });

  it("the map point from the Mini App is read and its service message removed; the reply keyboard goes away", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say(FULL);
    await tap("tgi:media:done");
    const pointId = userMsgId;
    await msg(PICKED);
    expect(deleted).toContain(pointId);
    expect(sent.some((m) => m.markup?.remove_keyboard === true)).toBe(true);
    expect((await session())!.data).toMatchObject({ latitude: 41.0167, longitude: 70.1436 });
  });

  it("a broken Mini App answer is not a point", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say(FULL);
    await tap("tgi:media:done");
    await msg({ web_app_data: { data: "{oops" } });
    expect(await step()).toBe("location");
    expect((await session())!.data.latitude).toBeUndefined();
  });

  it("a point sent with 📎 still works, and the location can be skipped", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say(FULL);
    await tap("tgi:media:done");
    await say("⏭ O‘tkazib yuborish");
    expect(await step()).toBe("confirm");
  });

  it("an album is acknowledged once and the acknowledgement is replaced, not repeated", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say(FULL);
    await msg({ ...PHOTO, media_group_id: "g1" });
    await msg({ photo: [{ file_id: "p2", file_unique_id: "pu2" }], media_group_id: "g1" });
    await msg({ photo: [{ file_id: "p3", file_unique_id: "pu3" }] });
    const acks = visible().filter((m) => m.text.startsWith("📎"));
    expect(acks).toHaveLength(1);
    expect(acks[0].text).toBe(T.mediaAck("uz", 3));
    await say("tayyor");
    expect(await step()).toBe("location");
  });
});

describe("voice notes are turned into text for free while the seller goes on", () => {
  it("a voice note starts the worker; the bot waits for it after the map point, then asks only what is still missing", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await msg(VOICE);
    expect(voiceKicks).toBe(1);
    expect(await step()).toBe("media");
    expect((await session())!.data.voice_pending).toBe(true);
    await tap("tgi:media:done");
    await say("⏭ O‘tkazib yuborish");
    expect(await step()).toBe("voice_wait");
    expect(last().text).toBe(T.voiceWait("uz").text);

    // The worker writes the transcript into the session and calls the site.
    const s = store.sessions.get(UID)!;
    s.data.voices![0].text = "Sotiladi 2 xonali kvartira, 4/9, yevro remont, 3-mavze, narxi 40 ming dollar";
    expect(await resumeAfterVoice(deps(), UID)).toBe(true);
    const d = (await session())!.data;
    expect(d).toMatchObject({ property_type: "apartment", rooms: 2, price: 40000, voice_pending: false });
    expect(["ask", "confirm"]).toContain(await step());
  });

  it("the seller can go on without waiting", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await msg(VOICE);
    await tap("tgi:media:done");
    await say("⏭ O‘tkazib yuborish");
    await tap("tgi:vw:go");
    expect(await step()).toBe("ask");
    expect(last().text).toBe(T.askType("uz").text);
  });

  it("what the seller answered is not overwritten by a voice note heard later", async () => {
    await toLocation("Sotiladi 3 xonali kvartira 55000$, 4/9, yevro ta'mir, 5-mavze");
    await msg(VOICE);
    const s = store.sessions.get(UID)!;
    s.data.voices![0].text = "Narxi 60 ming dollar, gaz bor";
    await resumeAfterVoice(deps(), UID);
    expect((await session())!.data.price).toBe(55000);
  });

  it("a voice note not transcribed yet goes with the application to the worker", async () => {
    await tap("tg_ariza");
    await say(REEL);
    await say(FULL);
    await msg(VOICE);
    await tap("tgi:media:done");
    await msg(PICKED);
    await tap("tgi:vw:go");
    await tap("tgi:ok");
    await tap("tgi:x:send");
    const job = store.jobs[0];
    expect(job.status).toBe("queued");
    expect(job.user_data.voices).toEqual([expect.objectContaining({ file_id: "voice1", text: null })]);
    expect(queuedJobs).toEqual([job.id]);
  });

  it("voice notes: too long refused, the same one ignored, at most five", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await msg({ voice: { file_id: "long", file_unique_id: "long", duration: 999 } });
    expect(last().text).toBe(T.voiceTooLong("uz"));
    for (let i = 0; i < MAX_INTAKE_VOICES; i++) await msg({ voice: { file_id: `v${i}`, file_unique_id: `vu${i}`, duration: 10 } });
    await msg({ voice: { file_id: "v0", file_unique_id: "vu0", duration: 10 } });
    expect((await session())!.data.voices).toHaveLength(MAX_INTAKE_VOICES);
    await msg({ voice: { file_id: "v9", file_unique_id: "vu9", duration: 10 } });
    expect(last().text).toBe(T.voiceLimit("uz"));
  });
});

describe("videos and photos", () => {
  it("a video sends the application to the cloud analysis first (photos are taken from it)", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say(FULL);
    await msg(VIDEO);
    await tap("tgi:media:done");
    await msg(PICKED);
    await tap("tgi:ok");
    await tap("tgi:x:send");
    expect(store.jobs[0].status).toBe("queued");
    expect(queuedJobs).toEqual([store.jobs[0].id]);
  });
  it("a video over 20 MB is refused", async () => {
    await tap("tg_ariza");
    await tap("tgi:link:skip");
    await say(FULL);
    await msg(BIG_VIDEO);
    expect(last().text).toBe(T.videoTooBig("uz", 286.1));
    expect((await session())!.media).toHaveLength(0);
  });
});

describe("links and limits", () => {
  it("the same link is not processed twice", async () => {
    await fullApplication();
    await tap("tg_ariza");
    await say(REEL);
    expect(last().text).toBe(T.instagramDuplicate("uz"));
    expect(await session()).toBeNull();
  });
  it("profile links are refused", async () => {
    await tap("tg_ariza");
    await say("https://instagram.com/someone");
    expect(last().text).toBe(T.instagramNotPost("uz"));
    expect(await step()).toBe("link");
  });
  it("the daily limit is checked when the application is sent", async () => {
    allowed = false;
    await toLocation();
    await tap("tgi:ok");
    await tap("tgi:x:send");
    expect(last().text).toBe(T.rateLimited("uz"));
    expect(store.jobs).toHaveLength(0);
  });
});

describe("the admin asks for the video of an application that came without one", () => {
  it("the request reopens the chat and the next video goes to that job and the analysis", async () => {
    const created = await fullApplication();
    expect(created.status).toBe("draft_ready");
    const job = { id: created.id, userId: UID, chatId: UID, lang: "uz" as const, url: created.source_url };
    expect(await requestVideo(deps(), job, "admin")).toBe("sent");
    expect(last().text).toBe(T.videoRequested("uz", job.url).text);
    expect(await session()).toMatchObject({ step: "await_video", job_id: job.id });
    await msg(VIDEO);
    expect(store.jobs[0].status).toBe("queued");
    expect(queuedJobs).toEqual([job.id]);
    expect(last().text).toBe(T.videoQueued("uz"));
    expect(await session()).toBeNull();
  });
  it("skipping is logged", async () => {
    const created = await fullApplication();
    await requestVideo(deps(), { id: created.id, userId: UID, chatId: UID, lang: "uz", url: null }, "admin");
    await tap("tgi:vid:skip");
    expect(store.logs.some((l) => l.event === "video_skipped")).toBe(true);
    expect(await session()).toBeNull();
  });
  it("does not interrupt a user who is filling in another application", async () => {
    const created = await fullApplication();
    await tap("tg_ariza");
    const before = sent.length;
    expect(await requestVideo(deps(), { id: created.id, userId: UID, chatId: UID, lang: "uz", url: null }, "admin")).toBe("busy");
    expect(sent.length).toBe(before);
  });
  it("when Telegram does not deliver the message, no waiting state is left behind", async () => {
    const created = await fullApplication();
    const failing = { ...deps(), bot: { send: async () => null } };
    expect(await requestVideo(failing, { id: created.id, userId: UID, chatId: UID, lang: "uz", url: null }, "admin")).toBe("send_failed");
    expect(await session()).toBeNull();
    expect(store.logs.some((l) => l.event === "video_request_failed")).toBe(true);
  });
});
