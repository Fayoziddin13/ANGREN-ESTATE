/**
 * AI listing import — pure logic shared by the website (Vercel), the bot webhook and the
 * local worker (scripts/ai-import-worker.mjs imports this file directly with Node's type
 * stripping). Keep it free of imports and of non-erasable TypeScript syntax (no enums,
 * namespaces or parameter properties).
 *
 * Nothing here decides facts: every value carries a confidence and its evidence, values
 * that disagree are reported as conflicts, and fields nobody stated stay unknown.
 */

// ----------------------------------------------------------------- model ---

/** The site's real property categories (src/lib/types.ts PropertyType). «Ijara» is a deal type. */
export const IMPORT_PROPERTY_TYPES = ["house_yard", "apartment", "land", "commercial", "new_build", "other"] as const;
export type ImportPropertyType = (typeof IMPORT_PROPERTY_TYPES)[number];
export const DEAL_TYPES = ["sale", "rent"] as const;
export type ImportDealType = (typeof DEAL_TYPES)[number];
export const RENOVATIONS = ["none", "cosmetic", "euro", "designer"] as const;
export type ImportRenovation = (typeof RENOVATIONS)[number];
export type ImportCurrency = "USD" | "UZS";

export const JOB_STATUSES = ["new", "queued", "processing", "draft_ready", "failed", "rejected", "converted"] as const;
export type ImportJobStatus = (typeof JOB_STATUSES)[number];

/** Same fallback rate the moderation flow uses (src/lib/monetization/admin.ts). */
export const USD_UZS_RATE = 12850;

/**
 * Telegram Bot API (cloud) can hand bots files up to 20 MB: a bigger video cannot be downloaded,
 * so the worker could take no photos from it. The bot refuses it and asks for a shorter one.
 */
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024;
export const MAX_VIDEO_SECONDS = 180;
/** Voice notes: up to 5 per application, 5 minutes each (transcribed free by the cloud worker). */
export const MAX_INTAKE_VOICES = 5;
export const MAX_VOICE_SECONDS = 300;
export const MAX_INTAKE_MEDIA = 12;
export const ALLOWED_VIDEO_MIME = ["video/mp4", "video/quicktime", "video/webm", "video/x-matroska", "video/3gpp"];

export interface DraftFields {
  deal_type?: ImportDealType;
  property_type?: ImportPropertyType;
  price?: number;
  currency?: ImportCurrency;
  price_negotiable?: boolean;
  rooms?: number;
  area_sqm?: number;
  area_sotikh?: number;
  floor?: number;
  total_floors?: number;
  renovation?: ImportRenovation;
  address?: string;
  description?: string;
  contact_phone?: string;
  latitude?: number;
  longitude?: number;
  polygon?: [number, number][];
}

export type DraftFieldKey = keyof DraftFields;

/** Fields an admin sees in the draft form, in display order. `location` = latitude + longitude. */
export const DRAFT_FIELD_ORDER = [
  "property_type", "deal_type", "price", "currency", "price_negotiable", "rooms", "area_sqm", "area_sotikh",
  "floor", "total_floors", "renovation", "address", "location", "contact_phone", "description",
] as const;

export interface FieldCandidate {
  field: DraftFieldKey;
  value: unknown;
  confidence: number;
  source: string;
  evidence: string;
}

export interface ConflictOption {
  value: unknown;
  sources: string[];
  evidence: string[];
  confidence: number;
}

export interface FieldConflict {
  field: string;
  chosen: unknown;
  options: ConflictOption[];
}

export interface MergeResult {
  fields: DraftFields;
  confidence: Record<string, number>;
  field_sources: Record<string, string>;
  conflicts: FieldConflict[];
  unknown_fields: string[];
}

// ------------------------------------------------------------- instagram ---

export interface InstagramRef {
  url: string;
  shortcode: string;
  kind: "reel" | "post" | "tv" | "share";
}

