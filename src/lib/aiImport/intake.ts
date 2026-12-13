/**
 * «📲 Telegram orqali ariza qoldirish» — the bot's application, as the owner designed it
 * (2026-12-12, 2026-12-13):
 *
 *   1. link      the Instagram Reels / post link (or «⏭ without a link»);
 *   2. info      the seller describes the property as they like: text (read at once by the rules
 *                extractor) or voice notes (transcribed for free by the cloud worker while the
 *                seller goes on);
 *   3. media     photos or a video (the worker takes 3–4 photos without people from the video);
 *   4. location  a point picked on a map (Mini App button) or sent with 📎 → «Location»;
 *   5. ask       only the required fields still missing (core.requiredFields: price, address,
 *                rooms, floor of how many, sotix ↔ m², condition, sale or rent), one by one;
 *                if a voice note is still being transcribed, the bot waits for it first;
 *   6. confirm   «Men shunday tushundim» ✅ / ✏️;
 *   7. extra     anything else (optional, text or voice) → the application goes to the admin;
 *                «🙏 Rahmat» opens the bot's main menu.
 *
 * The chat stays tidy: a question is deleted once answered, and so are the seller's short
 * answers; files, voice notes, descriptions and the final message stay.
 * Nothing is published: the admin reviews the application and converts it into a draft; the
 * seller hears from the bot again only when the listing is published.
 * All I/O goes through IntakeDeps (Telegram + database), so the flow is unit-tested.
 */
import {
  ALLOWED_VIDEO_MIME,
  MAX_INTAKE_VOICES,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  MAX_VOICE_SECONDS,
  extractFromText,
  fillAreas,
  findInstagramUrl,
  firstMissingField,
  isAnalysableVideo,
  mentionsInstagramWithoutPost,
  mergeCandidates,
  mergeWithDescription,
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
  type ImportRenovation,
  type RequiredField,
} from "./core";
import { INTAKE_CALLBACK_PREFIX, INTAKE_START_CALLBACK, RENOVATION_BUTTONS, T, TYPE_BUTTONS, isSkipText, type Lang } from "./botTexts";

export type IntakeStep =
  | "await_registration"
  | "link"
  | "info"
  | "media"
  | "location"
  | "voice_wait"
  | "ask"
  | "confirm"
  | "extra"
  | "await_video";

const KNOWN_STEPS: IntakeStep[] = ["await_registration", "link", "info", "media", "location", "voice_wait", "ask", "confirm", "extra", "await_video"];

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

/** A voice note. `text` is written by the cloud worker (null while it is being transcribed). */
export interface IntakeVoice {
  file_id: string;
  file_unique_id: string;
  duration?: number | null;
  mime?: string | null;
  size?: number | null;
  text?: string | null;
  failed?: boolean;
  /** Its fields were taken into the answers. */
  applied?: boolean;
}

export interface IntakeData extends DraftFields {
  lang: Lang;
  phone_verified?: boolean;
  last_media_group?: string | null;
  source_url?: string | null;
  source_shortcode?: string | null;
  instagram_kind?: string | null;
  /** What the seller wrote about the property, oldest first. */
  info_texts?: string[];
  /** What the seller added at the end (optional step). */
  extra_texts?: string[];
  voices?: IntakeVoice[];
  /** A voice note waits for the cloud worker (read by the worker: data->>voice_pending). */
  voice_pending?: boolean;
  /** The seller chose not to wait for the transcription. */
  voice_skip?: boolean;
  extractor?: string | null;
  /** The required field the bot is asking for at the «ask» step. */
  asking?: RequiredField | null;
  /** Bot messages to delete at the next step (questions, acknowledgements). */
  ui?: number[];
  /** The last acknowledgement: replaced by the next one. */
  ack?: number | null;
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
  /** Sends a message; resolves its message_id, or null when Telegram refused it (e.g. the bot is blocked). */
  send(chatId: number, text: string, markup?: unknown): Promise<number | null>;
  /** Deletes a message (bots may delete their own and, in private chats, the user's). Never throws. */
  remove?(chatId: number, messageId: number): Promise<void>;
}

