/**
 * «📲 Telegram orqali ariza qoldirish» — the bot's application, as the owner designed it
 * (2026-12-12):
 *
 *   1. link      the Instagram Reels / post link (or «⏭ without a link»);
 *   2. info      the seller describes the property in a voice note or text, however they like;
 *   3. confirm   text is read at once by the rules extractor: the bot shows what it understood,
 *                the seller confirms or corrects; only a missing type, deal or price is asked
 *                with buttons. A voice note is kept and the bot moves on: it is transcribed for
 *                free by the cloud worker (faster-whisper) after the application is sent, and
 *                the worker then tells the seller what it understood;
 *   4. media     photos or a video (the worker takes 3–4 photos without people from the video);
 *   5. location  the map point, then the application goes to the admin panel.
 *
 * Nothing is published: the admin reviews it and converts it into a draft property. With voice
 * notes or a video the job is queued for the cloud worker first. No paid service is used.
 * All I/O goes through IntakeDeps (Telegram + database), so the flow is unit-tested.
 */
import {
  ALLOWED_VIDEO_MIME,
  MAX_INTAKE_VOICES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  MAX_VOICE_SECONDS,
  extractFromText,
  findInstagramUrl,
  isAnalysableVideo,
  mentionsInstagramWithoutPost,
  mergeCandidates,
  normalizePhoneE164,
  objectFingerprint,
  parseLooseNumber,
  summarizeFields,
  IMPORT_PROPERTY_TYPES,
  type DraftFields,
  type FieldConflict,
  type ImportDealType,
  type ImportJobStatus,
  type ImportPropertyType,
  type InstagramRef,
} from "./core";
import { INTAKE_CALLBACK_PREFIX, INTAKE_START_CALLBACK, T, TYPE_BUTTONS, isSkipText, type Lang } from "./botTexts";

export type IntakeStep =
  | "await_registration"
  | "link"
  | "info"
  | "info_confirm"
  | "type"
  | "deal"
  | "price"
  | "currency"
  | "media"
  | "location"
  | "await_video";

export interface IntakeMedia {
  kind: "photo" | "video";
  file_id: string;
  file_unique_id: string;
  thumb_file_id?: string | null;
  mime?: string | null;
  size?: number | null;
  duration?: number | null;
  width?: number | null;
  height?: number | null;
}

export interface IntakeData extends DraftFields {
  lang: Lang;
  phone_verified?: boolean;
  last_media_group?: string | null;
  source_url?: string | null;
  source_shortcode?: string | null;
  instagram_kind?: string | null;
  /** What the seller wrote, oldest first. */
  info_texts?: string[];
  /** Voice notes, transcribed by the cloud worker after the application is sent. */
  voices?: IntakeVoice[];
  extractor?: string | null;
  /** Questions the seller chose to skip (only «price» can be skipped). */
  skipped?: string[];
  /** Details added at the photo or location step: after confirming, the seller returns there. */
  resume_step?: "media" | "location" | null;
}

export interface IntakeSession {
  step: IntakeStep;
  data: IntakeData;
  media: IntakeMedia[];
  job_id?: string | null;
}

export interface IntakeUser {
  registered: boolean;
  phone: string | null;
  blocked: boolean;
  lang: Lang;
}

export interface NewJobInput {
  source: "telegram_form" | "instagram";
  status: ImportJobStatus;
  source_url?: string | null;
  source_shortcode?: string | null;
  telegram_user_id: number;
  telegram_chat_id: number;
  telegram_username?: string | null;
  telegram_name?: string | null;
  account_id?: string | null;
  contact_phone?: string | null;
  phone_verified: boolean;
  language: Lang;
  deal_type?: ImportDealType | null;
  property_type?: ImportPropertyType | null;
  user_data: Record<string, unknown>;
  user_location?: { lat: number; lng: number } | null;
}

export interface DraftInput {
  fields: DraftFields;
  confidence: Record<string, number>;
  field_sources: Record<string, string>;
  unknown_fields: string[];
  conflicts: FieldConflict[];
  source_text?: string | null;
  extractor: string;
  possible_duplicates?: Array<{ id: string; status?: string; kind?: string }>;
  fingerprint?: string | null;
  duplicate_of?: string | null;
}