const IG_POST_RE =
  /(?:https?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\/(?:([A-Za-z0-9._]{1,30})\/)?(share\/)?(reels?|p|tv)\/([A-Za-z0-9_-]{5,64})/i;
const IG_ANY_RE = /(?:https?:\/\/)?(?:www\.|m\.)?(?:instagram\.com|instagr\.am)\//i;

/** The first Instagram post / reel link in a message, normalised (query string and tracking removed). */
export function findInstagramUrl(text: string | null | undefined): InstagramRef | null {
  if (!text) return null;
  const m = IG_POST_RE.exec(text);
  if (!m) return null;
  const owner = m[1];
  if (owner && /^(share|reel|reels|p|tv|stories|explore)$/i.test(owner)) {
    // "instagram.com/reel/..." matched with an empty owner; "stories/..." is not a post.
    if (/^stories$/i.test(owner)) return null;
  }
  const isShare = Boolean(m[2]) || (owner?.toLowerCase() === "share");
  const segment = m[3].toLowerCase();
  const code = m[4];
  if (isShare) {
    return { url: `https://www.instagram.com/share/${segment === "p" ? "p" : "reel"}/${code}/`, shortcode: `share-${code}`.slice(0, 64), kind: "share" };
  }
  const kind = segment === "p" ? "post" : segment === "tv" ? "tv" : "reel";
  const path = kind === "post" ? "p" : kind === "tv" ? "tv" : "reel";
  return { url: `https://www.instagram.com/${path}/${code}/`, shortcode: code, kind };
}

/** True when the text mentions Instagram but not a post / reel (a profile or story link). */
export function mentionsInstagramWithoutPost(text: string | null | undefined): boolean {
  return Boolean(text && IG_ANY_RE.test(text) && !findInstagramUrl(text));
}

// ------------------------------------------------------------- numbers ---

/** "55 000" -> 55000, "55.000" -> 55000, "55,5" -> 55.5, "1.2" -> 1.2. */
export function parseLooseNumber(raw: string): number | null {
  const s = raw.trim().replace(/[  ]/g, " ");
  if (!s) return null;
  if (/^\d{1,3}(?:[ .,]\d{3})+$/.test(s)) return Number(s.replace(/[ .,]/g, ""));
  if (/^\d{1,3}(?: \d{3})+(?:[.,]\d+)?$/.test(s)) return Number(s.replace(/ /g, "").replace(",", "."));
  const n = Number(s.replace(/ /g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
}

/** Normalise an Uzbek / international phone to E.164 (+998901234567); null when not a phone. */
export function normalizePhoneE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = String(raw).replace(/[\s()\-.]/g, "");
  if (!d) return null;
  if (!d.startsWith("+")) {
    d = d.replace(/^00/, "");
    if (/^998\d{9}$/.test(d)) d = `+${d}`;
    else if (/^\d{9}$/.test(d)) d = `+998${d}`;
    else d = `+${d}`;
  }
  return /^\+[1-9]\d{7,14}$/.test(d) ? d : null;
}

export function normalizeText(text: string): string {
  return text
    .replace(/[ʻʼ‘’`´]/g, "'")
    .replace(/[  ]/g, " ")
    .replace(/[ \t]+/g, " ")
    .toLowerCase();
}

function clip(text: string, index: number, length: number, pad = 24): string {
  const start = Math.max(0, index - pad);
  const end = Math.min(text.length, index + length + pad);
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

// ------------------------------------------------------------ extractor ---

const NUM = "(\\d{1,3}(?:[ .,]\\d{3})+(?:[.,]\\d+)?|\\d+(?:[.,]\\d+)?)";
const B = "(?<![\\p{L}\\d])";
/** Ordinal endings written after a digit: "4-й этаж", "6-ой мкр", "4-chi qavat", "4-нчи қават". */
const ORD = "(?:\\s*[-–]?\\s*(?:ый|ий|ой|й|ом|inchi|nchi|chi|инчи|нчи|чи)(?![\\p{L}]))?";
const CUR_USD = "\\$|usd|у\\.?\\s?е\\.?|долл\\p{L}*|доллар\\p{L}*|dollar\\p{L}*|dollor\\p{L}*|dolar\\p{L}*|долар\\p{L}*";
const CUR_UZS = "so'm|сўм|сум\\p{L}*|som(?![\\p{L}])|sum(?![\\p{L}])|uzs";
const MULT_K = "ming|минг|тыс\\.?|тысяч\\p{L}*|тыщ\\p{L}*";
const MULT_M = "mln|млн|миллион\\p{L}*|million\\p{L}*|millon\\p{L}*";
const MULT_B = "mlrd|млрд|миллиард\\p{L}*";
const PRICE_WORDS = "narx\\p{L}*|нарх\\p{L}*|цен\\p{L}*|стоимост\\p{L}*|baho\\p{L}*|баҳо\\p{L}*|bahosi|за\\s+всё|за\\s+все";

const WORD_NUM: Record<string, number> = {
  bir: 1, ikki: 2, uch: 3, "to'rt": 4, tort: 4, besh: 5, olti: 6, yetti: 7,
  бир: 1, икки: 2, уч: 3, тўрт: 4, турт: 4, беш: 5, олти: 6, етти: 7,
};
const RU_ROOM_PREFIX: Array<[RegExp, number]> = [
  [/одно/, 1], [/двух/, 2], [/тр[её]х/, 3], [/четыр[её]х/, 4], [/пяти/, 5], [/шести/, 6],
];
const RU_ORDINAL: Array<[RegExp, number]> = [
  [/^перв/, 1], [/^втор/, 2], [/^трет/, 3], [/^четв[её]рт/, 4], [/^пят/, 5], [/^шест/, 6],
  [/^седьм/, 7], [/^восьм/, 8], [/^девят/, 9], [/^десят/, 10],
];
const UZ_ORDINAL: Record<string, number> = {
  birinchi: 1, ikkinchi: 2, uchinchi: 3, "to'rtinchi": 4, beshinchi: 5, oltinchi: 6, yettinchi: 7,
  sakkizinchi: 8, "to'qqizinchi": 9, "o'ninchi": 10,
  биринчи: 1, иккинчи: 2, учинчи: 3, тўртинчи: 4, бешинчи: 5, олтинчи: 6, еттинчи: 7,
};

type Pattern = { re: RegExp; field: DraftFieldKey; value: unknown; confidence: number };

const TYPE_PATTERNS: Pattern[] = [
  { re: new RegExp(`${B}(novostroyk\\p{L}*|новостройк\\p{L}*|yangi\\s+qurilish|янги\\s+қурилиш|yangi\\s+bino\\p{L}*|янги\\s+бино\\p{L}*|от\\s+застройщик\\p{L}*)`, "u"), field: "property_type", value: "new_build", confidence: 0.75 },
  { re: new RegExp(`${B}(kvartira\\p{L}*|квартир\\p{L}*|xonadon\\p{L}*|хонадон\\p{L}*|однушк\\p{L}*|двушк\\p{L}*|тр[её]шк\\p{L}*)`, "u"), field: "property_type", value: "apartment", confidence: 0.75 },
  { re: new RegExp(`${B}(hovli\\p{L}*|ҳовли\\p{L}*|ховли\\p{L}*|частный\\s+дом|коттедж\\p{L}*|kottej\\p{L}*|дом\\s+с\\s+участком|hovli\\s+uy)`, "u"), field: "property_type", value: "house_yard", confidence: 0.75 },
  { re: new RegExp(`${B}(yer\\s+uchastka\\p{L}*|ер\\s+участка\\p{L}*|земельн\\p{L}*\\s+участ\\p{L}*|участок|участк\\p{L}*|bo'sh\\s+yer|бўш\\s+ер|yer\\s+maydon\\p{L}*|tomorqa)`, "u"), field: "property_type", value: "land", confidence: 0.7 },
  { re: new RegExp(`${B}(do'kon\\p{L}*|дўкон\\p{L}*|магазин\\p{L}*|ofis\\p{L}*|офис\\p{L}*|tijorat\\p{L}*|тижорат\\p{L}*|коммерческ\\p{L}*|склад\\p{L}*|sklad\\p{L}*|kafe|кафе|ресторан\\p{L}*|restoran\\p{L}*|savdo\\s+(?:do'kon|maydon|markaz)\\p{L}*|бизнес\\p{L}*|biznes\\p{L}*|sex(?![\\p{L}])|цех\\p{L}*)`, "u"), field: "property_type", value: "commercial", confidence: 0.7 },
  { re: new RegExp(`${B}(noturar\\p{L}*|нотурар\\p{L}*|нежил\\p{L}*)`, "u"), field: "property_type", value: "other", confidence: 0.65 },
];

const DEAL_PATTERNS: Pattern[] = [
  { re: new RegExp(`${B}(ijaraga|ижарага|ijara(?![\\p{L}])|ижара(?![\\p{L}])|аренд\\p{L}*|сда[её]тся|сдаю|сдам|в\\s+аренду|kvartirant\\p{L}*|квартирант\\p{L}*)`, "u"), field: "deal_type", value: "rent", confidence: 0.8 },
  { re: new RegExp(`(oyiga|ойига|в\\s+месяц|/\\s?мес|в\\s+сутки|kuniga|кунига)`, "u"), field: "deal_type", value: "rent", confidence: 0.6 },
  { re: new RegExp(`${B}(sotiladi|сотилади|sotuvda|сотувда|sotaman|сотаман|sotuv(?![\\p{L}])|сотув(?![\\p{L}])|прода[её]тся|продаю|продам|продажа|на\\s+продажу)`, "u"), field: "deal_type", value: "sale", confidence: 0.8 },
];

const RENOVATION_PATTERNS: Pattern[] = [
  { re: new RegExp(`${B}(dizayner\\p{L}*|дизайнер\\p{L}*|авторск\\p{L}*\\s+ремонт)`, "u"), field: "renovation", value: "designer", confidence: 0.75 },
  { re: new RegExp(`${B}(yevro\\s?remont\\p{L}*|evro\\s?remont\\p{L}*|евро\\s?ремонт\\p{L}*|евроремонт\\p{L}*|yevro\\s?ta'mir\\p{L}*|evro\\s?ta'mir\\p{L}*|yangi\\s+ta'mir\\p{L}*|янги\\s+таъмир\\p{L}*|свеж\\p{L}*\\s+ремонт)`, "u"), field: "renovation", value: "euro", confidence: 0.75 },
  { re: new RegExp(`${B}(kosmetik\\p{L}*|косметик\\p{L}*|косметическ\\p{L}*|o'rta\\s+ta'mir\\p{L}*|ўрта\\s+таъмир\\p{L}*|средн\\p{L}*\\s+ремонт|ta'mirli|таъмирли|remontli|ремонтли)`, "u"), field: "renovation", value: "cosmetic", confidence: 0.65 },
  { re: new RegExp(`${B}(ta'mirsiz|таъмирсиз|remontsiz|ремонтсиз|без\\s+ремонта|bez\\s?r[ie]mon[td]\\p{L}*|под\\s+ремонт|коробк\\p{L}*|черн\\p{L}*\\s+отделк\\p{L}*|qora\\s+suvoq)`, "u"), field: "renovation", value: "none", confidence: 0.75 },
];

export interface ExtractOptions {
  /** Known Angren districts / mahallas (from the hududs table) to recognise addresses. */
  places?: string[];
}

function pushCandidate(out: FieldCandidate[], c: FieldCandidate) {
  if (c.value === undefined || c.value === null || c.value === "") return;
  out.push({ ...c, confidence: Math.max(0, Math.min(1, Math.round(c.confidence * 100) / 100)) });
}

function extractPrices(t: string, source: string, out: FieldCandidate[]) {
  const re = new RegExp(
    `(\\$\\s*)?${NUM}\\s*(${MULT_K}|${MULT_M}|${MULT_B}|k(?![\\p{L}]))?\\s*(${CUR_USD}|${CUR_UZS})?`,
    "giu"
  );
  const priceWordRe = new RegExp(`(${PRICE_WORDS})\\s*[:\\-–]?\\s*$`, "iu");
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    if (m[0].trim().length === 0) {
      re.lastIndex++;
      continue;
    }
    const dollarPrefix = Boolean(m[1]);
    const base = parseLooseNumber(m[2]);
    const mult = (m[3] || "").toLowerCase();
    const cur = (m[4] || "").toLowerCase();
    if (base === null) continue;
    const before = t.slice(Math.max(0, m.index - 30), m.index);
    const hasPriceWord = priceWordRe.test(before);
    const isK = mult === "k";
    if (!dollarPrefix && !cur && !hasPriceWord && !/^(mln|млн|милл|million|millon|mlrd|млрд)/.test(mult)) continue;
    if (isK && !cur && !dollarPrefix) continue;

    let factor = 1;
    if (isK || new RegExp(`^(${MULT_K})$`, "iu").test(mult)) factor = 1_000;
    else if (new RegExp(`^(${MULT_M})$`, "iu").test(mult)) factor = 1_000_000;
    else if (new RegExp(`^(${MULT_B})$`, "iu").test(mult)) factor = 1_000_000_000;
    const amount = Math.round(base * factor);

    let currency: ImportCurrency;
    let confidence = 0.8;
    if (dollarPrefix || new RegExp(`^(${CUR_USD})$`, "iu").test(cur)) currency = "USD";
    else if (cur) currency = "UZS";
    else if (factor >= 1_000_000) {
      currency = "UZS";
      confidence = 0.65;
    } else {
      currency = amount >= 5_000_000 ? "UZS" : "USD";
      confidence = 0.45;
    }
    if (hasPriceWord) confidence += 0.1;
    // Implausible amounts for real estate in Angren are kept but marked weak.
    const usd = currency === "USD" ? amount : amount / USD_UZS_RATE;
    if (usd < 30 || usd > 5_000_000) confidence = Math.min(confidence, 0.3);
    pushCandidate(out, {
      field: "price",
      value: { amount, currency },
      confidence,
      source,
      evidence: clip(t, m.index, m[0].length),
    });
  }
  const neg = new RegExp(`${B}(kelishiladi|kelishamiz|келишилади|келишамиз|torg(?![\\p{L}])|торг(?![\\p{L}])|торг\\s+уместен|договорн\\p{L}*)`, "u").exec(t);
  if (neg) pushCandidate(out, { field: "price_negotiable", value: true, confidence: 0.7, source, evidence: clip(t, neg.index, neg[0].length) });
}

function extractRooms(t: string, source: string, out: FieldCandidate[]) {
  // "xanali": how Whisper writes the spoken (dialect) "xonali".
  const digit = new RegExp(`${B}(\\d{1,2})\\s*[-–]?\\s*(xonali\\p{L}*|xona(?![\\p{L}])|xanali\\p{L}*|хонали\\p{L}*|хона(?![\\p{L}])|комнатн\\p{L}*|комнат\\p{L}*|комн\\.?|ком\\.)`, "gu");
  let m: RegExpExecArray | null;
  while ((m = digit.exec(t))) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 20) pushCandidate(out, { field: "rooms", value: n, confidence: 0.85, source, evidence: clip(t, m.index, m[0].length) });
  }
  const shortK = new RegExp(`${B}(\\d)\\s*[-–]?\\s*к(?:\\.|\\s|$)(?=\\s*(?:кв|квартир))`, "gu");
  while ((m = shortK.exec(t))) {
    pushCandidate(out, { field: "rooms", value: Number(m[1]), confidence: 0.7, source, evidence: clip(t, m.index, m[0].length) });
  }
  const words = new RegExp(`${B}(bir|ikki|uch|to'rt|tort|besh|olti|yetti|бир|икки|уч|тўрт|турт|беш|олти|етти)\\s*(xonali|xona(?![\\p{L}])|xanali|хонали|хона(?![\\p{L}]))`, "gu");
  while ((m = words.exec(t))) {
    const n = WORD_NUM[m[1]];
    if (n) pushCandidate(out, { field: "rooms", value: n, confidence: 0.8, source, evidence: clip(t, m.index, m[0].length) });
  }
  const ru = new RegExp(`${B}(одно|двух|тр[её]х|четыр[её]х|пяти|шести)\\s*-?\\s*комнатн\\p{L}*`, "gu");
  while ((m = ru.exec(t))) {
    const hit = RU_ROOM_PREFIX.find(([r]) => r.test(m![1]));
    if (hit) pushCandidate(out, { field: "rooms", value: hit[1], confidence: 0.85, source, evidence: clip(t, m.index, m[0].length) });
  }
  const slang: Array<[RegExp, number]> = [[/однушк/u, 1], [/двушк/u, 2], [/тр[её]шк/u, 3], [/студи[яю]|studiya/u, 1]];
  for (const [r, n] of slang) {
    const s = r.exec(t);
    if (s) pushCandidate(out, { field: "rooms", value: n, confidence: 0.6, source, evidence: clip(t, s.index, s[0].length) });
  }
  const labelled = new RegExp(`(xonalar\\s+soni|хоналар\\s+сони|комнат|кол-во\\s+комнат)\\s*[:\\-–]\\s*(\\d{1,2})`, "gu");
  while ((m = labelled.exec(t))) {
    pushCandidate(out, { field: "rooms", value: Number(m[2]), confidence: 0.85, source, evidence: clip(t, m.index, m[0].length) });
  }
}

function extractAreas(t: string, source: string, out: FieldCandidate[]) {
  const sqm = new RegExp(
    `${NUM}\\s*(m2|m²|м2|м²|kv\\.?\\s?m(?:etr\\p{L}*)?\\.?|кв\\.?\\s?м(?:етр\\p{L}*)?\\.?|kvm|квм|квадрат\\p{L}*(?:\\s+метр\\p{L}*)?|kvadrat\\p{L}*(?:\\s+metr\\p{L}*)?|metr\\s+kvadrat\\p{L}*|метр\\p{L}*\\s+квадрат\\p{L}*)`,
    "giu"
  );
  let m: RegExpExecArray | null;
  while ((m = sqm.exec(t))) {
    const v = parseLooseNumber(m[1]);
    if (v && v >= 5 && v <= 100_000) pushCandidate(out, { field: "area_sqm", value: v, confidence: 0.85, source, evidence: clip(t, m.index, m[0].length) });
  }
  const sot = new RegExp(`${NUM}\\s*(sotix\\p{L}*|sotih\\p{L}*|sotiq\\p{L}*|sotka\\p{L}*|sotok|сотих\\p{L}*|сотиқ\\p{L}*|сотк\\p{L}*|соток|сотых)`, "giu");
  while ((m = sot.exec(t))) {
    const v = parseLooseNumber(m[1]);
    if (v && v > 0 && v <= 10_000) pushCandidate(out, { field: "area_sotikh", value: v, confidence: 0.85, source, evidence: clip(t, m.index, m[0].length) });
  }
  const ga = new RegExp(`${NUM}\\s+(ga|га|gektar\\p{L}*|гектар\\p{L}*)(?![\\p{L}])`, "giu");
  while ((m = ga.exec(t))) {
    const v = parseLooseNumber(m[1]);
    if (v && v > 0 && v <= 100) pushCandidate(out, { field: "area_sotikh", value: Math.round(v * 100 * 100) / 100, confidence: 0.6, source, evidence: clip(t, m.index, m[0].length) });
  }
  const labelled = new RegExp(`(umumiy\\s+maydon\\p{L}*|maydon\\p{L}*|майдон\\p{L}*|площад\\p{L}*|общая\\s+площадь)\\s*[:\\-–]?\\s*${NUM}(?![\\d.,]|\\s*(?:m2|m²|м2|м²|kv|кв|sot|сот))`, "giu");
  while ((m = labelled.exec(t))) {
    const v = parseLooseNumber(m[2]);
    if (v && v >= 5 && v <= 100_000) pushCandidate(out, { field: "area_sqm", value: v, confidence: 0.55, source, evidence: clip(t, m.index, m[0].length) });
  }
}

function extractFloors(t: string, source: string, out: FieldCandidate[]) {
  let m: RegExpExecArray | null;
  const pair = /(?<![\d/])(\d{1,2})\s*\/\s*(\d{1,2})(?![\d/])/g;
  while ((m = pair.exec(t))) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    if (a < 1 || b < 1 || a > b || b > 40) continue;
    const ctx = t.slice(Math.max(0, m.index - 25), m.index + m[0].length + 25);
    const near = /qavat|қават|этаж|etaj|ýetaj/u.test(ctx);
    pushCandidate(out, { field: "floor", value: a, confidence: near ? 0.85 : 0.45, source, evidence: clip(t, m.index, m[0].length) });
    pushCandidate(out, { field: "total_floors", value: b, confidence: near ? 0.85 : 0.45, source, evidence: clip(t, m.index, m[0].length) });
  }
  const total = new RegExp(`${B}(\\d{1,2})\\s*[-–]?\\s*(qavatli|қаватли|etajli|этажли|этажн\\p{L}*|этажк\\p{L}*)`, "gu");
  while ((m = total.exec(t))) {
    const n = Number(m[1]);
    if (n >= 1 && n <= 40) pushCandidate(out, { field: "total_floors", value: n, confidence: 0.8, source, evidence: clip(t, m.index, m[0].length) });
  }
  const floor = new RegExp(`(?<![\\p{L}\\d/])(\\d{1,2})${ORD}\\s*[-–]?\\s*(?:qavat(?!li)\\p{L}*|қават(?!ли)\\p{L}*|etaj(?!li)\\p{L}*|этаж(?![нк]|ли)\\p{L}*)(?:\\s*(?:из|iz)\\s*(\\d{1,2}))?`, "gu");
  while ((m = floor.exec(t))) {
    const n = Number(m[1]);
    if (n >= 0 && n <= 40) pushCandidate(out, { field: "floor", value: n, confidence: 0.75, source, evidence: clip(t, m.index, m[0].length) });
    if (m[2]) {
      const tot = Number(m[2]);
      if (tot >= n && tot <= 40) pushCandidate(out, { field: "total_floors", value: tot, confidence: 0.8, source, evidence: clip(t, m.index, m[0].length) });
    }
  }
  const ruOrd = new RegExp(`${B}(\\p{L}+)\\s+этаж`, "gu");
  while ((m = ruOrd.exec(t))) {
    const hit = RU_ORDINAL.find(([r]) => r.test(m![1]));
    if (hit) pushCandidate(out, { field: "floor", value: hit[1], confidence: 0.7, source, evidence: clip(t, m.index, m[0].length) });
  }
  const uzOrd = new RegExp(`${B}([\\p{L}']+)\\s+(?:qavat|қават)`, "gu");
  while ((m = uzOrd.exec(t))) {
    const n = UZ_ORDINAL[m[1]];
    if (n) pushCandidate(out, { field: "floor", value: n, confidence: 0.7, source, evidence: clip(t, m.index, m[0].length) });
  }
  const labelled = new RegExp(`(qavatlar\\s+soni|қаватлар\\s+сони|этажность|этажей)\\s*[:\\-–]?\\s*(\\d{1,2})`, "gu");
  while ((m = labelled.exec(t))) {
    pushCandidate(out, { field: "total_floors", value: Number(m[2]), confidence: 0.8, source, evidence: clip(t, m.index, m[0].length) });
  }
}

function extractPhones(t: string, source: string, out: FieldCandidate[]) {
  const re = /(?<!\d)(\+?\s?998[\s-]?\(?\d{2}\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2}|\(?(?:9\d|3\d|7\d|8\d|5\d|6\d)\)?[\s-]?\d{3}[\s-]?\d{2}[\s-]?\d{2})(?!\d)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(t))) {
    const e164 = normalizePhoneE164(m[1]);
    if (e164 && /^\+998\d{9}$/.test(e164)) pushCandidate(out, { field: "contact_phone", value: e164, confidence: 0.8, source, evidence: clip(t, m.index, m[0].length, 8) });
  }
}