export interface IntakeContext {
  chatId: number;
  userId: number;
  from: { username?: string | null; first_name?: string | null; last_name?: string | null; language_code?: string | null };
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
  /** A voice note waits for transcription (starts the cloud worker). Must not throw. */
  onVoice?(userId: number): Promise<void>;
  /** «🙏 Rahmat»: the bot's main menu. */
  showMenu?(ctx: IntakeContext, lang: Lang): Promise<void>;
  /** The Mini App page where the seller picks the point on a map. */
  locationPickerUrl?(lang: Lang): string;
}

/** Subset of a Telegram Message the flow reads. */
export interface IntakeMessage {
  message_id?: number;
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
  /** The map picker Mini App's answer (Telegram.WebApp.sendData). */
  web_app_data?: { data: string; button_text?: string };
}

const MAX_INFO_TEXTS = 12;
const DONE_TEXTS = ["tayyor", "готово", "done", "✅ tayyor", "✅ готово"];
const DEFAULT_PICKER = "https://angrenestate.uz/tg/joylashuv";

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
 * Fields from one message. A later message is a correction («narxi 52 000») and goes over the
 * earlier ones; with `fillOnly` (a voice note transcribed later) only empty fields are filled,
 * so the seller's explicit answers stay. Returns how many fields were taken.
 */
export function applyFields(d: IntakeData, fields: DraftFields, opts: { fillOnly?: boolean } = {}): number {
  let n = 0;
  for (const k of ANSWER_KEYS) {
    if (k === "latitude" || k === "longitude" || k === "description" || k === "contact_phone") continue;
    const v = fields[k];
    if (v === undefined || v === null || v === "") continue;
    const cur = d[k];
    if (opts.fillOnly && cur !== undefined && cur !== null && cur !== "") continue;
    if (opts.fillOnly && k === "currency" && d.price && fields.price === undefined) continue;
    (d as unknown as Record<string, unknown>)[k] = v;
    n++;
  }
  if (fields.price !== undefined && !fields.currency && !opts.fillOnly) delete d.currency;
  return n;
}

const rulesFields = (text: string) => mergeCandidates(extractFromText(text, "user_text")).fields;

export function summarize(data: IntakeData, opts: { phone?: string | null } = {}): string {
  return summarizeFields(fillAreas(sessionFields(data)), data.lang, opts);
}

/** Everything the seller said, for the description: texts, transcribed voice notes, extras. */
function sellerTexts(d: IntakeData): string[] {
  return [...(d.info_texts || []), ...(d.voices || []).map((v) => v.text || ""), ...(d.extra_texts || [])].filter((t) => t && t.trim());
}

function takeText(d: IntakeData, text: string, into: "info_texts" | "extra_texts" = "info_texts"): number {
  const t = text.trim();
  if (!t) return 0;
  d[into] = [...(d[into] || []), t.slice(0, 2000)].slice(-MAX_INFO_TEXTS);
  d.extractor = d.extractor || "rules";
  return applyFields(d, rulesFields(t));
}

/** Transcripts the worker wrote into the session: their fields fill what is still empty. */
export function absorbVoices(d: IntakeData): boolean {
  let changed = false;
  const voices = (d.voices || []).map((v) => {
    if (typeof v.text !== "string" || v.applied) return v;
    changed = true;
    if (v.text.trim()) applyFields(d, rulesFields(v.text), { fillOnly: true });
    return { ...v, applied: true };
  });
  if (changed) d.voices = voices;
  const pending = voices.some((v) => v.text == null && !v.failed);
  if (Boolean(d.voice_pending) !== pending) {
    d.voice_pending = pending;
    changed = true;
  }
  return changed;
}