export interface IntakeStore {
  getSession(userId: number): Promise<IntakeSession | null>;
  /** New session (media and job reset). */
  startSession(userId: number, step: IntakeStep, data: IntakeData, jobId?: string | null): Promise<void>;
  /** Update step / answers (never touches the media list). */
  saveSession(userId: number, step: IntakeStep, data: IntakeData): Promise<void>;
  clearSession(userId: number): Promise<void>;
  /** Atomic append; returns the new count, -1 without a session, -2 at the limit. */
  appendMedia(userId: number, media: IntakeMedia): Promise<number>;
  findJobByShortcode(shortcode: string): Promise<{ id: string } | null>;
  createJob(input: NewJobInput): Promise<{ id: string } | { duplicateOf: string }>;
  addJobMedia(jobId: string, media: IntakeMedia[]): Promise<{ added: number; duplicateVideoJobs: string[] }>;
  setJobStatus(jobId: string, to: ImportJobStatus, from: ImportJobStatus[]): Promise<boolean>;
  saveDraft(jobId: string, draft: DraftInput): Promise<void>;
  findSimilarJobs(fields: DraftFields, excludeJobId: string): Promise<Array<{ id: string; status?: string; kind?: string }>>;
  log(jobId: string | null, level: "info" | "warn" | "error", event: string, message?: string | null, details?: Record<string, unknown> | null): Promise<void>;
}

export interface IntakeBot {
  /** Resolves false when Telegram refused the message (e.g. the user blocked the bot). */
  send(chatId: number, text: string, markup?: unknown): Promise<boolean | void>;
}

export interface IntakeContext {
  chatId: number;
  userId: number;
  from: { username?: string | null; first_name?: string | null; last_name?: string | null; language_code?: string | null };
}

export interface IntakeVoice {
  file_id: string;
  file_unique_id: string;
  duration?: number | null;
  mime?: string | null;
  size?: number | null;
}

export interface IntakeDeps {
  store: IntakeStore;
  bot: IntakeBot;
  getUser(userId: number): Promise<IntakeUser>;
  resolveAccount(ctx: IntakeContext, user: IntakeUser): Promise<{ accountId: string | null; blocked: boolean }>;
  allowSubmission(userId: number): Promise<boolean>;
  notifyAdmin?(info: { jobId: string; source: "telegram_form" | "instagram"; url?: string | null; data: IntakeData; ctx: IntakeContext; phone: string | null }): Promise<void>;
  /** A job was just queued for analysis (starts the cloud worker). Must not throw. */
  onQueued?(jobId: string): Promise<void>;
}

/** Subset of a Telegram Message the flow reads. */
export interface IntakeMessage {
  text?: string;
  caption?: string;
  media_group_id?: string;
  photo?: Array<{ file_id: string; file_unique_id: string; width?: number; height?: number; file_size?: number }>;
  video?: { file_id: string; file_unique_id: string; duration?: number; width?: number; height?: number; mime_type?: string; file_size?: number; thumbnail?: { file_id: string }; thumb?: { file_id: string } };
  video_note?: { file_id: string; file_unique_id: string; duration?: number; length?: number; file_size?: number; thumbnail?: { file_id: string } };
  document?: { file_id: string; file_unique_id: string; mime_type?: string; file_size?: number; file_name?: string; thumbnail?: { file_id: string } };
  voice?: { file_id: string; file_unique_id: string; duration?: number; mime_type?: string; file_size?: number };
  audio?: { file_id: string; file_unique_id: string; duration?: number; mime_type?: string; file_size?: number };
  location?: { latitude: number; longitude: number };
  venue?: { location: { latitude: number; longitude: number }; title?: string; address?: string };
}

const MAX_INFO_TEXTS = 12;
const DONE_TEXTS = ["tayyor", "готово", "done", "✅ tayyor", "✅ готово"];

// ------------------------------------------------------------- answers ---

const ANSWER_KEYS: Array<keyof DraftFields> = [
  "property_type", "deal_type", "price", "currency", "price_negotiable", "rooms", "area_sqm", "area_sotikh",
  "floor", "total_floors", "renovation", "address", "description", "contact_phone", "latitude", "longitude",
];

export function sessionFields(data: IntakeData): DraftFields {
  const out: DraftFields = {};
  for (const k of ANSWER_KEYS) {
    const v = data[k];
    if (v !== undefined && v !== null && v !== "") (out as Record<string, unknown>)[k] = v;
  }
  if (out.price === undefined) delete out.currency;
  return out;
}

/**
 * Fields from one message go over the earlier ones: a later message is a correction
 * («narxi 52 000»). The description is only replaced by a longer one, so a short correction
 * does not wipe the seller's details. Returns how many fields the message carried.
 */
export function applyFields(d: IntakeData, fields: DraftFields): number {
  let n = 0;
  for (const k of ANSWER_KEYS) {
    if (k === "latitude" || k === "longitude" || k === "description") continue;
    const v = fields[k];
    if (v === undefined || v === null || v === "") continue;
    (d as unknown as Record<string, unknown>)[k] = v;
    n++;
  }
  if (fields.price !== undefined && !fields.currency && !d.currency) delete d.currency;
  if (fields.description && fields.description.length > (d.description || "").length) {
    d.description = fields.description.slice(0, 2000);
    n++;
  }
  return n;
}

