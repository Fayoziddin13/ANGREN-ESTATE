/**
 * Gemini (Google, free tier) reads what a seller tells the bot about the property — a Telegram
 * voice note or free text, in Uzbek (Latin or Cyrillic, often colloquial) or Russian — and
 * returns listing fields. The owner chose Gemini on 2026-12-12, knowing that on the free tier
 * Google uses the content to improve its products.
 *
 * Without GEMINI_API_KEY nothing is called. Any failure returns null: the bot then reads text
 * with the rules extractor and asks for text instead of a voice note. The seller sees the result
 * and confirms or corrects it before anything reaches the admin; nothing is ever published.
 */
import { IMPORT_PROPERTY_TYPES, RENOVATIONS, sanitizeDraftFields, type DraftFields } from "./core";

/** Free-tier Flash-Lite / Flash models that take audio (official pricing page, 2026-12-12). */
export const GEMINI_DEFAULT_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3-flash-preview"];
const API = "https://generativelanguage.googleapis.com/v1beta/models";
const CALL_TIMEOUT_MS = 20_000;
const TOTAL_TIMEOUT_MS = 40_000;

type Env = Record<string, string | undefined>;

export interface GeminiConfig {
  key: string;
  models: string[];
}

/** GEMINI_API_KEY (required); GEMINI_MODEL — optional preferred model(s), comma-separated. */
export function geminiConfig(env: Env = process.env): GeminiConfig | null {
  const key = (env.GEMINI_API_KEY || "").trim();
  if (!key) return null;
  const preferred = (env.GEMINI_MODEL || "")
    .split(",")
    .map((m) => m.trim())
    .filter((m) => /^[\w.-]+$/.test(m));
  return { key, models: Array.from(new Set([...preferred, ...GEMINI_DEFAULT_MODELS])) };
}

export interface UnderstandInput {
  text?: string | null;
  audio?: { data: Uint8Array; mime: string } | null;
  lang: "uz" | "ru";
}

export interface Understood {
  fields: DraftFields;
  /** Verbatim transcription of a voice note (null for text). */
  transcript: string | null;
  model: string;
}

export const GEMINI_INSTRUCTIONS = `You read what a property seller in Angren (Tashkent region, Uzbekistan) sent to a real-estate bot: a voice message or a text, in Uzbek (Latin or Cyrillic script, often colloquial or regional dialect) or Russian. Fill in the listing fields.

Rules:
- Use only what the seller actually said in THIS message. Never guess or invent. Leave a field null when it was not said.
- property_type: apartment (kvartira, квартира), house_yard (hovli, hovli uy, частный дом), land (yer, uchastka, участок), commercial (do'kon, ofis, магазин, офис), new_build (yangi qurilish, новостройка), other.
- deal_type: sale (sotiladi, продаётся) or rent (ijaraga, аренда).
- price: the number only. currency: USD for dollars, $, у.е.; UZS for so'm, сум. "55 ming dollar" = 55000 USD; "650 million so'm" = 650000000 UZS. For rent, the monthly price. price_negotiable: true only if bargaining is mentioned (kelishiladi, torg, торг).
- rooms: number of rooms (xona, комнат). area_sqm: home area in m². area_sotikh: land in sotix (сотка). floor and total_floors: "4/9", "4-qavat, 9 qavatli uy", "4 этаж из 9"; Uzbek ordinals: birinchi=1, ikkinchi=2, uchinchi=3, to'rtinchi=4, beshinchi=5.
- renovation: none (ta'mirsiz, remontsiz, без ремонта), cosmetic (o'rta ta'mir, косметический), euro (yevro ta'mir, yangi ta'mir, евроремонт), designer (dizaynerlik).
- address: mavze / mahalla / district, street and landmark (mo'ljal) as said, cleaned up. Angren districts are often called "N-mavze" (for example 5-1 mavze, 6-mavze).
- contact_phone: only if the seller dictated a phone number.
- description: 1-3 short sentences with the other useful details (condition, balcony, furniture, documents, heating, utilities). No phone numbers, nothing already in the fields above. Uzbek in Latin script if the seller spoke Uzbek, Russian if Russian.
- transcript: for a voice message, the full verbatim transcription in the original language (Uzbek in Latin script). For a text message, null.

Answer with JSON only.`;

const nullable = (type: string, extra: Record<string, unknown> = {}) => ({ type, nullable: true, ...extra });

