import crypto from "crypto";

/** A signed call older than this is refused (a replayed request does nothing new anyway). */
const MAX_AGE_SECONDS = 300;

/**
 * The cloud worker's call «the voice notes of this user are transcribed» is signed with
 * HMAC-SHA256 over «voice:<user_id>:<ts>», keyed with the service role key both sides already
 * hold, so no new secret is needed. Server only.
 */
export function voiceSignature(userId: number, ts: number, key: string): string {
  return crypto.createHmac("sha256", key.trim()).update(`voice:${userId}:${ts}`).digest("hex");
}

export function verifyVoiceSignature(userId: number, ts: number, signature: string, key: string, now = Date.now()): boolean {
  if (!key.trim() || !signature || !Number.isInteger(userId) || userId <= 0 || !Number.isFinite(ts)) return false;
  if (Math.abs(now / 1000 - ts) > MAX_AGE_SECONDS) return false;
  if (!/^[0-9a-f]{64}$/i.test(signature)) return false;
  const expected = Buffer.from(voiceSignature(userId, ts, key), "hex");
  const given = Buffer.from(signature, "hex");
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
}