function extractAddress(original: string, t: string, source: string, out: FieldCandidate[], places: string[]) {
  let m: RegExpExecArray | null;
  const labelled = /(manzil|манзил|адрес|address|joylashuv|жойлашув|mo'ljal|мўлжал|ориентир)\s*[:\-–]\s*([^\n;!?]{3,80})/giu;
  while ((m = labelled.exec(t))) {
    const raw = original.slice(m.index + m[0].length - m[2].length, m.index + m[0].length).trim().replace(/[.,]+$/, "");
    // A landmark ("mo'ljal: maktab yonida") is weaker than an address or a district.
    const landmark = /^(mo'ljal|мўлжал|ориентир)/u.test(m[1]);
    pushCandidate(out, { field: "address", value: raw, confidence: landmark ? 0.4 : 0.7, source, evidence: clip(t, m.index, m[0].length, 4) });
  }
  const mavze = new RegExp(`${B}(\\d{1,2})${ORD}\\s*[-–]?\\s*(mavze|мавзе|мкр\\.?|микрорайон\\p{L}*|kvartal|квартал)`, "gu");
  while ((m = mavze.exec(t))) {
    const unit = /^(мкр|микрорайон)/u.test(m[2]) ? "мкр" : /^(kvartal|квартал)/u.test(m[2]) ? "kvartal" : "mavze";
    pushCandidate(out, { field: "address", value: `${m[1]}-${unit}`, confidence: 0.6, source, evidence: clip(t, m.index, m[0].length) });
  }
  const street = new RegExp(`${B}([\\p{L}'\\-]{3,30})\\s+(mahallas\\p{L}*|mahalla(?![\\p{L}])|маҳалла\\p{L}*|махалл\\p{L}*|ko'chas\\p{L}*|кўчас\\p{L}*|улиц\\p{L}*|massiv\\p{L}*|массив\\p{L}*)`, "gu");
  while ((m = street.exec(t))) {
    const raw = original.slice(m.index, m.index + m[0].length).trim();
    pushCandidate(out, { field: "address", value: raw, confidence: 0.55, source, evidence: clip(t, m.index, m[0].length) });
  }
  for (const place of places) {
    const p = normalizeText(place).trim();
    if (p.length < 4) continue;
    const idx = t.indexOf(p);
    if (idx >= 0) pushCandidate(out, { field: "address", value: place.trim(), confidence: 0.65, source, evidence: clip(t, idx, p.length) });
  }
}

/**
 * Rule-based extraction for Uzbek (Latin and Cyrillic) and Russian text: a post caption,
 * a speech transcript or the user's own message. Returns candidates, never final values.
 */
export function extractFromText(text: string | null | undefined, source: string, opts: ExtractOptions = {}): FieldCandidate[] {
  if (!text || !text.trim()) return [];
  const original = text.replace(/[ʻʼ‘’`´]/g, "'").replace(/[  ]/g, " ").replace(/[ \t]+/g, " ");
  const t = original.toLowerCase();
  const out: FieldCandidate[] = [];
  for (const p of [...TYPE_PATTERNS, ...DEAL_PATTERNS, ...RENOVATION_PATTERNS]) {
    const m = p.re.exec(t);
    if (m) pushCandidate(out, { field: p.field, value: p.value, confidence: p.confidence, source, evidence: clip(t, m.index, m[0].length) });
  }
  extractPrices(t, source, out);
  extractRooms(t, source, out);
  extractAreas(t, source, out);
  extractFloors(t, source, out);
  extractPhones(t, source, out);
  extractAddress(original, t, source, out, opts.places || []);
  return out;
}

// ---------------------------------------------------------------- merge ---

/** Fields expected for a category; the rest of the form is optional. */
export function expectedFields(type?: ImportPropertyType | null): string[] {
  const base = ["property_type", "deal_type", "price", "address", "location", "contact_phone"];
  switch (type) {
    case "apartment":
    case "new_build":
      return [...base, "rooms", "area_sqm", "floor", "total_floors", "renovation"];
    case "house_yard":
      return [...base, "rooms", "area_sqm", "area_sotikh", "total_floors", "renovation"];
    case "land":
      return [...base, "area_sotikh"];
    case "commercial":
    case "other":
      return [...base, "area_sqm", "renovation"];
    default:
      return base;
  }
}

function hasField(fields: DraftFields, key: string): boolean {
  if (key === "location") return Number.isFinite(fields.latitude) && Number.isFinite(fields.longitude);
  const v = (fields as Record<string, unknown>)[key];
  return v !== undefined && v !== null && v !== "";
}

export function computeUnknownFields(fields: DraftFields): string[] {
  return expectedFields(fields.property_type).filter((k) => !hasField(fields, k));
}

function sameValue(field: string, a: unknown, b: unknown): boolean {
  if (field === "price") {
    const pa = a as { amount: number; currency: string };
    const pb = b as { amount: number; currency: string };
    if (!pa || !pb || pa.currency !== pb.currency) return false;
    return Math.abs(pa.amount - pb.amount) <= Math.max(pa.amount, pb.amount) * 0.02;
  }
  if (typeof a === "number" && typeof b === "number") {
    const tol = field === "area_sqm" || field === "area_sotikh" ? 0.03 : 0;
    return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * tol;
  }
  if (typeof a === "string" && typeof b === "string") {
    if (field === "address") {
      // "Angren, 5 mkr" and "5-mkr" are the same place written twice; in Angren "mavze" is
      // the Uzbek word for "микрорайон", so "6-mavze" and "6-мкр" are the same district too.
      const norm = (x: string) =>
        x.toLowerCase().replace(/mavze|мавзе|микрорайон\p{L}*|мкр/gu, "mkr").replace(/[^\p{L}\d]+/gu, "");
      const na = norm(a);
      const nb = norm(b);
      return Boolean(na && nb && (na.includes(nb) || nb.includes(na)));
    }
    return a.trim().toLowerCase() === b.trim().toLowerCase();
  }
  return a === b;
}

/** Trusted values (the user's own answers, the admin's edits) as candidates. */
export function fieldsToCandidates(fields: DraftFields, source: "user" | "admin", confidence: number): FieldCandidate[] {
  const out: FieldCandidate[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null || value === "") continue;
    if (key === "currency" || key === "latitude" || key === "longitude" || key === "polygon") continue;
    if (key === "price") {
      out.push({ field: "price", value: { amount: Number(value), currency: fields.currency || "USD" }, confidence, source, evidence: "" });
      continue;
    }
    out.push({ field: key as DraftFieldKey, value, confidence, source, evidence: "" });
  }
  return out;
}

const PRIORITY: Record<string, number> = { admin: 3, user: 2 };

/**
 * Combine candidates into one draft. Priority: admin edits > the user's answers > AI
 * (highest confidence, agreement between sources raises it). Every disagreement is kept in
 * `conflicts` with all values and their evidence; a contested AI value gets a lower confidence.
 */
export function mergeCandidates(candidates: FieldCandidate[], trusted: { user?: DraftFields; admin?: DraftFields } = {}): MergeResult {
  const all: FieldCandidate[] = [
    ...(trusted.admin ? fieldsToCandidates(trusted.admin, "admin", 1) : []),
    ...(trusted.user ? fieldsToCandidates(trusted.user, "user", 0.95) : []),
    ...candidates,
  ];
  const byField = new Map<string, FieldCandidate[]>();
  for (const c of all) {
    const list = byField.get(c.field) || [];
    list.push(c);
    byField.set(c.field, list);
  }

  const fields: DraftFields = {};
  const confidence: Record<string, number> = {};
  const field_sources: Record<string, string> = {};
  const conflicts: FieldConflict[] = [];

  for (const [field, list] of byField) {
    const clusters: Array<{ value: unknown; items: FieldCandidate[] }> = [];
    for (const c of list) {
      const hit = clusters.find((cl) => sameValue(field, cl.value, c.value));
      if (hit) hit.items.push(c);
      else clusters.push({ value: c.value, items: [c] });
    }
    const score = (cl: { items: FieldCandidate[] }) => {
      const prio = Math.max(...cl.items.map((i) => PRIORITY[i.source] || 0));
      const best = Math.max(...cl.items.map((i) => i.confidence));
      const distinctSources = new Set(cl.items.map((i) => i.source)).size;
      return prio * 10 + best + 0.08 * (distinctSources - 1);
    };
    clusters.sort((a, b) => score(b) - score(a));
    const top = clusters[0];
    const topSources = Array.from(new Set(top.items.map((i) => i.source)));
    const trustedTop = top.items.some((i) => PRIORITY[i.source]);
    let conf = Math.max(...top.items.map((i) => i.confidence)) + 0.05 * (topSources.length - 1);
    if (clusters.length > 1 && !trustedTop) conf *= 0.6;
    conf = Math.round(Math.min(trustedTop ? 1 : 0.95, conf) * 100) / 100;

    if (field === "price") {
      const p = top.value as { amount: number; currency: ImportCurrency };
      fields.price = p.amount;
      fields.currency = p.currency;
      confidence.currency = conf;
      field_sources.currency = topSources.join("+");
    } else {
      (fields as Record<string, unknown>)[field] = top.value;
    }
    confidence[field] = conf;
    field_sources[field] = topSources.join("+");

    if (clusters.length > 1) {
      conflicts.push({
        field,
        chosen: top.value,
        options: clusters.map((cl) => ({
          value: cl.value,
          sources: Array.from(new Set(cl.items.map((i) => i.source))),
          evidence: Array.from(new Set(cl.items.map((i) => i.evidence).filter(Boolean))).slice(0, 3),
          confidence: Math.max(...cl.items.map((i) => i.confidence)),
        })),
      });
    }
  }

  for (const key of ["latitude", "longitude", "polygon"] as const) {
    const v = trusted.admin?.[key] ?? trusted.user?.[key];
    if (v !== undefined && v !== null) {
      (fields as Record<string, unknown>)[key] = v;
      confidence[key] = 1;
      field_sources[key] = trusted.admin?.[key] !== undefined ? "admin" : "user";
    }
  }
  if (hasField(fields, "location")) {
    confidence.location = 1;
    field_sources.location = field_sources.latitude;
  }
  // Without a price, a currency alone means nothing.
  if (fields.price === undefined) delete fields.currency;

  return { fields, confidence, field_sources, conflicts, unknown_fields: computeUnknownFields(fields) };
}

// ----------------------------------------------------------- duplicates ---

export function priceUsd(fields: DraftFields): number | null {
  if (!fields.price || !Number.isFinite(fields.price)) return null;
  return fields.currency === "UZS" ? fields.price / USD_UZS_RATE : fields.price;
}

function twoSignificant(n: number): number {
  if (n <= 0) return 0;
  const p = Math.pow(10, Math.floor(Math.log10(n)) - 1);
  return Math.round(n / p) * p;
}

/** Exact fingerprint of an object's key facts (null when too little is known). */
export function objectFingerprint(fields: DraftFields): string | null {
  if (!fields.property_type) return null;
  const usd = priceUsd(fields);
  const known = [fields.rooms, fields.area_sqm, fields.area_sotikh, usd].filter((v) => v !== undefined && v !== null).length;
  if (known < 2) return null;
  return [
    "fp1",
    fields.property_type,
    fields.deal_type || "?",
    `r${fields.rooms ?? "?"}`,
    `a${fields.area_sqm ? Math.round(fields.area_sqm / 5) * 5 : "?"}`,
    `s${fields.area_sotikh ? Math.round(fields.area_sotikh) : "?"}`,
    `f${fields.floor ?? "?"}`,
    `p${usd ? twoSignificant(usd) : "?"}`,
  ].join("|");
}

function close(a: number, b: number, tol: number): boolean {
  return Math.abs(a - b) <= Math.max(Math.abs(a), Math.abs(b)) * tol;
}

/**
 * Whether two drafts / properties describe the same object (a repost of the same flat):
 * same category, no contradicting key fact, and at least two matching key facts.
 */
export function isLikelySameObject(a: DraftFields, b: DraftFields): boolean {
  if (!a.property_type || a.property_type !== b.property_type) return false;
  if (a.deal_type && b.deal_type && a.deal_type !== b.deal_type) return false;
  let matches = 0;
  const check = (x: number | undefined | null, y: number | undefined | null, tol: number) => {
    if (x === undefined || x === null || y === undefined || y === null) return true;
    if (close(x, y, tol)) {
      matches++;
      return true;
    }
    return false;
  };
  if (!check(a.rooms, b.rooms, 0)) return false;
  if (!check(a.area_sqm, b.area_sqm, 0.04)) return false;
  if (!check(a.area_sotikh, b.area_sotikh, 0.04)) return false;
  if (!check(a.floor, b.floor, 0)) return false;
  if (!check(priceUsd(a), priceUsd(b), 0.06)) return false;
  return matches >= 2;
}

// ------------------------------------------------------------ conversion ---

const TYPE_TITLES: Record<ImportPropertyType, { uz: string; ru: string }> = {
  apartment: { uz: "Kvartira", ru: "Квартира" },
  house_yard: { uz: "Hovli uy", ru: "Дом" },
  land: { uz: "Yer uchastkasi", ru: "Земельный участок" },
  commercial: { uz: "Tijorat obyekti", ru: "Коммерческий объект" },
  new_build: { uz: "Yangi qurilish", ru: "Новостройка" },
  other: { uz: "Noturar obyekt", ru: "Нежилой объект" },
};

export function propertyTypeLabel(type: string | null | undefined, lang: "uz" | "ru"): string {
  const t = TYPE_TITLES[(type || "other") as ImportPropertyType] || TYPE_TITLES.other;
  return t[lang];
}

/**
 * The property the admin's «E’lonlar tizimiga o‘tkazish» creates. ALWAYS a draft: the AI
 * never publishes; the admin publishes it by hand in the usual property editor.
 */
export function draftToPropertyInput(fields: DraftFields, photos: string[], videoUrl?: string | null): Record<string, unknown> {
  const type: ImportPropertyType = fields.property_type || "other";
  const deal: ImportDealType = fields.deal_type || "sale";
  const t = TYPE_TITLES[type];
  const parts = (lang: "uz" | "ru") => {
    const out: string[] = [t[lang]];
    if (fields.rooms && type !== "land") out.push(lang === "uz" ? `${fields.rooms} xonali` : `${fields.rooms}-комн.`);
    if (fields.area_sqm) out.push(`${fields.area_sqm} m²`);
    if (fields.area_sotikh && (type === "land" || type === "house_yard")) out.push(lang === "uz" ? `${fields.area_sotikh} sotix` : `${fields.area_sotikh} сот.`);
    if (fields.address) out.push(fields.address);
    return out.join(" — ").slice(0, 150);
  };
  const amount = Number(fields.price) || 0;
  const currency: ImportCurrency = fields.currency === "UZS" ? "UZS" : "USD";
  const priceUzs = currency === "UZS" ? amount : Math.round(amount * USD_UZS_RATE);
  const priceUsdValue = currency === "USD" ? amount : Math.round(amount / USD_UZS_RATE);
  const hasCoords = Number.isFinite(fields.latitude) && Number.isFinite(fields.longitude);
  return {
    status: "draft",
    deal_type: deal,
    transaction_type: deal,
    property_type: type,
    title_uz: parts("uz"),
    title_ru: parts("ru"),
    description_uz: fields.description || "",
    description_ru: fields.description || "",
    price: priceUzs,
    price_uzs: priceUzs,
    price_usd: priceUsdValue,
    currency,
    price_negotiable: false,
    bargain_allowed: Boolean(fields.price_negotiable),
    area: fields.area_sqm || 0,
    area_sqm: fields.area_sqm || 0,
    area_sotikh: fields.area_sotikh || undefined,
    rooms: fields.rooms || undefined,
    floor: fields.floor || undefined,
    total_floors: fields.total_floors || undefined,
    renovation: fields.renovation || undefined,
    address: fields.address || "",
    address_uz: fields.address || "",
    address_ru: fields.address || "",
    ...(hasCoords
      ? { latitude: fields.latitude, longitude: fields.longitude, coordinates: { lat: fields.latitude, lng: fields.longitude } }
      : {}),
    polygon_coordinates: Array.isArray(fields.polygon) && fields.polygon.length >= 3 ? fields.polygon : undefined,
    photos,
    images: photos,
    main_image: photos[0],
    video_url: videoUrl || undefined,
    contact_phone: fields.contact_phone || "",
    owner_phone: fields.contact_phone || "",
    owner_phone_visible: false,
    badges: [],
  };
}

/** Validate and clean admin-edited draft fields (unknown keys dropped, ranges checked). */
export function sanitizeDraftFields(input: unknown): DraftFields {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const out: DraftFields = {};
  const num = (v: unknown, min: number, max: number, int = false): number | undefined => {
    if (v === undefined || v === null || v === "") return undefined;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) return undefined;
    return n;
  };
  const str = (v: unknown, max: number): string | undefined => {
    if (typeof v !== "string") return undefined;
    const s = v.trim();
    return s ? s.slice(0, max) : undefined;
  };
  if (IMPORT_PROPERTY_TYPES.includes(src.property_type as ImportPropertyType)) out.property_type = src.property_type as ImportPropertyType;
  if (DEAL_TYPES.includes(src.deal_type as ImportDealType)) out.deal_type = src.deal_type as ImportDealType;
  if (RENOVATIONS.includes(src.renovation as ImportRenovation)) out.renovation = src.renovation as ImportRenovation;
  out.price = num(src.price, 1, 1e13);
  if (src.currency === "USD" || src.currency === "UZS") out.currency = src.currency;
  if (typeof src.price_negotiable === "boolean") out.price_negotiable = src.price_negotiable;
  out.rooms = num(src.rooms, 0, 50, true);
  out.area_sqm = num(src.area_sqm, 1, 1_000_000);
  out.area_sotikh = num(src.area_sotikh, 0.1, 100_000);
  out.floor = num(src.floor, -2, 100, true);
  out.total_floors = num(src.total_floors, 1, 100, true);
  out.address = str(src.address, 200);
  out.description = str(src.description, 4000);
  const phone = normalizePhoneE164(typeof src.contact_phone === "string" ? src.contact_phone : null);
  if (phone) out.contact_phone = phone;
  const lat = num(src.latitude, -90, 90);
  const lng = num(src.longitude, -180, 180);
  if (lat !== undefined && lng !== undefined) {
    out.latitude = lat;
    out.longitude = lng;
  }
  if (Array.isArray(src.polygon)) {
    const poly = (src.polygon as unknown[])
      .filter((p): p is [number, number] => Array.isArray(p) && p.length === 2 && p.every((x) => Number.isFinite(Number(x))))
      .map((p) => [Number(p[0]), Number(p[1])] as [number, number])
      .slice(0, 200);
    if (poly.length >= 3) out.polygon = poly;
  }
  for (const k of Object.keys(out) as DraftFieldKey[]) if (out[k] === undefined) delete out[k];
  if (out.price === undefined) delete out.currency;
  return out;
}

// --------------------------------------------------------------- frames ---

/** A detected person: detector confidence and the share of the frame its box covers (0..1). */
export type FramePerson = { score: number; area: number };
/** `people` is null when the person detector could not run (then frames are chosen as before). */
export type FrameCandidate = { time: number; score: number; people?: FramePerson[] | null };
export type ChosenFrame<T extends FrameCandidate = FrameCandidate> = T & { hasPerson: boolean | null };

export const PERSON_MIN_SCORE = 0.45;
/** Below this share of the frame a "person" is a far-away figure or a false hit (0.3 %). */
export const PERSON_MIN_AREA = 0.003;
const FRAME_MIN_QUALITY = 0.15;
/** People-free frames this close are still different views; a person in the photo is worse. */
const FRAME_MIN_GAP_PEOPLE_FREE = 2;

export function frameHasPerson(people: FramePerson[] | null | undefined): boolean | null {
  if (!Array.isArray(people)) return null;
  return people.some((p) => p.score >= PERSON_MIN_SCORE && p.area >= PERSON_MIN_AREA);
}

function personArea(people: FramePerson[] | null | undefined): number {
  return (people || []).filter((p) => p.score >= PERSON_MIN_SCORE).reduce((sum, p) => sum + p.area, 0);
}

/**
 * The 3–4 listing photos from a video's candidate frames. A listing photo should show the
 * property, not the realtor: frames without people come first (the first is the cover), even
 * at lower quality; frames with a person only fill the remaining places (smallest person first)
 * and are returned with `hasPerson: true` so the worker can leave them unselected.
 */
export function chooseFrames<T extends FrameCandidate>(cands: T[], duration: number): ChosenFrame<T>[] {
  if (!duration || duration < 1) return [];
  const want = duration < 8 ? 3 : 4;
  const minGap = duration / (want * 2);
  const usable = cands.filter((c) => c.score >= FRAME_MIN_QUALITY).map((c) => ({ ...c, hasPerson: frameHasPerson(c.people) }));
  const byQuality = (a: { score: number }, b: { score: number }) => b.score - a.score;
  const free = usable.filter((c) => c.hasPerson === false).sort(byQuality);
  const unknown = usable.filter((c) => c.hasPerson === null).sort(byQuality);
  const withPerson = usable
    .filter((c) => c.hasPerson === true)
    .sort((a, b) => personArea(a.people) - personArea(b.people) || b.score - a.score);
  const chosen: ChosenFrame<T>[] = [];
  const add = (list: ChosenFrame<T>[], gap: number) => {
    for (const c of list) {
      if (chosen.length >= want) return;
      if (chosen.every((x) => x !== c && Math.abs(x.time - c.time) >= gap)) chosen.push(c);
    }
  };
  add(free, minGap);
  add(free, Math.min(minGap, FRAME_MIN_GAP_PEOPLE_FREE));
  add(unknown, minGap);
  add(withPerson, minGap);
  const rank = (c: ChosenFrame<T>) => (c.hasPerson === false ? 0 : c.hasPerson === null ? 1 : 2);
  return chosen.sort((a, b) => rank(a) - rank(b) || a.time - b.time);
}

/** Can the worker download and analyse this video (Bot API file limit, 3-minute limit)? */
export function isAnalysableVideo(m: { size?: number | null; duration?: number | null }): boolean {
  if (m.size && m.size > MAX_VIDEO_BYTES) return false;
  if (m.duration && m.duration > MAX_VIDEO_SECONDS) return false;
  return true;
}

const RENOVATION_TITLES: Record<ImportRenovation, { uz: string; ru: string }> = {
  none: { uz: "Ta’mirsiz", ru: "Без ремонта" },
  cosmetic: { uz: "O‘rta ta’mir", ru: "Средний ремонт" },
  euro: { uz: "Yangi (yevro) ta’mir", ru: "Евроремонт" },
  designer: { uz: "Dizaynerlik ta’miri", ru: "Дизайнерский ремонт" },
};

/** 55000 → «55 000» with a plain space (toLocaleString gives a no-break space). */
export function groupDigits(n: number): string {
  return Math.round(n).toLocaleString("ru-RU").replace(/[\u00a0\u202f]/g, " ");
}

/** What the bot understood, for the seller: one line per known field. */
export function summarizeFields(f: DraftFields, lang: "uz" | "ru", opts: { phone?: string | null } = {}): string {
  const dash = "—";
  const L = (uz: string, ru: string) => (lang === "ru" ? ru : uz);
  const lines: string[] = [];
  lines.push(`🏠 ${L("Turi", "Тип")}: ${f.property_type ? propertyTypeLabel(f.property_type, lang) : dash}`);
  lines.push(`🏷 ${L("Bitim", "Сделка")}: ${f.deal_type ? (f.deal_type === "rent" ? L("Ijara", "Аренда") : L("Sotuv", "Продажа")) : dash}`);
  lines.push(`💵 ${L("Narx", "Цена")}: ${f.price ? `${groupDigits(f.price)} ${f.currency === "UZS" ? L("so‘m", "сум") : f.currency === "USD" ? "$" : ""}`.trim() : dash}${f.price_negotiable ? L(" (kelishiladi)", " (торг)") : ""}`);
  if (f.rooms !== undefined && f.property_type !== "land") lines.push(`🚪 ${L("Xonalar", "Комнат")}: ${f.rooms}`);
  if (f.area_sqm) lines.push(`📐 ${L("Maydon", "Площадь")}: ${f.area_sqm} m²`);
  if (f.area_sotikh) lines.push(`🌱 ${L("Yer", "Участок")}: ${f.area_sotikh} ${L("sotix", "сот.")}`);
  if (f.floor !== undefined || f.total_floors !== undefined) lines.push(`🏢 ${L("Qavat", "Этаж")}: ${f.floor ?? dash}/${f.total_floors ?? dash}`);
  if (f.renovation) lines.push(`🛠 ${L("Ta’mir", "Ремонт")}: ${RENOVATION_TITLES[f.renovation]?.[lang] || f.renovation}`);
  if (f.address) lines.push(`📍 ${L("Manzil", "Адрес")}: ${f.address}`);
  const phone = f.contact_phone || opts.phone;
  if (phone) lines.push(`📞 ${L("Telefon", "Телефон")}: ${phone}`);
  if (f.description) lines.push(`📝 ${f.description.slice(0, 300)}`);
  return lines.join("\n");
}

// ------------------------------------------------------- required fields ---

/**
 * What a listing cannot do without (the owner's list, 2026-12-13): type, sale or rent, price,
 * address and, by type, rooms, floor of how many, land area (sotix ↔ m²) and condition.
 * Asked by the bot in this order when the seller did not say them.
 */
export type RequiredField =
  | "property_type" | "deal_type" | "price" | "currency" | "rooms" | "area_sotikh" | "area_sqm"
  | "floor" | "total_floors" | "renovation" | "address";

export function requiredFields(type?: ImportPropertyType | null): RequiredField[] {
  const head: RequiredField[] = ["property_type", "deal_type", "price", "currency"];
  switch (type) {
    case "apartment":
    case "new_build":
      return [...head, "rooms", "floor", "total_floors", "renovation", "address"];
    case "house_yard":
      return [...head, "rooms", "area_sotikh", "renovation", "address"];
    case "land":
      return [...head, "area_sotikh", "address"];
    case "commercial":
    case "other":
      return [...head, "area_sqm", "renovation", "address"];
    default:
      return [...head, "address"];
  }
}

/** 1 sotix = 100 m². */
export const SQM_PER_SOTIKH = 100;

/**
 * For a house with a yard or land: the land area said in sotix is also given in m², and the
 * other way round (the owner asked for both).
 */
export function fillAreas<F extends DraftFields>(f: F): F {
  if (f.property_type !== "house_yard" && f.property_type !== "land") return f;
  const out = { ...f };
  if (out.area_sotikh && !out.area_sqm) out.area_sqm = Math.round(out.area_sotikh * SQM_PER_SOTIKH);
  else if (out.area_sqm && !out.area_sotikh) out.area_sotikh = Math.round((out.area_sqm / SQM_PER_SOTIKH) * 10) / 10;
  return out;
}

/** The first required field that is still missing, or null when the listing is complete. */
export function firstMissingField(fields: DraftFields): RequiredField | null {
  const f = fillAreas(fields);
  for (const k of requiredFields(f.property_type)) {
    if (k === "price") {
      if (!f.price) return "price";
      continue;
    }
    if (k === "currency") {
      if (f.price && !f.currency) return "currency";
      continue;
    }
    const v = (f as Record<string, unknown>)[k];
    if (v === undefined || v === null || v === "") return k;
  }
  return null;
}

// ---------------------------------------------------------- description ---

type Feature = { key: string; group: "comfort" | "near" | "deal"; uz: string; ru: string; re: RegExp; not?: RegExp };

const FEATURES: Feature[] = [
  { key: "gas", group: "comfort", uz: "gaz", ru: "газ", re: /(^|[^\p{L}])(gaz|газ)(?![\p{L}])|газлаштир|gazlashtir/u },
  { key: "water", group: "comfort", uz: "suv", ru: "вода", re: /(^|[^\p{L}])(suv|сув|вода|водопровод\p{L}*)(?![\p{L}])/u },
  { key: "power", group: "comfort", uz: "elektr", ru: "электричество", re: /(^|[^\p{L}])(svet|свет|elektr\p{L}*|электр\p{L}*)(?![\p{L}])/u },
  { key: "sewer", group: "comfort", uz: "kanalizatsiya", ru: "канализация", re: /kanalizats|канализац/u },
  { key: "heating", group: "comfort", uz: "isitish tizimi", ru: "отопление", re: /isitish|иситиш|отоплен|kotel|котел|котёл|qozon/u },
  { key: "furniture", group: "comfort", uz: "mebel", ru: "мебель", re: /mebel|мебел/u, not: /mebelsiz|мебелсиз|без\s+мебел/u },
  { key: "appliances", group: "comfort", uz: "maishiy texnika", ru: "бытовая техника", re: /texnika|техника/u },
  { key: "conditioner", group: "comfort", uz: "konditsioner", ru: "кондиционер", re: /konditsioner|кондиционер|кондитсионер/u },
  { key: "internet", group: "comfort", uz: "internet", ru: "интернет", re: /internet|интернет/u },
  { key: "windows", group: "comfort", uz: "plastik derazalar", ru: "пластиковые окна", re: /plastik\s+(deraza|oyna|rom)|пластик\p{L}*\s+(дераза|окн|ром)|евроокн|yevro\s?(deraza|oyna)/u },
  { key: "balcony", group: "comfort", uz: "balkon", ru: "балкон", re: /balkon|балкон|lodjiya|лоджи/u },
  { key: "garage", group: "comfort", uz: "garaj", ru: "гараж", re: /garaj|гараж|parkovka|парковк|avtoturargoh/u },
  { key: "basement", group: "comfort", uz: "yerto‘la", ru: "подвал", re: /podval|подвал|yerto'la|ертўла|ертула/u },
  { key: "garden", group: "comfort", uz: "mevali bog‘", ru: "сад", re: /mevali|мевали|bog'i|боғи|(^|[^\p{L}])сад(?![\p{L}])|daraxt|дарахт|узум|uzumzor/u },
  { key: "school", group: "near", uz: "maktab", ru: "школа", re: /maktab|мактаб|школ/u },
  { key: "kindergarten", group: "near", uz: "bog‘cha", ru: "детский сад", re: /bog'cha|боғча|богча|детск\p{L}*\s+сад|садик/u },
  { key: "market", group: "near", uz: "bozor", ru: "рынок", re: /bozor|бозор|рын(о|к)/u },
  { key: "transport", group: "near", uz: "jamoat transporti", ru: "остановка транспорта", re: /bekat|бекат|avtobus|автобус|остановк|marshrut|маршрут/u },
  { key: "hospital", group: "near", uz: "shifoxona", ru: "больница", re: /shifoxona|шифохона|kasalxona|касалхона|поликлиник|больниц/u },
  { key: "documents", group: "deal", uz: "Hujjatlari tayyor.", ru: "Документы готовы.", re: /hujjat|ҳужжат|хужжат|документ|kadastr|кадастр/u },
  { key: "mortgage", group: "deal", uz: "Ipotekaga mos.", ru: "Подходит под ипотеку.", re: /ipoteka|ипотек/u },
  { key: "exchange", group: "deal", uz: "Almashtirish ko‘rib chiqiladi.", ru: "Рассматривается обмен.", re: /obmen|обмен|almashtir|алмаштир/u },
];

/** Facts the form has no field for (gas, furniture, a school nearby…), found in what the seller said. */
export function extractFeatures(texts: Array<string | null | undefined>): { keys: string[]; landmark: string | null } {
  const t = texts.filter(Boolean).join("\n").replace(/[ʻʼ‘’`´]/g, "'").toLowerCase();
  const keys: string[] = [];
  for (const f of FEATURES) if (f.re.test(t) && !(f.not && f.not.test(t))) keys.push(f.key);
  const orig = texts.filter(Boolean).join("\n").replace(/[ʻʼ‘’`´]/g, "'");
  const lm = /(?:mo'ljal|мўлжал|мулжал|ориентир)\s*[:\-–]?\s*([^\n.,;!?]{3,60})/iu.exec(orig);
  return { keys, landmark: lm ? lm[1].trim() : null };
}

const RENOVATION_STATE: Record<ImportRenovation, { uz: string; ru: string }> = {
  none: { uz: "ta’mirsiz", ru: "без ремонта" },
  cosmetic: { uz: "o‘rta ta’mirli", ru: "со средним ремонтом" },
  euro: { uz: "yevro ta’mirli", ru: "с евроремонтом" },
  designer: { uz: "dizaynerlik ta’mirli", ru: "с дизайнерским ремонтом" },
};

/**
 * The listing description, a little more detailed than the form: built only from what the
 * seller said (fields + facts found in the texts), never invented. Free, no AI service.
 */
export function composeDescription(fields: DraftFields, texts: Array<string | null | undefined>, lang: "uz" | "ru"): string {
  const f = fillAreas(fields);
  const ru = lang === "ru";
  const type = (f.property_type || "other") as ImportPropertyType;
  const typeName = TYPE_TITLES[type][ru ? "ru" : "uz"].toLowerCase();
  const parts: string[] = [];
  const deal = f.deal_type === "rent" ? (ru ? "Сдаётся в аренду" : "Ijaraga beriladi") : ru ? "Продаётся" : "Sotiladi";
  const what = f.rooms && type !== "land" ? (ru ? `${typeName}, ${f.rooms} комн.` : `${f.rooms} xonali ${typeName}`) : typeName;
  parts.push(`${deal}: ${what}${f.address ? `, ${f.address}` : ""}.`.replace(/\.\./g, "."));
  if ((type === "apartment" || type === "new_build") && f.floor) {
    parts.push(
      ru
        ? `Расположена на ${f.floor}-м этаже${f.total_floors ? ` ${f.total_floors}-этажного дома` : ""}.`
        : `${f.total_floors ? `${f.total_floors} qavatli binoning ` : ""}${f.floor}-qavatida joylashgan.`
    );
  } else if (type === "house_yard" && f.total_floors) {
    parts.push(ru ? `Дом ${f.total_floors}-этажный.` : `Uy ${f.total_floors} qavatli.`);
  }
  if (type === "house_yard" || type === "land") {
    if (f.area_sotikh) parts.push(ru ? `Участок ${f.area_sotikh} сот. (${f.area_sqm} м²).` : `Yer maydoni ${f.area_sotikh} sotix (${f.area_sqm} m²).`);
  } else if (f.area_sqm) {
    parts.push(ru ? `Общая площадь ${f.area_sqm} м².` : `Umumiy maydoni ${f.area_sqm} m².`);
  }
  if (f.renovation && type !== "land") {
    const st = RENOVATION_STATE[f.renovation][ru ? "ru" : "uz"];
    parts.push(ru ? `Состояние: ${st}.` : `Holati: ${st}.`);
  }
  const { keys, landmark } = extractFeatures(texts);
  const pick = (g: Feature["group"]) => FEATURES.filter((x) => x.group === g && keys.includes(x.key)).map((x) => (ru ? x.ru : x.uz));
  const comfort = pick("comfort");
  if (comfort.length) parts.push(ru ? `Есть: ${comfort.join(", ")}.` : `Mavjud: ${comfort.join(", ")}.`);
  const near = pick("near");
  if (near.length) parts.push(ru ? `Рядом: ${near.join(", ")}.` : `Yaqinida: ${near.join(", ")}.`);
  if (landmark) parts.push(ru ? `Ориентир: ${landmark}.` : `Mo‘ljal: ${landmark}.`);
  parts.push(...pick("deal"));
  if (f.price) {
    const cur = f.currency === "UZS" ? (ru ? "сум" : "so‘m") : "$";
    const rent = f.deal_type === "rent" ? (ru ? " в месяц" : " (oyiga)") : "";
    const neg = f.price_negotiable ? (ru ? ", торг уместен" : ", kelishiladi") : "";
    parts.push(ru ? `Цена: ${groupDigits(f.price)} ${cur}${rent}${neg}.` : `Narxi: ${groupDigits(f.price)} ${cur}${rent}${neg}.`);
  }
  return parts.join(" ").replace(/\s+/g, " ").trim().slice(0, 2000);
}

/**
 * mergeCandidates, plus the description written from what was said (composeDescription),
 * unless the admin or another source already gave one. Field source: "generated".
 */
export function mergeWithDescription(
  candidates: FieldCandidate[],
  trusted: { user?: DraftFields; admin?: DraftFields },
  texts: Array<string | null | undefined>,
  lang: "uz" | "ru"
): MergeResult {
  const first = mergeCandidates(candidates, trusted);
  if (trusted.admin?.description || trusted.user?.description || candidates.some((c) => c.field === "description")) return first;
  const description = composeDescription(first.fields, texts, lang);
  if (!description) return first;
  return mergeCandidates(
    [...candidates, { field: "description", value: description, source: "generated", confidence: 0.9, evidence: "written from what the seller said" }],
    trusted
  );
}


// Native Telegram form. Keep the selected category authoritative.
export function listingFacts(raw: string, category: string) {
  const normalized = raw.replace(/(\d)\s*(?:минг|тыс\.?|ming)\s*(?:доллар(?:ов)?|dollar|usd|\$)/giu,"$1 000 USD")
    .replace(/(\d)\s*(?:хонали|хоналик|xonali[k]?)/giu,"$1 комнат")
    .replace(/(\d)\s*(?:квадрат(?:ов)?|кв\.?\s*м|kvadrat)/giu,"$1 м²");
  const {fields:f} = mergeCandidates(extractFromText(normalized,"text"));
  const address = raw.match(/(?:адрес|манзил|manzil)\s*[:=-]?\s*([^,;\n]+)/iu)?.[1]?.trim() || f.address;
  const apt = category === "apartment";
  const plot = category === "land" || category === "house";
  const pair = normalized.match(/(?:этаж|қават|qavat)\s*[: -]?\s*(\d{1,2})\s*\/\s*(\d{1,2})/iu);
  const facts = {
    location:address, currency:f.currency, price:f.price,
    rooms:apt || category==="house" ? f.rooms : undefined,
    area:category==="land" ? undefined : f.area_sqm, plot:plot ? f.area_sotikh : undefined,
    floor:apt ? (pair ? +pair[1] : f.floor) : undefined,
    total_floors:apt ? (pair ? +pair[2] : f.total_floors) : undefined,
  };
  return Object.fromEntries(Object.entries(facts).filter(([,v])=>v!=null));
}
