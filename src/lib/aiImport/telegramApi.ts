/**
 * Downloading a file the user sent to the bot (photos for the listing), outside the webhook's
 * own helpers.
 */

const API = "https://api.telegram.org";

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