function waitingForVoice(d: IntakeData): boolean {
  return !d.voice_skip && (d.voices || []).some((v) => v.text == null && !v.failed);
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

const int = (text: string, min: number, max: number): number | null => {
  const m = /-?\d{1,3}/.exec(text);
  const n = m ? Number(m[0]) : NaN;
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

const firstNumber = (text: string): number | null => {
  const m = /\d+(?:[.,]\d+)?/.exec(text);
  return m ? parseLooseNumber(m[0]) : null;
};

/** An answer to the question about `field`; false when it could not be read. */
function answerField(d: IntakeData, field: RequiredField, text: string): boolean {
  const t = text.trim();
  const lower = t.toLowerCase();
  const found = rulesFields(t);
  switch (field) {
    case "property_type": {
      const hit = found.property_type || TYPE_BUTTONS.find((b) => b.uz.toLowerCase().includes(lower) || b.ru.toLowerCase().includes(lower))?.type;
      if (!hit) return false;
      d.property_type = hit;
      return true;
    }
    case "deal_type":
      if (!found.deal_type) return false;
      d.deal_type = found.deal_type;
      return true;
    case "price": {
      const p = parsePrice(t);
      if (!p?.amount) return false;
      d.price = p.amount;
      if (p.currency) d.currency = p.currency;
      else delete d.currency;
      if (p.negotiable) d.price_negotiable = true;
      return true;
    }
    case "currency": {
      const cur = /\$|usd|долл|dollar|доллар/.test(lower) ? "USD" : /so'm|so‘m|сум|сўм|uzs|sum/.test(lower) ? "UZS" : null;
      if (!cur) return false;
      d.currency = cur;
      return true;
    }
    case "rooms": {
      const n = found.rooms ?? int(t, 1, 30);
      if (!n) return false;
      d.rooms = n;
      return true;
    }
    case "floor": {
      const pair = /(\d{1,2})\s*[/\\]\s*(\d{1,2})/.exec(t);
      if (pair && Number(pair[1]) >= 1 && Number(pair[1]) <= Number(pair[2])) {
        d.floor = Number(pair[1]);
        d.total_floors = Number(pair[2]);
        return true;
      }
      const n = found.floor ?? int(t, 0, 60);
      if (n === null || n === undefined) return false;
      d.floor = n;
      if (found.total_floors) d.total_floors = found.total_floors;
      return true;
    }
    case "total_floors": {
      const n = found.total_floors ?? int(t, 1, 60);
      if (!n || (d.floor && n < d.floor)) return false;
      d.total_floors = n;
      return true;
    }
    case "area_sotikh": {
      if (found.area_sotikh) {
        d.area_sotikh = found.area_sotikh;
      } else {
        const n = found.area_sqm ?? firstNumber(t);
        if (!n || n <= 0) return false;
        if (found.area_sqm || /m2|m²|м2|м²|kv\.?\s*m|кв\.?\s*м/.test(lower)) d.area_sqm = Math.round(n);
        else d.area_sotikh = n;
      }
      Object.assign(d, fillAreas(sessionFields(d)));
      return true;
    }
    case "area_sqm": {
      const n = found.area_sqm ?? firstNumber(t);
      if (!n || n <= 0) return false;
      d.area_sqm = Math.round(n * 10) / 10;
      return true;
    }
    case "renovation":
      if (!found.renovation) return false;
      d.renovation = found.renovation;
      return true;
    case "address":
      if (t.length < 3) return false;
      d.address = t.replace(/\s+/g, " ").slice(0, 200);
      return true;
  }
  return false;
}

function questionFor(field: RequiredField, d: IntakeData): { text: string; markup?: unknown } {
  const lang = d.lang;
  switch (field) {
    case "property_type": return T.askType(lang);
    case "deal_type": return T.askDeal(lang);
    case "price": return T.askPrice(lang, d.deal_type === "rent");
    case "currency": return T.askCurrency(lang);
    case "rooms": return T.askRooms(lang);
    case "floor": return T.askFloor(lang);
    case "total_floors": return T.askTotalFloors(lang);
    case "area_sotikh": return T.askLand(lang);
    case "area_sqm": return T.askArea(lang);
    case "renovation": return T.askRenovation(lang);
    case "address": return T.askAddress(lang);
  }
}

/** A point from 📎 → Location, a venue or the map picker Mini App. */
function pointFromMessage(msg: IntakeMessage): { lat: number; lng: number } | null {
  const loc = msg.location || msg.venue?.location;
  if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) return { lat: loc.latitude, lng: loc.longitude };
  if (msg.web_app_data?.data) {
    try {
      const j = JSON.parse(msg.web_app_data.data);
      const lat = Number(j?.lat);
      const lng = Number(j?.lng);
      if (Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0)) return { lat, lng };
    } catch {
      /* not ours */
    }
  }
  return null;
}