export const GEMINI_RESPONSE_SCHEMA = {
  type: "OBJECT",
  properties: {
    transcript: nullable("STRING"),
    property_type: nullable("STRING", { enum: [...IMPORT_PROPERTY_TYPES] }),
    deal_type: nullable("STRING", { enum: ["sale", "rent"] }),
    price: nullable("NUMBER"),
    currency: nullable("STRING", { enum: ["USD", "UZS"] }),
    price_negotiable: nullable("BOOLEAN"),
    rooms: nullable("INTEGER"),
    area_sqm: nullable("NUMBER"),
    area_sotikh: nullable("NUMBER"),
    floor: nullable("INTEGER"),
    total_floors: nullable("INTEGER"),
    renovation: nullable("STRING", { enum: [...RENOVATIONS] }),
    address: nullable("STRING"),
    contact_phone: nullable("STRING"),
    description: nullable("STRING"),
  },
};

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

/** The model's JSON (code fences tolerated) → sanitised fields + transcript. */
export function parseGeminiAnswer(body: unknown): { fields: DraftFields; transcript: string | null } | null {
  const parts = (body as any)?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return null;
  const raw = parts.map((p: any) => (typeof p?.text === "string" ? p.text : "")).join("").trim();
  if (!raw) return null;
  let obj: unknown;
  try {
    obj = JSON.parse(raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  } catch {
    return null;
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
  const o = obj as Record<string, unknown>;
  const transcript = typeof o.transcript === "string" && o.transcript.trim() ? o.transcript.trim().slice(0, 4000) : null;
  return { fields: sanitizeDraftFields(o), transcript };
}

type CallResult =
  | { kind: "ok"; body: unknown }
  | { kind: "schema" } // the request shape was refused: try without responseSchema
  | { kind: "next" } // this model is missing, busy or out of quota: try the next one
  | { kind: "fatal"; reason: string }; // bad key, unsupported region: no model will work

async function callModel(
  fetchImpl: typeof fetch,
  cfg: GeminiConfig,
  model: string,
  body: Record<string, unknown>,
  timeoutMs: number
): Promise<CallResult> {
  let res: Response;
  try {
    res = await fetchImpl(`${API}/${encodeURIComponent(model)}:generateContent`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": cfg.key },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { kind: "next" };
  }
  if (res.ok) return { kind: "ok", body: await res.json().catch(() => null) };
  const text = await res.text().catch(() => "");
  if (res.status === 401 || res.status === 403) return { kind: "fatal", reason: `http_${res.status}` };
  if (res.status === 400) {
    if (/location is not supported|API key not valid|API_KEY_INVALID/i.test(text)) return { kind: "fatal", reason: "http_400" };
    if (/schema|response_?mime|responseSchema|generation_?config/i.test(text)) return { kind: "schema" };
  }
  return { kind: "next" };
}

/**
 * One seller message (text and/or voice) → fields. Models are tried in order (a missing model,
 * a used-up free quota or a timeout moves to the next one); null when none answered.
 */
export async function understandListing(
  input: UnderstandInput,
  opts: { fetchImpl?: typeof fetch; env?: Env; onError?: (reason: string) => void } = {}
): Promise<Understood | null> {
  const cfg = geminiConfig(opts.env);
  if (!cfg) return null;
  const text = (input.text || "").trim().slice(0, 4000);
  if (!text && !input.audio) return null;
  const fetchImpl = opts.fetchImpl || fetch;
  const parts: Array<Record<string, unknown>> = [];
  if (input.audio) parts.push({ inlineData: { mimeType: input.audio.mime, data: base64(input.audio.data) } });
  parts.push({
    text: text
      ? `Seller's ${input.audio ? "caption" : "message"}:\n${text}`
      : `The seller's voice message is attached. The seller's Telegram language: ${input.lang === "ru" ? "Russian" : "Uzbek"}.`,
  });
  const deadline = Date.now() + TOTAL_TIMEOUT_MS;
  for (const model of cfg.models) {
    for (const withSchema of [true, false]) {
      const left = deadline - Date.now();
      if (left < 3_000) {
        opts.onError?.("timeout");
        return null;
      }
      const body = {
        systemInstruction: { parts: [{ text: GEMINI_INSTRUCTIONS }] },
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0,
          responseMimeType: "application/json",
          ...(withSchema ? { responseSchema: GEMINI_RESPONSE_SCHEMA } : {}),
        },
      };
      const r = await callModel(fetchImpl, cfg, model, body, Math.min(CALL_TIMEOUT_MS, left));
      if (r.kind === "ok") {
        const parsed = parseGeminiAnswer(r.body);
        if (parsed) return { ...parsed, model };
        break; // unreadable answer: next model
      }
      if (r.kind === "fatal") {
        opts.onError?.(r.reason);
        return null;
      }
      if (r.kind === "schema" && withSchema) continue;
      break;
    }
  }
  opts.onError?.("no_model_answered");
  return null;
}