export function summarize(data: IntakeData, opts: { phone?: string | null } = {}): string {
  return summarizeFields(sessionFields(data), data.lang, opts);
}

function fullName(ctx: IntakeContext): string | null {
  return [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || null;
}

// --------------------------------------------------------- parsing ---

function parsePrice(text: string): { amount?: number; currency?: "USD" | "UZS"; negotiable?: boolean } | null {
  const cands = extractFromText(text, "user");
  const neg = cands.some((c) => c.field === "price_negotiable");
  const price = cands
    .filter((c) => c.field === "price")
    .sort((a, b) => b.confidence - a.confidence)[0];
  if (price && price.confidence >= 0.6) {
    const v = price.value as { amount: number; currency: "USD" | "UZS" };
    return { amount: v.amount, currency: v.currency, negotiable: neg };
  }
  const bare = /^\s*([\d\s.,]+)\s*$/.exec(text);
  if (bare) {
    const n = parseLooseNumber(bare[1]);
    if (n && n > 0) return { amount: Math.round(n), negotiable: neg };
  }
  if (neg) return { negotiable: true };
  return null;
}

function mediaFromMessage(msg: IntakeMessage): { media?: IntakeMedia; error?: "too_big" | "too_long" | "bad_format" } | null {
  if (msg.photo && msg.photo.length) {
    const p = msg.photo[msg.photo.length - 1];
    return { media: { kind: "photo", file_id: p.file_id, file_unique_id: p.file_unique_id, width: p.width ?? null, height: p.height ?? null, size: p.file_size ?? null, mime: "image/jpeg" } };
  }
  const v = msg.video;
  const vn = msg.video_note;
  const doc = msg.document;
  const asVideo =
    v ? { ...v, mime: v.mime_type || "video/mp4", thumb: v.thumbnail?.file_id || v.thumb?.file_id || null }
    : vn ? { file_id: vn.file_id, file_unique_id: vn.file_unique_id, duration: vn.duration, width: vn.length, height: vn.length, file_size: vn.file_size, mime: "video/mp4", thumb: vn.thumbnail?.file_id || null }
    : doc && (doc.mime_type || "").startsWith("video/") ? { file_id: doc.file_id, file_unique_id: doc.file_unique_id, file_size: doc.file_size, mime: doc.mime_type || "video/mp4", thumb: doc.thumbnail?.file_id || null, duration: undefined, width: undefined, height: undefined }
    : null;
  if (asVideo) {
    if (!ALLOWED_VIDEO_MIME.includes(String(asVideo.mime).toLowerCase())) return { error: "bad_format" };
    if (asVideo.file_size && asVideo.file_size > MAX_VIDEO_BYTES) return { error: "too_big", media: { kind: "video", file_id: "", file_unique_id: "", size: asVideo.file_size } };
    if (asVideo.duration && asVideo.duration > MAX_VIDEO_SECONDS) return { error: "too_long" };
    return {
      media: {
        kind: "video",
        file_id: asVideo.file_id,
        file_unique_id: asVideo.file_unique_id,
        thumb_file_id: asVideo.thumb,
        mime: asVideo.mime,
        size: asVideo.file_size ?? null,
        duration: asVideo.duration ?? null,
        width: asVideo.width ?? null,
        height: asVideo.height ?? null,
      },
    };
  }
  if (doc) {
    const mime = (doc.mime_type || "").toLowerCase();
    if (mime === "image/jpeg" || mime === "image/png" || mime === "image/webp") {
      if (doc.file_size && doc.file_size > 10 * 1024 * 1024) return { error: "too_big", media: { kind: "photo", file_id: "", file_unique_id: "", size: doc.file_size } };
      return { media: { kind: "photo", file_id: doc.file_id, file_unique_id: doc.file_unique_id, size: doc.file_size ?? null, mime } };
    }
    return { error: "bad_format" };
  }
  return null;
}

function voiceFromMessage(msg: IntakeMessage): IntakeVoice | null {
  const a = msg.voice || (msg.audio && /^audio\//.test(msg.audio.mime_type || "audio/") ? msg.audio : null);
  if (!a) return null;
  return { file_id: a.file_id, file_unique_id: a.file_unique_id, duration: a.duration ?? null, mime: a.mime_type || "audio/ogg", size: a.file_size ?? null };
}

async function reportMediaError(deps: IntakeDeps, ctx: IntakeContext, lang: Lang, r: { media?: IntakeMedia; error?: string }) {
  if (r.error === "too_big") await deps.bot.send(ctx.chatId, T.videoTooBig(lang, Math.round(((r.media?.size || 0) / 1024 / 1024) * 10) / 10));
  else if (r.error === "too_long") await deps.bot.send(ctx.chatId, T.videoTooLong(lang));
  else await deps.bot.send(ctx.chatId, T.videoBadFormat(lang));
}

// --------------------------------------------------------------- steps ---

const send = (deps: IntakeDeps, ctx: IntakeContext, m: { text: string; markup?: unknown }) => deps.bot.send(ctx.chatId, m.text, m.markup);

async function goTo(deps: IntakeDeps, ctx: IntakeContext, step: IntakeStep, d: IntakeData) {
  await deps.store.saveSession(ctx.userId, step, d);
  const lang = d.lang;
  switch (step) {
    case "info":
      return send(deps, ctx, T.askInfo(lang));
    case "type":
      await deps.bot.send(ctx.chatId, T.missingIntro(lang));
      return send(deps, ctx, T.askType(lang));
    case "deal":
      await deps.bot.send(ctx.chatId, T.missingIntro(lang));
      return send(deps, ctx, T.askDeal(lang));
    case "price":
      await deps.bot.send(ctx.chatId, T.missingIntro(lang));
      return send(deps, ctx, T.askPrice(lang, d.deal_type === "rent"));
    case "currency":
      return send(deps, ctx, T.askCurrency(lang));
    case "media":
      return send(deps, ctx, T.askMedia(lang));
    case "location":
      return send(deps, ctx, T.askLocation(lang));
    default:
      return;
  }
}

/** After the seller confirmed what the bot understood: ask only what a listing cannot do without. */
export function missingStep(d: IntakeData): IntakeStep {
  if (!d.property_type) return "type";
  if (!d.deal_type) return "deal";
  if (!d.price && !d.price_negotiable && !(d.skipped || []).includes("price")) return "price";
  if (d.price && !d.currency) return "currency";
  return d.resume_step || "media";
}

async function afterInfo(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData) {
  await goTo(deps, ctx, missingStep(d), d);
}

/**
 * One text message → fields (rules extractor) → «Men shunday tushundim» with ✅ / ✏️.
 */
async function takeInfo(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData, input: { text: string }, from?: IntakeStep) {
  const lang = d.lang;
  if (from === "media" || from === "location") d.resume_step = from;
  const fields = mergeCandidates(extractFromText(input.text, "user_text")).fields;
  const said = input.text.trim();
  if (said) d.info_texts = [...(d.info_texts || []), said.slice(0, 2000)].slice(-MAX_INFO_TEXTS);
  d.extractor = "rules";
  const found = applyFields(d, fields);
  if (!found && !sessionFields(d).property_type && !sessionFields(d).price) {
    await deps.store.saveSession(ctx.userId, "info", d);
    await deps.bot.send(ctx.chatId, T.notUnderstood(lang));
    return;
  }
  await deps.store.saveSession(ctx.userId, "info_confirm", d);
  const user = await deps.getUser(ctx.userId);
  await send(deps, ctx, T.understood(lang, summarize(d, { phone: user.phone })));
}

/**
 * A voice note is kept for the cloud worker, which transcribes it for free (faster-whisper)
 * after the application is sent; the seller does not wait for it. From the first steps the bot
 * goes on to the photos; at the photo or location step it stays there.
 */
async function takeVoice(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData, voice: IntakeVoice, step: IntakeStep) {
  const lang = d.lang;
  if ((voice.duration && voice.duration > MAX_VOICE_SECONDS) || (voice.size && voice.size > MAX_VIDEO_BYTES)) {
    await deps.bot.send(ctx.chatId, T.voiceTooLong(lang));
    return;
  }
  const voices = d.voices || [];
  if (voices.some((v) => v.file_unique_id === voice.file_unique_id)) return;
  if (voices.length >= MAX_INTAKE_VOICES) {
    await deps.bot.send(ctx.chatId, T.voiceLimit(lang));
    return;
  }
  d.voices = [...voices, voice];
  const next: IntakeStep = step === "media" || step === "location" ? step : d.resume_step || "media";
  await deps.bot.send(ctx.chatId, T.voiceAccepted(lang, d.voices.length));
  await goTo(deps, ctx, next, d);
}

// ------------------------------------------------------- entry points ---

/** The main-menu button. Registration (phone via Contact Share) and the block status are checked first. */
export async function startIntake(deps: IntakeDeps, ctx: IntakeContext): Promise<void> {
  const user = await deps.getUser(ctx.userId);
  const lang = user.lang;
  if (user.blocked) {
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.blocked(lang));
    return;
  }
  if (!user.registered) {
    await deps.store.startSession(ctx.userId, "await_registration", { lang });
    await deps.bot.send(ctx.chatId, T.registrationNeeded(lang), T.contactKeyboard(lang));
    return;
  }
  const account = await deps.resolveAccount(ctx, user);
  if (account.blocked) {
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.blocked(lang));
    return;
  }
  await deps.store.startSession(ctx.userId, "link", { lang });
  await send(deps, ctx, T.askLink(lang));
}