// --------------------------------------------------------------- chat ---

/** Sends a bot message that is deleted at the next step. */
async function post(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData, text: string, markup?: unknown): Promise<number | null> {
  const id = await deps.bot.send(ctx.chatId, text, markup);
  if (typeof id === "number") d.ui = [...(d.ui || []), id].slice(-30);
  return typeof id === "number" ? id : null;
}

/** An acknowledgement that replaces the previous one. */
async function ack(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData, text: string, markup?: unknown) {
  if (d.ack) {
    const old = d.ack;
    d.ui = (d.ui || []).filter((x) => x !== old);
    await deps.bot.remove?.(ctx.chatId, old);
  }
  d.ack = await post(deps, ctx, d, text, markup);
}

async function clearUi(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData) {
  const ids = d.ui || [];
  d.ui = [];
  d.ack = null;
  if (deps.bot.remove && ids.length) await Promise.all(ids.map((id) => deps.bot.remove!(ctx.chatId, id)));
}

/** The seller's short answer (a number, «tayyor», a map point from the Mini App) is deleted once read. */
async function dropUserMessage(deps: IntakeDeps, ctx: IntakeContext, msg: IntakeMessage) {
  if (msg.message_id) await deps.bot.remove?.(ctx.chatId, msg.message_id);
}

/** The location step's reply keyboard does not go away with its message: remove it explicitly. */
async function removeReplyKeyboard(deps: IntakeDeps, ctx: IntakeContext) {
  const id = await deps.bot.send(ctx.chatId, "✅", { remove_keyboard: true });
  if (typeof id === "number") await deps.bot.remove?.(ctx.chatId, id);
}

const pickerUrl = (deps: IntakeDeps, lang: Lang) => (deps.locationPickerUrl ? deps.locationPickerUrl(lang) : `${DEFAULT_PICKER}?lang=${lang}`);

/** Deletes the previous step's messages, asks the next question, saves the session. */
async function goTo(deps: IntakeDeps, ctx: IntakeContext, step: IntakeStep, d: IntakeData, opts: { before?: string; linked?: boolean } = {}) {
  await clearUi(deps, ctx, d);
  const lang = d.lang;
  if (opts.before) await post(deps, ctx, d, opts.before);
  let m: { text: string; markup?: unknown } | null = null;
  switch (step) {
    case "link": m = T.askLink(lang); break;
    case "info": m = T.askInfo(lang, Boolean(opts.linked)); break;
    case "media": m = T.askMedia(lang); break;
    case "location": m = T.askLocation(lang, pickerUrl(deps, lang)); break;
    case "voice_wait": m = T.voiceWait(lang); break;
    case "ask": m = d.asking ? questionFor(d.asking, d) : null; break;
    case "confirm": {
      const user = await deps.getUser(ctx.userId);
      m = T.understood(lang, summarize(d, { phone: user.phone }));
      break;
    }
    case "extra": m = T.askExtra(lang); break;
  }
  if (m) await post(deps, ctx, d, m.text, m.markup);
  await deps.store.saveSession(ctx.userId, step, d);
}

/**
 * After the map point (and after each answer): wait for a voice note still being transcribed,
 * then ask the first required field that is missing, then show what was understood.
 */
async function advance(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData) {
  absorbVoices(d);
  if (waitingForVoice(d)) return goTo(deps, ctx, "voice_wait", d);
  Object.assign(d, fillAreas(sessionFields(d)));
  const missing = firstMissingField(sessionFields(d));
  d.asking = missing;
  return goTo(deps, ctx, missing ? "ask" : "confirm", d);
}

