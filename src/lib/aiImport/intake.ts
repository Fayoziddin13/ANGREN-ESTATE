/**
 * «📲 Telegram orqali ariza qoldirish» — the bot's step-by-step application.
 *
 * Scenario A: questions that mirror the site's listing form (type, deal, price, rooms,
 * area, floor, renovation, address, map point, phone, notes, photos / videos).
 * Scenario B: an Instagram Reels / post link at ANY step stops the questions, creates an
 * Instagram AI-import job with everything answered so far, and (optionally) asks for the
 * video file, because Instagram does not give videos to third parties through an allowed API.
 *
 * All I/O goes through IntakeDeps (Telegram + database), so the flow is unit-tested with fakes.
 */
import {
  ALLOWED_VIDEO_MIME,
  MAX_VIDEO_BYTES,
  MAX_VIDEO_SECONDS,
  extractFromText,
  findInstagramUrl,
  mentionsInstagramWithoutPost,
  mergeCandidates,
  normalizePhoneE164,
  objectFingerprint,
  parseLooseNumber,
  propertyTypeLabel,
  IMPORT_PROPERTY_TYPES,
  RENOVATIONS,
  type DraftFields,
  type FieldConflict,
  type ImportDealType,
  type ImportJobStatus,
  type ImportPropertyType,
  type ImportRenovation,
  type InstagramRef,
} from "./core";
import { INTAKE_CALLBACK_PREFIX, INTAKE_START_CALLBACK, RENOVATION_BUTTONS, T, TYPE_BUTTONS, isSkipText, type Lang } from "./botTexts";

export type IntakeStep =
  | "await_registration"
  | "type"
  | "deal"
  | "price"
  | "currency"
  | "rooms"
  | "area"
  | "floor"
  | "renovation"
  | "address"
  | "location"
  | "phone"
  | "description"
  | "media"
  | "confirm"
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
  location?: { latitude: number; longitude: number };
  venue?: { location: { latitude: number; longitude: number }; title?: string; address?: string };
}

// ------------------------------------------------------------ steps ---

const SKIPPABLE: IntakeStep[] = ["price", "rooms", "area", "floor", "renovation", "location", "description"];

export function flowFor(type?: ImportPropertyType): IntakeStep[] {
  const tail: IntakeStep[] = ["address", "location", "phone", "description", "media", "confirm"];
  switch (type) {
    case "land":
      return ["price", "area", ...tail];
    case "commercial":
    case "other":
      return ["price", "area", "floor", "renovation", ...tail];
    default:
      return ["price", "rooms", "area", "floor", "renovation", ...tail];
  }
}

export function nextStep(step: IntakeStep, data: IntakeData): IntakeStep {
  const flow = flowFor(data.property_type);
  if (step === "type") return "deal";
  if (step === "deal") return flow[0];
  if (step === "currency") return flow[flow.indexOf("price") + 1];
  const i = flow.indexOf(step);
  return i >= 0 && i + 1 < flow.length ? flow[i + 1] : "confirm";
}

export function sessionFields(data: IntakeData): DraftFields {
  const keys: Array<keyof DraftFields> = [
    "property_type", "deal_type", "price", "currency", "price_negotiable", "rooms", "area_sqm", "area_sotikh",
    "floor", "total_floors", "renovation", "address", "description", "contact_phone", "latitude", "longitude",
  ];
  const out: DraftFields = {};
  for (const k of keys) {
    const v = data[k];
    if (v !== undefined && v !== null && v !== "") (out as Record<string, unknown>)[k] = v;
  }
  if (out.price === undefined) delete out.currency;
  return out;
}