/** Called after a successful Contact Share: continue an application that waited for registration. */
export async function continueAfterRegistration(deps: IntakeDeps, ctx: IntakeContext): Promise<boolean> {
  const session = await deps.store.getSession(ctx.userId);
  if (!session || session.step !== "await_registration") return false;
  await startIntake(deps, ctx);
  return true;
}

/** Inline buttons of the flow (callback_data "tg_ariza" or "tgi:*"). Returns false when not ours. */
export async function handleIntakeCallback(deps: IntakeDeps, ctx: IntakeContext, data: string): Promise<boolean> {
  if (data === INTAKE_START_CALLBACK) {
    await startIntake(deps, ctx);
    return true;
  }
  if (!data.startsWith(INTAKE_CALLBACK_PREFIX)) return false;
  const [action, value] = data.slice(INTAKE_CALLBACK_PREFIX.length).split(":");
  const session = await deps.store.getSession(ctx.userId);
  if (!session) {
    const user = await deps.getUser(ctx.userId);
    await deps.bot.send(ctx.chatId, T.expired(user.lang));
    return true;
  }
  const d: IntakeData = { ...session.data };
  const lang = d.lang;

  if (action === "cancel") {
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.cancelled(lang), { remove_keyboard: true });
    return true;
  }
  // A stale button from an earlier question (or from the old questionnaire): ignore it quietly.
  const expect: Record<string, IntakeStep[]> = {
    link: ["link"], info: ["info_confirm"], type: ["type"], deal: ["deal"], cur: ["currency"], skip: ["price"],
    media: ["media"], vid: ["await_video"],
  };
  if (!expect[action] || !expect[action].includes(session.step)) return true;

  switch (action) {
    case "link":
      await goTo(deps, ctx, "info", d);
      return true;
    case "info":
      if (value === "fix") {
        await deps.bot.send(ctx.chatId, T.askFix(lang));
        return true;
      }
      await afterInfo(deps, ctx, d);
      return true;
    case "type":
      if (!IMPORT_PROPERTY_TYPES.includes(value as ImportPropertyType)) return true;
      d.property_type = value as ImportPropertyType;
      await afterInfo(deps, ctx, d);
      return true;
    case "deal":
      if (value !== "sale" && value !== "rent") return true;
      d.deal_type = value;
      await afterInfo(deps, ctx, d);
      return true;
    case "cur":
      if (value !== "USD" && value !== "UZS") return true;
      d.currency = value;
      await afterInfo(deps, ctx, d);
      return true;
    case "skip":
      d.skipped = Array.from(new Set([...(d.skipped || []), "price"]));
      await afterInfo(deps, ctx, d);
      return true;
    case "media":
      await goTo(deps, ctx, "location", d);
      return true;
    case "vid":
      if (session.job_id) await deps.store.log(session.job_id, "info", "video_skipped", "the user finished without sending the video", null);
      await deps.store.clearSession(ctx.userId);
      await deps.bot.send(ctx.chatId, T.finished(lang));
      return true;
  }
  return true;
}