async function takeVoice(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData, voice: IntakeVoice, step: IntakeStep) {
  const lang = d.lang;
  if ((voice.duration && voice.duration > MAX_VOICE_SECONDS) || (voice.size && voice.size > MAX_VIDEO_BYTES)) {
    await ack(deps, ctx, d, T.voiceTooLong(lang));
    return deps.store.saveSession(ctx.userId, step, d);
  }
  const voices = d.voices || [];
  if (voices.some((v) => v.file_unique_id === voice.file_unique_id)) return;
  if (voices.length >= MAX_INTAKE_VOICES) {
    await ack(deps, ctx, d, T.voiceLimit(lang));
    return deps.store.saveSession(ctx.userId, step, d);
  }
  d.voices = [...voices, voice];
  d.voice_pending = true;
  d.voice_skip = false;
  if (step === "link" || step === "info") await goTo(deps, ctx, "media", d, { before: T.voiceAccepted(lang) });
  else {
    await ack(deps, ctx, d, step === "ask" ? `${T.voiceAccepted(lang)}\n\n${T.voiceNotHere(lang)}` : T.voiceAccepted(lang));
    await deps.store.saveSession(ctx.userId, step, d);
  }
  // Saved first, so the worker finds the voice note in the session.
  await deps.onVoice?.(ctx.userId).catch(() => {});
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
  // A new application replaces an unfinished one: its questions go away too.
  const previous = await deps.store.getSession(ctx.userId);
  if (previous?.data?.ui?.length) await clearUi(deps, ctx, { ...previous.data });
  const d: IntakeData = { lang };
  await deps.store.startSession(ctx.userId, "link", d);
  await goTo(deps, ctx, "link", d);
}

/** Called after a successful Contact Share: continue an application that waited for registration. */
export async function continueAfterRegistration(deps: IntakeDeps, ctx: IntakeContext): Promise<boolean> {
  const session = await deps.store.getSession(ctx.userId);
  if (!session || session.step !== "await_registration") return false;
  await startIntake(deps, ctx);
  return true;
}

/**
 * The cloud worker wrote voice transcripts into the session: take their fields and, if the
 * seller is waiting for them, go on. Called by the site's /api/ai-import/voice route.
 */
export async function resumeAfterVoice(deps: IntakeDeps, userId: number): Promise<boolean> {
  const session = await deps.store.getSession(userId);
  if (!session) return false;
  const d: IntakeData = { ...session.data };
  const changed = absorbVoices(d);
  const ctx: IntakeContext = { chatId: userId, userId, from: {} };
  if (session.step === "voice_wait" && !waitingForVoice(d)) {
    await advance(deps, ctx, d);
    return true;
  }
  if (changed) await deps.store.saveSession(userId, session.step, d);
  return changed;
}

const CALLBACK_STEPS: Record<string, IntakeStep[]> = {
  link: ["link"], media: ["media"], vw: ["voice_wait"], t: ["ask"], d: ["ask"], c: ["ask"], r: ["ask"],
  ok: ["confirm"], fix: ["confirm"], x: ["extra"], vid: ["await_video"],
};

