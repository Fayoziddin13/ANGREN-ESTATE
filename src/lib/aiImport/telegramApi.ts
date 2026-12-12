/**
 * The few Telegram Bot API calls the AI import makes outside the webhook's own helpers:
 * downloading a file the user sent (voice notes for Gemini, photos for the listing) and
 * posting an approved listing's video to the listings channel.
 */

const API = "https://api.telegram.org";

type Env = Record<string, string | undefined>;

export type TelegramDownload = { bytes: Buffer; size: number; path: string } | { tooBig: true; size: number };

/** getFile + download. Bots can download files up to 20 MB; bigger ones report tooBig. */
export async function downloadTelegramFile(fileId: string, maxBytes: number, fetchImpl: typeof fetch = fetch): Promise<TelegramDownload | null> {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token || !fileId) return null;
  const meta = await fetchImpl(`${API}/bot${token}/getFile?file_id=${encodeURIComponent(fileId)}`)
    .then((r) => r.json())
    .catch(() => null);
  const filePath: string | null = meta?.ok ? meta.result?.file_path || null : null;
  const declared = Number(meta?.result?.file_size) || 0;
  if (!filePath) return declared > maxBytes ? { tooBig: true, size: declared } : null;
  if (declared > maxBytes) return { tooBig: true, size: declared };
  const res = await fetchImpl(`${API}/file/bot${token}/${filePath}`).catch(() => null);
  if (!res || !res.ok) return null;
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length > maxBytes) return { tooBig: true, size: bytes.length };
  return { bytes, size: bytes.length, path: filePath };
}

/**
 * AI_IMPORT_VIDEO_CHANNEL: the channel's @username (also accepted: "name", "https://t.me/name")
 * or its numeric id (-100…). The bot must be an admin of the channel with «Post messages».
 */
export function videoChannel(env: Env = process.env): { chatId: string; publicName: string | null; numericId: string | null } | null {
  const raw = (env.AI_IMPORT_VIDEO_CHANNEL || "").trim();
  if (!raw) return null;
  if (/^-100\d{5,}$/.test(raw)) return { chatId: raw, publicName: null, numericId: raw.slice(4) };
  const name = raw.replace(/^https?:\/\/(?:www\.)?(?:t|telegram)\.me\//i, "").replace(/^@/, "").replace(/\/.*$/, "");
  if (!/^[A-Za-z][A-Za-z0-9_]{3,31}$/.test(name)) return null;
  return { chatId: `@${name}`, publicName: name, numericId: null };
}

/** The post's link: public for a channel with a username, members-only for a private one. */
export function channelPostUrl(ch: { publicName: string | null; numericId: string | null }, messageId: number): string | null {
  if (!Number.isInteger(messageId) || messageId <= 0) return null;
  if (ch.publicName) return `https://t.me/${ch.publicName}/${messageId}`;
  if (ch.numericId) return `https://t.me/c/${ch.numericId}/${messageId}`;
  return null;
}

export type ChannelPost = { ok: true; url: string; messageId: number } | { ok: false; error: string };

/**
 * Re-post a video the user sent to the bot, by its file_id: no download, so the 20 MB download
 * limit does not apply. A video sent as a file (document) is posted as a document.
 */
export async function postVideoToChannel(
  input: { fileId: string; caption: string },
  opts: { env?: Env; fetchImpl?: typeof fetch } = {}
): Promise<ChannelPost> {
  const env = opts.env || process.env;
  const token = env.TELEGRAM_BOT_TOKEN;
  const ch = videoChannel(env);
  if (!token) return { ok: false, error: "no_bot_token" };
  if (!ch) return { ok: false, error: "no_channel" };
  const fetchImpl = opts.fetchImpl || fetch;
  let lastError = "unknown";
  for (const [method, field] of [["sendVideo", "video"], ["sendDocument", "document"]] as const) {
    const body: Record<string, unknown> = { chat_id: ch.chatId, [field]: input.fileId, caption: input.caption.slice(0, 1024) };
    if (method === "sendVideo") body.supports_streaming = true;
    const res = await fetchImpl(`${API}/bot${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
      .then((r) => r.json())
      .catch(() => null);
    if (res?.ok) {
      const messageId = Number(res.result?.message_id);
      const url = channelPostUrl(ch, messageId);
      return url ? { ok: true, url, messageId } : { ok: false, error: "no_message_id" };
    }
    lastError = String(res?.description || "no answer").slice(0, 200);
    // Only a wrong file type is worth the second try; no rights, a wrong channel or a
    // network failure would fail the same way.
    if (!/file|type|document|video/i.test(lastError) || /not enough rights|chat not found|bot is not a member/i.test(lastError)) break;
  }
  return { ok: false, error: lastError };
}