/**
 * A message from a user with an active application. Returns false when the message is not
 * part of the flow (no session, or a /command), so the existing bot logic handles it.
 */
export async function handleIntakeMessage(deps: IntakeDeps, ctx: IntakeContext, msg: IntakeMessage): Promise<boolean> {
  const session = await deps.store.getSession(ctx.userId);
  if (!session) return false;
  let text = (msg.text || msg.caption || "").trim();
  if (text.startsWith("/")) {
    await deps.store.clearSession(ctx.userId);
    return false;
  }
  const d: IntakeData = { ...session.data };
  const lang = d.lang;
  // Sessions of the earlier step-by-step questionnaire continue as «info».
  const step: IntakeStep = (KNOWN_STEPS as string[]).includes(session.step) ? session.step : "info";

  if (step === "await_registration") {
    await deps.bot.send(ctx.chatId, T.registrationNeeded(lang), T.contactKeyboard(lang));
    return true;
  }
  if (step === "await_video") {
    await handleAwaitVideo(deps, ctx, session, msg, text);
    return true;
  }

  // The Instagram link: asked first, accepted at any step.
  const ig = findInstagramUrl(text);
  if (ig) {
    if (d.source_shortcode !== ig.shortcode) {
      const existing = await deps.store.findJobByShortcode(ig.shortcode);
      if (existing) {
        await deps.store.log(existing.id, "info", "duplicate_link", "the same Instagram link was sent again", { telegram_user_id: ctx.userId });
        await deps.store.clearSession(ctx.userId);
        await deps.bot.send(ctx.chatId, T.instagramDuplicate(lang), { remove_keyboard: true });
        return true;
      }
      d.source_url = ig.url;
      d.source_shortcode = ig.shortcode;
      d.instagram_kind = ig.kind;
    }
    await deps.bot.send(ctx.chatId, T.linkAccepted(lang));
    text = text.replace(/\S*(?:instagram\.com|instagr\.am)\/\S*/gi, "").trim();
    // A link with a description in the same message: read the description too.
    if (text.split(/\s+/).length >= 3 && (step === "link" || step === "info" || step === "info_confirm")) {
      await takeInfo(deps, ctx, d, { text });
      return true;
    }
    if (step === "link") await goTo(deps, ctx, "info", d);
    else await deps.store.saveSession(ctx.userId, step, d);
    return true;
  }
  if (mentionsInstagramWithoutPost(text)) {
    await deps.bot.send(ctx.chatId, T.instagramNotPost(lang));
    return true;
  }

  const loc = msg.location || msg.venue?.location;
  if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) {
    d.latitude = loc.latitude;
    d.longitude = loc.longitude;
    if (step === "location") {
      await submit(deps, ctx, { ...session, data: d });
    } else {
      await deps.store.saveSession(ctx.userId, step, d);
      await deps.bot.send(ctx.chatId, T.locationSaved(lang));
    }
    return true;
  }

  const media = mediaFromMessage(msg);
  if (media) {
    if (media.error) {
      await reportMediaError(deps, ctx, lang, media);
      return true;
    }
    const n = await deps.store.appendMedia(ctx.userId, media.media!);
    if (n === -2) {
      await deps.bot.send(ctx.chatId, T.mediaLimit(lang));
      return true;
    }
    if (n === -1) {
      await deps.bot.send(ctx.chatId, T.expired(lang));
      return true;
    }
    // One acknowledgement per album, not one per photo.
    if (!msg.media_group_id || d.last_media_group !== msg.media_group_id) {
      d.last_media_group = msg.media_group_id || null;
      await deps.store.saveSession(ctx.userId, step, d);
      await deps.bot.send(ctx.chatId, T.mediaAck(lang, n), step === "media" ? T.mediaDoneButton(lang) : undefined);
    }
    // A caption under a photo or video in the first steps is a description too.
    if (text.split(/\s+/).length >= 3 && (step === "link" || step === "info")) await takeInfo(deps, ctx, d, { text });
    return true;
  }

  // A voice note at any step is a description or a correction, read later by the cloud worker.
  const voice = voiceFromMessage(msg);
  if (voice) {
    await takeVoice(deps, ctx, d, voice, step);
    return true;
  }

  if (!text) return true;

  switch (step) {
    case "link":
    case "info":
    case "info_confirm":
      await takeInfo(deps, ctx, d, { text });
      return true;
    case "type": {
      const hit =
        TYPE_BUTTONS.find((b) => b.uz.toLowerCase().includes(text.toLowerCase()) || b.ru.toLowerCase().includes(text.toLowerCase()))?.type ||
        (extractFromText(text, "user").find((c) => c.field === "property_type")?.value as ImportPropertyType | undefined);
      if (!hit) {
        await deps.bot.send(ctx.chatId, T.useButtons(lang));
        return true;
      }
      d.property_type = hit;
      await afterInfo(deps, ctx, d);
      return true;
    }
    case "deal": {
      const deal = extractFromText(text, "user").find((c) => c.field === "deal_type")?.value as ImportDealType | undefined;
      if (!deal) {
        await deps.bot.send(ctx.chatId, T.useButtons(lang));
        return true;
      }
      d.deal_type = deal;
      await afterInfo(deps, ctx, d);
      return true;
    }
    case "price": {
      if (isSkipText(text)) {
        d.skipped = Array.from(new Set([...(d.skipped || []), "price"]));
        await afterInfo(deps, ctx, d);
        return true;
      }
      const p = parsePrice(text);
      if (!p || (!p.amount && !p.negotiable)) {
        await deps.bot.send(ctx.chatId, T.invalidPrice(lang));
        return true;
      }
      if (p.amount) d.price = p.amount;
      if (p.negotiable) d.price_negotiable = true;
      if (p.currency) d.currency = p.currency;
      await afterInfo(deps, ctx, d);
      return true;
    }
    case "currency": {
      const t = text.toLowerCase();
      const cur = /\$|usd|долл|dollar/.test(t) ? "USD" : /so'm|so‘m|сум|сўм|uzs|sum/.test(t) ? "UZS" : null;
      if (!cur) {
        await deps.bot.send(ctx.chatId, T.useButtons(lang));
        return true;
      }
      d.currency = cur;
      await afterInfo(deps, ctx, d);
      return true;
    }
    case "media":
      if (DONE_TEXTS.includes(text.toLowerCase())) {
        await goTo(deps, ctx, "location", d);
        return true;
      }
      await takeInfo(deps, ctx, d, { text }, step);
      return true;
    case "location":
      if (isSkipText(text)) {
        await submit(deps, ctx, { ...session, data: d });
        return true;
      }
      if (text.split(/\s+/).length >= 3) {
        await takeInfo(deps, ctx, d, { text }, step);
        return true;
      }
      await deps.bot.send(ctx.chatId, T.askLocation(lang).text, T.askLocation(lang).markup);
      return true;
    default:
      await deps.bot.send(ctx.chatId, T.useButtons(lang));
      return true;
  }
}