/** Inline buttons of the flow (callback_data "tg_ariza" or "tgi:*"). Returns false when not ours. */
export async function handleIntakeCallback(deps: IntakeDeps, ctx: IntakeContext, data: string): Promise<boolean> {
  if (data === INTAKE_START_CALLBACK) {
    await startIntake(deps, ctx);
    return true;
  }
  if (!data.startsWith(INTAKE_CALLBACK_PREFIX)) return false;
  const [action, value] = data.slice(INTAKE_CALLBACK_PREFIX.length).split(":");
  if (action === "thanks") {
    const user = await deps.getUser(ctx.userId);
    await deps.showMenu?.(ctx, user.lang);
    return true;
  }
  const session = await deps.store.getSession(ctx.userId);
  if (!session) {
    const user = await deps.getUser(ctx.userId);
    await deps.bot.send(ctx.chatId, T.expired(user.lang));
    return true;
  }
  const d: IntakeData = { ...session.data };
  absorbVoices(d);
  const lang = d.lang;

  if (action === "cancel") {
    await clearUi(deps, ctx, d);
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.cancelled(lang), { remove_keyboard: true });
    return true;
  }
  // A stale button from an earlier question (or from an earlier version of the flow): ignore it.
  if (!CALLBACK_STEPS[action] || !CALLBACK_STEPS[action].includes(session.step)) return true;

  switch (action) {
    case "link":
      await goTo(deps, ctx, "info", d);
      return true;
    case "media":
      await goTo(deps, ctx, "location", d);
      return true;
    case "vw":
      d.voice_skip = true;
      await advance(deps, ctx, d);
      return true;
    case "t":
      if (!IMPORT_PROPERTY_TYPES.includes(value as ImportPropertyType)) return true;
      d.property_type = value as ImportPropertyType;
      await advance(deps, ctx, d);
      return true;
    case "d":
      if (value !== "sale" && value !== "rent") return true;
      d.deal_type = value as ImportDealType;
      await advance(deps, ctx, d);
      return true;
    case "c":
      if (value !== "USD" && value !== "UZS") return true;
      d.currency = value;
      await advance(deps, ctx, d);
      return true;
    case "r":
      if (!RENOVATION_BUTTONS.some((b) => b.value === value)) return true;
      d.renovation = value as ImportRenovation;
      await advance(deps, ctx, d);
      return true;
    case "ok":
      await goTo(deps, ctx, "extra", d);
      return true;
    case "fix":
      await post(deps, ctx, d, T.askFix(lang));
      await deps.store.saveSession(ctx.userId, "confirm", d);
      return true;
    case "x":
      await submit(deps, ctx, { ...session, data: d });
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
    await clearUi(deps, ctx, { ...session.data });
    await deps.store.clearSession(ctx.userId);
    return false;
  }
  const d: IntakeData = { ...session.data };
  absorbVoices(d);
  const lang = d.lang;
  // Sessions of earlier versions of the flow continue as a description.
  const step: IntakeStep = (KNOWN_STEPS as string[]).includes(session.step) ? session.step : "info";

  if (step === "await_registration") {
    await deps.bot.send(ctx.chatId, T.registrationNeeded(lang), T.contactKeyboard(lang));
    return true;
  }
  if (step === "await_video") {
    await handleAwaitVideo(deps, ctx, session, msg, text);
    return true;
  }
  const early = step === "link" || step === "info";
  const save = (s: IntakeStep = step) => deps.store.saveSession(ctx.userId, s, d);

  // The Instagram link: asked first, accepted until the summary.
  const ig = step === "ask" || step === "confirm" || step === "extra" ? null : findInstagramUrl(text);
  if (ig) {
    if (d.source_shortcode !== ig.shortcode) {
      const existing = await deps.store.findJobByShortcode(ig.shortcode);
      if (existing) {
        await deps.store.log(existing.id, "info", "duplicate_link", "the same Instagram link was sent again", { telegram_user_id: ctx.userId });
        await clearUi(deps, ctx, d);
        await deps.store.clearSession(ctx.userId);
        await deps.bot.send(ctx.chatId, T.instagramDuplicate(lang), { remove_keyboard: true });
        return true;
      }
      d.source_url = ig.url;
      d.source_shortcode = ig.shortcode;
      d.instagram_kind = ig.kind;
    }
    text = text.replace(/\S*(?:instagram\.com|instagr\.am)\/\S*/gi, "").trim();
    // A link with a description in the same message: the description is read too.
    if (text.split(/\s+/).length >= 3) {
      takeText(d, text);
      if (early) await goTo(deps, ctx, "media", d, { before: T.infoAdded(lang) });
      else {
        await ack(deps, ctx, d, T.infoAdded(lang));
        await save();
      }
      return true;
    }
    if (early) await goTo(deps, ctx, "info", d, { linked: true });
    else {
      await ack(deps, ctx, d, T.infoAdded(lang));
      await save();
    }
    return true;
  }
  if (mentionsInstagramWithoutPost(text)) {
    await ack(deps, ctx, d, T.instagramNotPost(lang));
    await save();
    return true;
  }

  const point = pointFromMessage(msg);
  if (point) {
    d.latitude = point.lat;
    d.longitude = point.lng;
    if (msg.web_app_data) await dropUserMessage(deps, ctx, msg);
    if (step === "location") {
      await removeReplyKeyboard(deps, ctx);
      await advance(deps, ctx, d);
    } else {
      await ack(deps, ctx, d, T.locationSaved(lang));
      await save();
    }
    return true;
  }

  const media = mediaFromMessage(msg);
  if (media) {
    if (media.error) {
      await reportMediaError(deps, ctx, d, media);
      await save();
      return true;
    }
    const n = await deps.store.appendMedia(ctx.userId, media.media!);
    if (n === -2) {
      await ack(deps, ctx, d, T.mediaLimit(lang));
      await save();
      return true;
    }
    if (n === -1) {
      await deps.bot.send(ctx.chatId, T.expired(lang));
      return true;
    }
    // A caption under a photo or video is a description too.
    if (text.split(/\s+/).length >= 3) takeText(d, text);
    const target: IntakeStep = early ? "media" : step;
    if (early) await goTo(deps, ctx, "media", d);
    // One acknowledgement per album, not one per photo.
    if (!msg.media_group_id || d.last_media_group !== msg.media_group_id) {
      d.last_media_group = msg.media_group_id || null;
      await ack(deps, ctx, d, T.mediaAck(lang, n), target === "media" ? T.mediaDoneButton(lang) : undefined);
    }
    await save(target);
    return true;
  }

  // A voice note at any step: transcribed by the cloud worker while the seller goes on.
  const voice = voiceFromMessage(msg);
  if (voice) {
    await takeVoice(deps, ctx, d, voice, step);
    return true;
  }

  if (!text) return true;

  switch (step) {
    case "link":
    case "info":
      takeText(d, text);
      await goTo(deps, ctx, "media", d, { before: T.infoAdded(lang) });
      return true;
    case "media":
      if (DONE_TEXTS.includes(text.toLowerCase())) {
        await dropUserMessage(deps, ctx, msg);
        await goTo(deps, ctx, "location", d);
        return true;
      }
      takeText(d, text);
      await ack(deps, ctx, d, T.infoAdded(lang), T.mediaDoneButton(lang));
      await save();
      return true;
    case "location":
      if (isSkipText(text)) {
        await dropUserMessage(deps, ctx, msg);
        await removeReplyKeyboard(deps, ctx);
        await advance(deps, ctx, d);
        return true;
      }
      if (text.split(/\s+/).length >= 3) {
        takeText(d, text);
        await ack(deps, ctx, d, T.infoAdded(lang));
      } else {
        await dropUserMessage(deps, ctx, msg);
        await ack(deps, ctx, d, T.useButtons(lang));
      }
      await save();
      return true;
    case "voice_wait":
      takeText(d, text);
      await ack(deps, ctx, d, T.infoAdded(lang));
      await save();
      return true;
    case "ask": {
      await dropUserMessage(deps, ctx, msg);
      const field = d.asking || firstMissingField(sessionFields(d));
      if (!field) {
        await advance(deps, ctx, d);
        return true;
      }
      if (answerField(d, field, text)) {
        await advance(deps, ctx, d);
        return true;
      }
      d.asking = field;
      await clearUi(deps, ctx, d);
      const q = questionFor(field, d);
      await post(deps, ctx, d, field === "price" ? T.invalidPrice(lang) : T.invalidAnswer(lang));
      await post(deps, ctx, d, q.text, q.markup);
      await save();
      return true;
    }
    case "confirm":
      // A correction: it goes over what was understood.
      await dropUserMessage(deps, ctx, msg);
      takeText(d, text);
      await advance(deps, ctx, d);
      return true;
    case "extra":
      takeText(d, text, "extra_texts");
      await ack(deps, ctx, d, T.infoAdded(lang), T.askExtra(lang).markup);
      await save();
      return true;
    default:
      await ack(deps, ctx, d, T.useButtons(lang));
      await save();
      return true;
  }
}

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
 * The end of the conversation: the application goes to the admin panel. The seller's answers
 * are trusted fields; the description is written from everything the seller said. Voice notes
 * not transcribed yet or a video send the job to the cloud worker first.
 */