function fullName(ctx: IntakeContext): string | null {
  return [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || null;
}

async function ask(deps: IntakeDeps, ctx: IntakeContext, step: IntakeStep, data: IntakeData, user?: IntakeUser) {
  const lang = data.lang;
  const send = (m: { text: string; markup?: unknown }) => deps.bot.send(ctx.chatId, m.text, m.markup);
  switch (step) {
    case "type":
      return send(T.askType(lang));
    case "deal":
      return send(T.askDeal(lang));
    case "price":
      return send(T.askPrice(lang, data.deal_type === "rent"));
    case "currency":
      return send(T.askCurrency(lang));
    case "rooms":
      return send(T.askRooms(lang));
    case "area":
      return send(T.askArea(lang, data.property_type));
    case "floor":
      return send(T.askFloor(lang, data.property_type));
    case "renovation":
      return send(T.askRenovation(lang));
    case "address":
      return send(T.askAddress(lang));
    case "location":
      return send(T.askLocation(lang));
    case "phone": {
      const u = user || (await deps.getUser(ctx.userId));
      return send(T.askPhone(lang, u.phone));
    }
    case "description":
      return send(T.askDescription(lang));
    case "media":
      return send(T.askMedia(lang));
    case "confirm":
      return send(T.confirm(lang, summarize(data)));
    default:
      return;
  }
}

async function advance(deps: IntakeDeps, ctx: IntakeContext, from: IntakeStep, data: IntakeData) {
  const step = nextStep(from, data);
  await deps.store.saveSession(ctx.userId, step, data);
  await ask(deps, ctx, step, data);
}

export function summarize(data: IntakeData): string {
  const lang = data.lang;
  const dash = "—";
  const L = (uz: string, ru: string) => (lang === "ru" ? ru : uz);
  const lines: string[] = [];
  lines.push(`🏠 ${L("Turi", "Тип")}: ${data.property_type ? propertyTypeLabel(data.property_type, lang) : dash}`);
  lines.push(`🏷 ${L("Bitim", "Сделка")}: ${data.deal_type ? (data.deal_type === "rent" ? L("Ijara", "Аренда") : L("Sotuv", "Продажа")) : dash}`);
  lines.push(`💵 ${L("Narx", "Цена")}: ${data.price ? `${data.price.toLocaleString("ru-RU")} ${data.currency === "UZS" ? L("so‘m", "сум") : "$"}` : dash}${data.price_negotiable ? L(" (kelishiladi)", " (торг)") : ""}`);
  if (data.property_type !== "land") lines.push(`🚪 ${L("Xonalar", "Комнат")}: ${data.rooms ?? dash}`);
  if (data.area_sqm) lines.push(`📐 ${L("Maydon", "Площадь")}: ${data.area_sqm} m²`);
  if (data.area_sotikh) lines.push(`🌱 ${L("Yer", "Участок")}: ${data.area_sotikh} ${L("sotix", "сот.")}`);
  if (!data.area_sqm && !data.area_sotikh) lines.push(`📐 ${L("Maydon", "Площадь")}: ${dash}`);
  if (data.floor || data.total_floors) lines.push(`🏢 ${L("Qavat", "Этаж")}: ${data.floor ?? dash}/${data.total_floors ?? dash}`);
  if (data.renovation) {
    const r = RENOVATION_BUTTONS.find((b) => b.value === data.renovation);
    lines.push(`🛠 ${L("Ta’mir", "Ремонт")}: ${r ? (lang === "ru" ? r.ru : r.uz) : data.renovation}`);
  }
  lines.push(`📍 ${L("Manzil", "Адрес")}: ${data.address || dash}`);
  lines.push(`🗺 ${L("Xaritada", "На карте")}: ${Number.isFinite(data.latitude) ? "✅" : dash}`);
  lines.push(`📞 ${L("Telefon", "Телефон")}: ${data.contact_phone || dash}`);
  if (data.description) lines.push(`📝 ${data.description.slice(0, 300)}`);
  return lines.join("\n");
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

function parseInteger(text: string, min: number, max: number): number | null {
  const m = /^\s*(\d{1,6})\s*$/.exec(text);
  if (!m) return null;
  const n = Number(m[1]);
  return n >= min && n <= max ? n : null;
}

function parseArea(text: string, type?: ImportPropertyType): { area_sqm?: number; area_sotikh?: number } | null {
  const cands = extractFromText(text, "user");
  const sqm = cands.find((c) => c.field === "area_sqm" && c.confidence >= 0.8)?.value as number | undefined;
  const sot = cands.find((c) => c.field === "area_sotikh")?.value as number | undefined;
  if (sqm || sot) return { area_sqm: sqm, area_sotikh: sot };
  const bare = /^\s*(\d+(?:[.,]\d+)?)\s*$/.exec(text);
  if (bare) {
    const n = parseLooseNumber(bare[1]);
    if (!n || n <= 0) return null;
    return type === "land" ? { area_sotikh: n } : { area_sqm: n };
  }
  return null;
}

function parseFloor(text: string, type?: ImportPropertyType): { floor?: number; total_floors?: number } | null {
  const pair = /^\s*(-?\d{1,2})\s*\/\s*(\d{1,2})\s*$/.exec(text);
  if (pair) {
    const a = Number(pair[1]);
    const b = Number(pair[2]);
    if (b >= 1 && b <= 100 && a <= b && a >= -2) return { floor: a, total_floors: b };
    return null;
  }
  const single = parseInteger(text, 1, 100);
  if (single !== null) return type === "house_yard" ? { total_floors: single } : { floor: single };
  const cands = extractFromText(text, "user");
  const floor = cands.find((c) => c.field === "floor")?.value as number | undefined;
  const total = cands.find((c) => c.field === "total_floors")?.value as number | undefined;
  if (floor !== undefined || total !== undefined) return { floor, total_floors: total };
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

async function reportMediaError(deps: IntakeDeps, ctx: IntakeContext, lang: Lang, r: { media?: IntakeMedia; error?: string }) {
  if (r.error === "too_big") await deps.bot.send(ctx.chatId, T.videoTooBig(lang, Math.round(((r.media?.size || 0) / 1024 / 1024) * 10) / 10));
  else if (r.error === "too_long") await deps.bot.send(ctx.chatId, T.videoTooLong(lang));
  else await deps.bot.send(ctx.chatId, T.videoBadFormat(lang));
}

// ------------------------------------------------------- entry points ---

/** The new main-menu button. Registration (phone via Contact Share) and the block status are checked first. */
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
  await deps.store.startSession(ctx.userId, "type", { lang });
  await ask(deps, ctx, "type", { lang }, user);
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
  // A stale button from an earlier question: ignore it quietly.
  const expect: Record<string, IntakeStep[]> = {
    type: ["type"], deal: ["deal"], cur: ["currency"], rooms: ["rooms"], ren: ["renovation"], phone: ["phone"],
    media: ["media"], confirm: ["confirm"], vid: ["await_video"], skip: SKIPPABLE,
  };
  if (!expect[action] || !expect[action].includes(session.step)) return true;

  switch (action) {
    case "type": {
      if (!IMPORT_PROPERTY_TYPES.includes(value as ImportPropertyType)) return true;
      d.property_type = value as ImportPropertyType;
      await deps.store.saveSession(ctx.userId, "deal", d);
      await ask(deps, ctx, "deal", d);
      return true;
    }
    case "deal": {
      if (value !== "sale" && value !== "rent") return true;
      d.deal_type = value;
      await deps.bot.send(ctx.chatId, T.instagramHint(lang));
      await advance(deps, ctx, "deal", d);
      return true;
    }
    case "cur":
      if (value !== "USD" && value !== "UZS") return true;
      d.currency = value;
      await advance(deps, ctx, "currency", d);
      return true;
    case "rooms": {
      const n = parseInteger(value || "", 0, 50);
      if (n === null) return true;
      d.rooms = n;
      await advance(deps, ctx, "rooms", d);
      return true;
    }
    case "ren":
      if (!RENOVATIONS.includes(value as ImportRenovation)) return true;
      d.renovation = value as ImportRenovation;
      await advance(deps, ctx, "renovation", d);
      return true;
    case "skip":
      await advance(deps, ctx, session.step, d);
      return true;
    case "phone": {
      const user = await deps.getUser(ctx.userId);
      if (!user.phone) return true;
      d.contact_phone = user.phone;
      d.phone_verified = true;
      await advance(deps, ctx, "phone", d);
      return true;
    }
    case "media":
      await deps.store.saveSession(ctx.userId, "confirm", d);
      await ask(deps, ctx, "confirm", d);
      return true;
    case "confirm":
      await submitForm(deps, ctx, { ...session, data: d });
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
  const text = (msg.text || msg.caption || "").trim();
  if (text.startsWith("/")) {
    await deps.store.clearSession(ctx.userId);
    return false;
  }
  const d: IntakeData = { ...session.data };
  const lang = d.lang;

  if (session.step === "await_registration") {
    await deps.bot.send(ctx.chatId, T.registrationNeeded(lang), T.contactKeyboard(lang));
    return true;
  }

  // Scenario B: an Instagram link at any step.
  const ig = findInstagramUrl(text);
  if (ig) {
    await startInstagramJob(deps, ctx, session, ig, text);
    return true;
  }
  if (mentionsInstagramWithoutPost(text)) {
    await deps.bot.send(ctx.chatId, T.instagramNotPost(lang));
    return true;
  }

  if (session.step === "await_video") {
    await handleAwaitVideo(deps, ctx, session, msg, text);
    return true;
  }

  const loc = msg.location || msg.venue?.location;
  if (loc && Number.isFinite(loc.latitude) && Number.isFinite(loc.longitude)) {
    d.latitude = loc.latitude;
    d.longitude = loc.longitude;
    if (session.step === "location") {
      await advance(deps, ctx, "location", d);
    } else {
      await deps.store.saveSession(ctx.userId, session.step, d);
      await ask(deps, ctx, session.step, d);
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
      await deps.store.saveSession(ctx.userId, session.step, d);
      await deps.bot.send(ctx.chatId, T.mediaAck(lang, n), session.step === "media" ? T.mediaDoneButton(lang) : undefined);
    }
    return true;
  }

  if (!text) return true;

  switch (session.step) {
    case "type": {
      const hit =
        TYPE_BUTTONS.find((b) => b.uz.toLowerCase().includes(text.toLowerCase()) || b.ru.toLowerCase().includes(text.toLowerCase()))?.type ||
        (extractFromText(text, "user").find((c) => c.field === "property_type")?.value as ImportPropertyType | undefined);
      if (!hit) {
        await deps.bot.send(ctx.chatId, T.useButtons(lang));
        return true;
      }
      d.property_type = hit;
      await deps.store.saveSession(ctx.userId, "deal", d);
      await ask(deps, ctx, "deal", d);
      return true;
    }
    case "deal": {
      const deal = extractFromText(text, "user").find((c) => c.field === "deal_type")?.value as ImportDealType | undefined;
      if (!deal) {
        await deps.bot.send(ctx.chatId, T.useButtons(lang));
        return true;
      }
      d.deal_type = deal;
      await deps.bot.send(ctx.chatId, T.instagramHint(lang));
      await advance(deps, ctx, "deal", d);
      return true;
    }
    case "price": {
      if (isSkipText(text)) return skip(deps, ctx, "price", d);
      const p = parsePrice(text);
      if (!p || (!p.amount && !p.negotiable)) {
        await deps.bot.send(ctx.chatId, T.invalidPrice(lang));
        return true;
      }
      if (p.amount) d.price = p.amount;
      if (p.negotiable) d.price_negotiable = true;
      if (p.currency) d.currency = p.currency;
      if (d.price && !d.currency) {
        await deps.store.saveSession(ctx.userId, "currency", d);
        await ask(deps, ctx, "currency", d);
        return true;
      }
      await advance(deps, ctx, "price", d);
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
      await advance(deps, ctx, "currency", d);
      return true;
    }
    case "rooms": {
      if (isSkipText(text)) return skip(deps, ctx, "rooms", d);
      const n = parseInteger(text, 0, 50) ?? (extractFromText(text, "user").find((c) => c.field === "rooms")?.value as number | undefined) ?? null;
      if (n === null) {
        await deps.bot.send(ctx.chatId, T.invalidNumber(lang));
        return true;
      }
      d.rooms = n;
      await advance(deps, ctx, "rooms", d);
      return true;
    }
    case "area": {
      if (isSkipText(text)) return skip(deps, ctx, "area", d);
      const a = parseArea(text, d.property_type);
      if (!a) {
        await deps.bot.send(ctx.chatId, T.invalidNumber(lang));
        return true;
      }
      if (a.area_sqm) d.area_sqm = a.area_sqm;
      if (a.area_sotikh) d.area_sotikh = a.area_sotikh;
      await advance(deps, ctx, "area", d);
      return true;
    }
    case "floor": {
      if (isSkipText(text)) return skip(deps, ctx, "floor", d);
      const f = parseFloor(text, d.property_type);
      if (!f) {
        await deps.bot.send(ctx.chatId, T.invalidFloor(lang));
        return true;
      }
      if (f.floor !== undefined) d.floor = f.floor;
      if (f.total_floors !== undefined) d.total_floors = f.total_floors;
      await advance(deps, ctx, "floor", d);
      return true;
    }
    case "renovation": {
      if (isSkipText(text)) return skip(deps, ctx, "renovation", d);
      const r = extractFromText(text, "user").find((c) => c.field === "renovation")?.value as ImportRenovation | undefined;
      if (!r) {
        await deps.bot.send(ctx.chatId, T.useButtons(lang));
        return true;
      }
      d.renovation = r;
      await advance(deps, ctx, "renovation", d);
      return true;
    }
    case "address": {
      if (text.length < 2 || text.length > 200) {
        await deps.bot.send(ctx.chatId, T.invalidAddress(lang));
        return true;
      }
      d.address = text;
      await advance(deps, ctx, "address", d);
      return true;
    }
    case "location": {
      // Typed text instead of a map point: skip it (the keyboard offers «skip» anyway).
      await advance(deps, ctx, "location", d);
      return true;
    }
    case "phone": {
      const phone = normalizePhoneE164(text);
      if (!phone) {
        await deps.bot.send(ctx.chatId, T.invalidPhone(lang));
        return true;
      }
      const user = await deps.getUser(ctx.userId);
      d.contact_phone = phone;
      d.phone_verified = Boolean(user.phone && normalizePhoneE164(user.phone) === phone);
      await advance(deps, ctx, "phone", d);
      return true;
    }
    case "description": {
      if (isSkipText(text)) return skip(deps, ctx, "description", d);
      d.description = text.slice(0, 2000);
      await advance(deps, ctx, "description", d);
      return true;
    }
    default:
      await deps.bot.send(ctx.chatId, T.useButtons(lang));
      return true;
  }
}

async function skip(deps: IntakeDeps, ctx: IntakeContext, step: IntakeStep, d: IntakeData): Promise<boolean> {
  await advance(deps, ctx, step, d);
  return true;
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

async function startInstagramJob(deps: IntakeDeps, ctx: IntakeContext, session: IntakeSession, ig: InstagramRef, text: string) {
  const d = session.data;
  const lang = d.lang;
  const existing = await deps.store.findJobByShortcode(ig.shortcode);
  if (existing) {
    await deps.store.log(existing.id, "info", "duplicate_link", "the same Instagram link was sent again", { telegram_user_id: ctx.userId });
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.instagramDuplicate(lang), { remove_keyboard: true });
    return;
  }
  const allowed = await checkAllowed(deps, ctx, lang);
  if (!allowed.ok) return;

  const answers = sessionFields(d);
  const contactPhone = answers.contact_phone || allowed.user?.phone || null;
  const verified = answers.contact_phone ? Boolean(d.phone_verified) : Boolean(allowed.user?.phone);
  const messageText = text.replace(/\S*(?:instagram\.com|instagr\.am)\/\S*/gi, "").trim();
  const hasVideo = session.media.some((m) => m.kind === "video");

  const created = await deps.store.createJob({
    source: "instagram",
    status: hasVideo ? "queued" : "new",
    source_url: ig.url,
    source_shortcode: ig.shortcode,
    telegram_user_id: ctx.userId,
    telegram_chat_id: ctx.chatId,
    telegram_username: ctx.from.username || null,
    telegram_name: fullName(ctx),
    account_id: allowed.accountId || null,
    contact_phone: contactPhone,
    phone_verified: verified,
    language: lang,
    deal_type: d.deal_type || null,
    property_type: d.property_type || null,
    user_data: { answers, message_text: messageText || null, stopped_at_step: session.step, instagram_kind: ig.kind },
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
  const merged = mergeCandidates(extractFromText(messageText, "user_text"), { user: { ...answers, contact_phone: contactPhone || undefined } });
  await deps.store.saveDraft(jobId, {
    ...merged,
    source_text: messageText || null,
    extractor: "rules",
    fingerprint: objectFingerprint(merged.fields),
  });
  await deps.store.log(jobId, "info", "created", "Instagram link received from the bot", { kind: ig.kind, stopped_at_step: session.step, has_video: hasVideo });
  await deps.bot.send(ctx.chatId, T.instagramAccepted(lang), { remove_keyboard: true });
  if (hasVideo) {
    await deps.store.clearSession(ctx.userId);
    await deps.bot.send(ctx.chatId, T.videoQueued(lang));
    await deps.onQueued?.(jobId).catch(() => {});
  } else {
    await deps.store.startSession(ctx.userId, "await_video", d, jobId);
    const m = T.askVideo(lang);
    await deps.bot.send(ctx.chatId, m.text, m.markup);
  }
  await deps.notifyAdmin?.({ jobId, source: "instagram", url: ig.url, data: d, ctx, phone: contactPhone }).catch(() => {});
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
      const queued = await deps.store.setJobStatus(jobId, "queued", ["new", "failed"]);
      await deps.store.log(jobId, "info", "video_received", "video file received from the user", { size: media.media.size, duration: media.media.duration });
      await deps.store.clearSession(ctx.userId);
      await deps.bot.send(ctx.chatId, T.videoQueued(lang));
      if (queued) await deps.onQueued?.(jobId).catch(() => {});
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

async function submitForm(deps: IntakeDeps, ctx: IntakeContext, session: IntakeSession) {
  const d = session.data;
  const lang = d.lang;
  const allowed = await checkAllowed(deps, ctx, lang);
  if (!allowed.ok) return;
  const answers = sessionFields(d);
  const created = await deps.store.createJob({
    source: "telegram_form",
    status: "draft_ready",
    telegram_user_id: ctx.userId,
    telegram_chat_id: ctx.chatId,
    telegram_username: ctx.from.username || null,
    telegram_name: fullName(ctx),
    account_id: allowed.accountId || null,
    contact_phone: answers.contact_phone || allowed.user?.phone || null,
    phone_verified: Boolean(d.phone_verified),
    language: lang,
    deal_type: d.deal_type || null,
    property_type: d.property_type || null,
    user_data: { answers },
    user_location: locationOf(d),
  });
  if ("duplicateOf" in created) return;
  const jobId = created.id;
  if (session.media.length) {
    const res = await deps.store.addJobMedia(jobId, session.media);
    if (res.duplicateVideoJobs.length) {
      await deps.store.log(jobId, "warn", "duplicate_video", "this video was already sent with another application", { jobs: res.duplicateVideoJobs });
    }
  }
  const merged = mergeCandidates(extractFromText(d.description, "user_text"), { user: answers });
  const similar = await deps.store.findSimilarJobs(merged.fields, jobId).catch(() => []);
  await deps.store.saveDraft(jobId, {
    ...merged,
    source_text: d.description || null,
    extractor: "form",
    possible_duplicates: similar,
    fingerprint: objectFingerprint(merged.fields),
    duplicate_of: similar.find((s) => s.kind !== "property")?.id || null,
  });
  await deps.store.log(jobId, "info", "created", "questionnaire submitted from the bot", { media: session.media.length });
  await deps.store.clearSession(ctx.userId);
  await deps.bot.send(ctx.chatId, T.submitted(lang), { remove_keyboard: true });
  await deps.notifyAdmin?.({ jobId, source: "telegram_form", data: d, ctx, phone: answers.contact_phone || allowed.user?.phone || null }).catch(() => {});
}