const KNOWN_STEPS: IntakeStep[] = ["await_registration", "link", "info", "info_confirm", "type", "deal", "price", "currency", "media", "location", "await_video"];

// ------------------------------------------------------------- jobs ---

async function checkAllowed(deps: IntakeDeps, ctx: IntakeContext, lang: Lang): Promise<{ ok: boolean; user?: IntakeUser; accountId?: string | null }> {
  const user = await deps.getUser(ctx.userId);
  if (user.blocked) {
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.blocked(lang));
    return { ok: false };
  }
  if (!user.registered) {
    await deps.store.startSession(ctx.userId, "await_registration", { lang });
    await deps.bot.send(ctx.chatId, T.registrationNeeded(lang), T.contactKeyboard(lang));
    return { ok: false };
  }
  const account = await deps.resolveAccount(ctx, user);
  if (account.blocked) {
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.blocked(lang));
    return { ok: false };
  }
  if (!(await deps.allowSubmission(ctx.userId))) {
    await deps.bot.send(ctx.chatId, T.rateLimited(lang));
    return { ok: false };
  }
  return { ok: true, user, accountId: account.accountId };
}

function locationOf(d: IntakeData): { lat: number; lng: number } | null {
  return Number.isFinite(d.latitude) && Number.isFinite(d.longitude) ? { lat: d.latitude as number, lng: d.longitude as number } : null;
}