async function submit(deps: IntakeDeps, ctx: IntakeContext, session: IntakeSession) {
  const d = session.data;
  const lang = d.lang;
  const allowed = await checkAllowed(deps, ctx, lang);
  if (!allowed.ok) return;
  const answers = fillAreas(sessionFields(d));
  const userPhone = allowed.user?.phone || null;
  const contactPhone = answers.contact_phone || userPhone;
  const phoneVerified = answers.contact_phone ? Boolean(userPhone && normalizePhoneE164(userPhone) === answers.contact_phone) : Boolean(userPhone);
  const videos = session.media.filter((m) => m.kind === "video");
  const analysableVideo = videos.some((m) => isAnalysableVideo(m));
  const voices = (d.voices || []).slice(0, MAX_INTAKE_VOICES);
  const untranscribed = voices.some((v) => v.text == null && !v.failed);
  const analysable = analysableVideo || untranscribed;
  const infoText = (d.info_texts || []).join("\n\n") || null;
  const extraText = (d.extra_texts || []).join("\n\n") || null;
  const voiceText = voices.map((v) => v.text || "").filter((t) => t.trim()).join("\n\n") || null;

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
    deal_type: answers.deal_type || null,
    property_type: answers.property_type || null,
    user_data: {
      answers,
      info_text: infoText,
      extra_text: extraText,
      voices: voices.map((v) => ({
        file_id: v.file_id,
        file_unique_id: v.file_unique_id,
        duration: v.duration ?? null,
        size: v.size ?? null,
        mime: v.mime ?? null,
        text: v.text ?? null,
        failed: Boolean(v.failed),
      })),
      voice_notes: voices.length,
      voice_text: voiceText,
      extractor: d.extractor || null,
      instagram_kind: d.instagram_kind || null,
    },
    user_location: locationOf(d),
  });
  if ("duplicateOf" in created) {
    await deps.store.log(created.duplicateOf, "info", "duplicate_link", "the same Instagram link was sent again", { telegram_user_id: ctx.userId });
    await clearUi(deps, ctx, d);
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
  const merged = mergeWithDescription([], { user: { ...answers, contact_phone: contactPhone || undefined } }, sellerTexts(d), lang);
  const similar = await deps.store.findSimilarJobs(merged.fields, jobId).catch(() => []);
  await deps.store.saveDraft(jobId, {
    ...merged,
    source_text: [infoText, voiceText ? `🎙 ${voiceText}` : null, extraText ? `➕ ${extraText}` : null].filter(Boolean).join("\n\n") || null,
    extractor: d.extractor || "form",
    possible_duplicates: similar,
    fingerprint: objectFingerprint(merged.fields),
    duplicate_of: similar.find((s) => s.kind !== "property")?.id || null,
  });
  await deps.store.log(jobId, "info", "created", "application submitted from the bot", {
    media: session.media.length,
    voice_notes: voices.length,
    untranscribed_voice_notes: voices.filter((v) => v.text == null).length,
    has_link: Boolean(d.source_url),
    analysable_video: analysableVideo,
  });
  await clearUi(deps, ctx, d);
  await deps.store.clearSession(ctx.userId);
  const done = T.submitted(lang, summarize({ ...d, ...answers }, { phone: contactPhone }));
  await deps.bot.send(ctx.chatId, done.text, done.markup);
  if (analysable) await deps.onQueued?.(jobId).catch(() => {});
  await deps
    .notifyAdmin?.({ jobId, source: d.source_url ? "instagram" : "telegram_form", url: d.source_url || null, data: { ...d, ...answers }, ctx, phone: contactPhone })
    .catch(() => {});
}

async function reportMediaError(deps: IntakeDeps, ctx: IntakeContext, d: IntakeData, r: { media?: IntakeMedia; error?: string }) {
  const lang = d.lang;
  if (r.error === "too_big") await ack(deps, ctx, d, T.videoTooBig(lang, Math.round(((r.media?.size || 0) / 1024 / 1024) * 10) / 10));
  else if (r.error === "too_long") await ack(deps, ctx, d, T.videoTooLong(lang));
  else await ack(deps, ctx, d, T.videoBadFormat(lang));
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
    const d: IntakeData = { ...session.data };
    await reportMediaError(deps, ctx, d, media);
    await deps.store.saveSession(ctx.userId, "await_video", d);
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
  if (delivered === null) {
    await deps.store.clearSession(job.userId);
    await deps.store.log(job.id, "warn", "video_request_failed", "Telegram did not deliver the request (the user may have blocked the bot)", { actor });
    return "send_failed";
  }
  await deps.store.log(job.id, "info", "video_requested", "the admin asked the user for the video", { actor });
  return "sent";
}