/**
 * The end of the conversation: the application goes to the admin panel. The seller's confirmed
 * answers are trusted fields; voice notes or a video send the job to the cloud worker first
 * (speech → fields, 3–4 photos from the video), otherwise the draft is ready at once.
 */
async function submit(deps: IntakeDeps, ctx: IntakeContext, session: IntakeSession) {
  const d = session.data;
  const lang = d.lang;
  const allowed = await checkAllowed(deps, ctx, lang);
  if (!allowed.ok) return;
  const answers = sessionFields(d);
  const userPhone = allowed.user?.phone || null;
  const contactPhone = answers.contact_phone || userPhone;
  const phoneVerified = answers.contact_phone ? Boolean(userPhone && normalizePhoneE164(userPhone) === answers.contact_phone) : Boolean(userPhone);
  const videos = session.media.filter((m) => m.kind === "video");
  const analysableVideo = videos.some((m) => isAnalysableVideo(m));
  const voices = (d.voices || []).slice(0, MAX_INTAKE_VOICES);
  const analysable = analysableVideo || voices.length > 0;
  const infoText = (d.info_texts || []).join("\n\n") || null;

  const created = await deps.store.createJob({
    source: d.source_url ? "instagram" : "telegram_form",
    status: analysable ? "queued" : "draft_ready",
    source_url: d.source_url || null,
    source_shortcode: d.source_shortcode || null,
    telegram_user_id: ctx.userId,
    telegram_chat_id: ctx.chatId,
    telegram_username: ctx.from.username || null,
    telegram_name: fullName(ctx),
    account_id: allowed.accountId || null,
    contact_phone: contactPhone,
    phone_verified: phoneVerified,
    language: lang,
    deal_type: d.deal_type || null,
    property_type: d.property_type || null,
    user_data: {
      answers,
      info_text: infoText,
      voices: voices.map((v) => ({ file_id: v.file_id, file_unique_id: v.file_unique_id, duration: v.duration ?? null, size: v.size ?? null, mime: v.mime ?? null })),
      voice_notes: voices.length,
      extractor: d.extractor || null,
      instagram_kind: d.instagram_kind || null,
    },
    user_location: locationOf(d),
  });
  if ("duplicateOf" in created) {
    await deps.store.log(created.duplicateOf, "info", "duplicate_link", "the same Instagram link was sent again", { telegram_user_id: ctx.userId });
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.instagramDuplicate(lang), { remove_keyboard: true });
    return;
  }
  const jobId = created.id;
  if (session.media.length) {
    const res = await deps.store.addJobMedia(jobId, session.media);
    if (res.duplicateVideoJobs.length) {
      await deps.store.log(jobId, "warn", "duplicate_video", "this video was already sent with another application", { jobs: res.duplicateVideoJobs });
    }
  }
  if (videos.length && !analysableVideo) {
    await deps.store.log(jobId, "warn", "video_not_analysed", "the video is over 20 MB or 3 minutes: no photos can be taken from it", null);
  }
  const merged = mergeCandidates([], { user: { ...answers, contact_phone: contactPhone || undefined } });
  const similar = await deps.store.findSimilarJobs(merged.fields, jobId).catch(() => []);
  await deps.store.saveDraft(jobId, {
    ...merged,
    source_text: infoText,
    extractor: d.extractor || "form",
    possible_duplicates: similar,
    fingerprint: objectFingerprint(merged.fields),
    duplicate_of: similar.find((s) => s.kind !== "property")?.id || null,
  });
  await deps.store.log(jobId, "info", "created", "application submitted from the bot", {
    media: session.media.length,
    voice_notes: voices.length,
    has_link: Boolean(d.source_url),
    analysable_video: analysableVideo,
  });
  await deps.store.clearSession(ctx.userId);
  await deps.bot.send(ctx.chatId, T.submitted(lang, analysable), { remove_keyboard: true });
  if (analysable) await deps.onQueued?.(jobId).catch(() => {});
  await deps.notifyAdmin?.({ jobId, source: d.source_url ? "instagram" : "telegram_form", url: d.source_url || null, data: d, ctx, phone: contactPhone }).catch(() => {});
}

async function handleAwaitVideo(deps: IntakeDeps, ctx: IntakeContext, session: IntakeSession, msg: IntakeMessage, text: string) {
  const lang = session.data.lang;
  const jobId = session.job_id;
  if (!jobId) {
    await deps.store.clearSession(ctx.userId);
    return;
  }
  const media = mediaFromMessage(msg);
  if (media?.error) {
    await reportMediaError(deps, ctx, lang, media);
    return;
  }
  if (media?.media) {
    const res = await deps.store.addJobMedia(jobId, [media.media]);
    if (res.duplicateVideoJobs.length) {
      await deps.store.log(jobId, "warn", "duplicate_video", "this video was already sent with another application", { jobs: res.duplicateVideoJobs });
    }
    if (media.media.kind === "video") {
      await deps.store.log(jobId, "info", "video_received", "video file received from the user", { size: media.media.size, duration: media.media.duration });
      await deps.store.clearSession(ctx.userId);
      if (isAnalysableVideo(media.media)) {
        const queued = await deps.store.setJobStatus(jobId, "queued", ["new", "failed", "draft_ready"]);
        await deps.bot.send(ctx.chatId, T.videoQueued(lang));
        if (queued) await deps.onQueued?.(jobId).catch(() => {});
      } else {
        await deps.store.log(jobId, "warn", "video_not_analysed", "the video is over 20 MB or 3 minutes: no photos can be taken from it", null);
        await deps.bot.send(ctx.chatId, T.videoReceived(lang));
      }
    } else {
      await deps.store.log(jobId, "info", "photo_received", "photo received from the user", null);
      await deps.bot.send(ctx.chatId, T.mediaAck(lang, 1));
    }
    return;
  }
  if (text) {
    await deps.store.log(jobId, "info", "user_note", text.slice(0, 2000), null);
    const m = T.askVideo(lang);
    await deps.bot.send(ctx.chatId, m.text, m.markup);
  }
}

export type VideoRequestResult = "sent" | "busy" | "send_failed";

/**
 * Admin action: ask the sender of an application for its video (an Instagram link alone gives
 * the AI nothing to analyse). The user's next video is attached to this job and queued. A user
 * who is in the middle of another application is not interrupted.
 */
export async function requestVideo(
  deps: IntakeDeps,
  job: { id: string; userId: number; chatId: number; lang: Lang; url?: string | null },
  actor: string
): Promise<VideoRequestResult> {
  const current = await deps.store.getSession(job.userId);
  if (current && !(current.step === "await_video" && current.job_id === job.id)) return "busy";
  await deps.store.startSession(job.userId, "await_video", { lang: job.lang }, job.id);
  const m = T.videoRequested(job.lang, job.url);
  const delivered = await deps.bot.send(job.chatId, m.text, m.markup);
  if (delivered === false) {
    await deps.store.clearSession(job.userId);
    await deps.store.log(job.id, "warn", "video_request_failed", "Telegram did not deliver the request (the user may have blocked the bot)", { actor });
    return "send_failed";
  }
  await deps.store.log(job.id, "info", "video_requested", "the admin asked the user for the video", { actor });
  return "sent";
}

