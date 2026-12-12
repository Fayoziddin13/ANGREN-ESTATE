import { getTelegramUser, sendTelegramDirectMessage } from "@/lib/telegramServer";
import { isAccountBlocked, resolveCustomerAccountViaRpc } from "@/lib/customerAuth";
import { sendApplicationToAdminTelegram } from "@/lib/telegramNotifications";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { propertyTypeLabel } from "./core";
import { INTAKE_CALLBACK_PREFIX, INTAKE_START_CALLBACK, T, type Lang } from "./botTexts";
import {
  continueAfterRegistration,
  handleIntakeCallback,
  handleIntakeMessage,
  requestVideo,
  type IntakeContext,
  type IntakeDeps,
  type IntakeMessage,
  type VideoRequestResult,
} from "./intake";
import { isTelegramIntakeEnabled } from "./schema";
import { logImport, supabaseIntakeStore } from "./store";
import { kickCloudWorker } from "./dispatch";
import { geminiConfig, understandListing } from "./gemini";
import { downloadTelegramFile } from "./telegramApi";

/**
 * Glue between the Telegram webhook and the bot flow in ./intake. Every entry point is a
 * no-op while the feature is off (migration not applied yet, or TELEGRAM_INTAKE_DISABLED=1),
 * so the existing bot behaves exactly as before.
 */

const SITE_URL = "https://angrenestate.uz";
const SUBMISSIONS_PER_DAY = 10;
/** Gemini takes inline audio up to ~20 MB per request; a 5-minute voice note is ~2-3 MB. */
const MAX_VOICE_BYTES = 15 * 1024 * 1024;

/** Telegram's audio types → the names Gemini lists (ogg, mp3, wav, aac, flac, aiff). */
function geminiAudioMime(mime: string | null | undefined, path: string): string {
  const m = String(mime || "").toLowerCase();
  if (m === "audio/mpeg" || m === "audio/mp3" || /\.mp3$/i.test(path)) return "audio/mp3";
  if (m === "audio/x-m4a" || m === "audio/m4a" || m === "audio/mp4" || m === "audio/aac" || /\.m4a$/i.test(path)) return "audio/aac";
  if (m === "audio/x-wav" || m === "audio/wav" || /\.wav$/i.test(path)) return "audio/wav";
  if (m === "audio/flac" || m === "audio/x-flac") return "audio/flac";
  return "audio/ogg";
}

function langOf(code?: string | null): Lang {
  return String(code || "").toLowerCase().startsWith("ru") ? "ru" : "uz";
}

function buildDeps(): IntakeDeps {
  return {
    store: supabaseIntakeStore,
    bot: {
      async send(chatId, text, markup) {
        const res = await sendTelegramDirectMessage(chatId, text, markup);
        if (!res.ok) console.warn("[ai-import] sendMessage failed:", res.error_code, res.description);
        return Boolean(res.ok);
      },
    },
    async getUser(userId) {
      const u = await getTelegramUser(userId);
      return {
        registered: Boolean(u?.phone),
        phone: u?.phone || null,
        blocked: isAccountBlocked((u as any)?.status),
        lang: (u?.language as Lang) || "uz",
      };
    },
    async resolveAccount(ctx, user) {
      if (!user.phone) return { accountId: null, blocked: false };
      const account = await resolveCustomerAccountViaRpc({
        provider: "telegram",
        subject: String(ctx.userId),
        phoneE164: user.phone,
        phoneVerified: true,
        telegramUsername: ctx.from.username || null,
        displayName: [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || null,
      }).catch(() => null);
      return { accountId: account?.accountId || null, blocked: account?.status === "blocked" };
    },
    async allowSubmission(userId) {
      const { data, error } = await supabaseAdmin.rpc("check_rate_limit", {
        p_key: `aiimp:${userId}`,
        p_max: SUBMISSIONS_PER_DAY,
        p_window_seconds: 86400,
      });
      if (error) {
        console.warn("[ai-import] rate limit check failed:", error.message);
        return true;
      }
      return data !== false;
    },
    // Only with GEMINI_API_KEY: without it the bot reads text with the rules extractor and asks
    // for text instead of voice notes.
    ...(geminiConfig()
      ? {
          async understand({ text, voice, lang }: { text?: string | null; voice?: { file_id: string; mime?: string | null } | null; lang: Lang }) {
            let audio: { data: Uint8Array; mime: string } | null = null;
            if (voice) {
              const file = await downloadTelegramFile(voice.file_id, MAX_VOICE_BYTES);
              if (!file || "tooBig" in file) return null;
              audio = { data: new Uint8Array(file.bytes), mime: geminiAudioMime(voice.mime, file.path) };
            }
            const r = await understandListing({ text, audio, lang }, { onError: (reason) => console.warn("[ai-import] gemini:", reason) });
            return r ? { fields: r.fields, transcript: r.transcript, engine: `gemini:${r.model}` } : null;
          },
        }
      : {}),
    async onQueued(jobId) {
      await kickCloudWorker((level, event, message) => logImport(jobId, level, event, message, null, "site"));
    },
    async notifyAdmin({ jobId, source, url, data, ctx, phone }) {
      const name = [ctx.from.first_name, ctx.from.last_name].filter(Boolean).join(" ") || ctx.from.username || "Telegram";
      const admin = `${SITE_URL}/admin/ai-import?id=${jobId}`;
      await sendApplicationToAdminTelegram({
        client_name: name,
        client_phone: phone || "—",
        source: source === "instagram" ? "Telegram Bot · Instagram (AI import)" : "Telegram Bot · ariza (AI import)",
        property_title: data.property_type ? propertyTypeLabel(data.property_type, "uz") : undefined,
        location: data.address || undefined,
        deal_type: data.deal_type || undefined,
        property_type: data.property_type || undefined,
        rooms: data.rooms ?? undefined,
        area: data.area_sqm ?? data.area_sotikh ?? undefined,
        price: data.price ?? undefined,
        currency: data.price ? data.currency : undefined,
        description: [url ? `Instagram: ${url}` : null, `Admin: ${admin}`].filter(Boolean).join("\n"),
        telegram_username: ctx.from.username || null,
        telegram_user_id: ctx.userId,
        created_at: new Date().toISOString(),
      });
    },
  };
}

export function isIntakeCallbackData(data: unknown): data is string {
  return typeof data === "string" && (data === INTAKE_START_CALLBACK || data.startsWith(INTAKE_CALLBACK_PREFIX));
}

function contextOf(chatId: number, from: any): IntakeContext | null {
  const userId = Number(from?.id);
  if (!chatId || !Number.isFinite(userId) || userId <= 0) return null;
  return {
    chatId,
    userId,
    from: {
      username: from?.username || null,
      first_name: from?.first_name || null,
      last_name: from?.last_name || null,
      language_code: from?.language_code || null,
    },
  };
}

/** Inline buttons «tg_ariza» / «tgi:*». The caller has already answered the callback query. */
export async function routeIntakeCallback(chatId: number, from: any, data: string): Promise<void> {
  const ctx = contextOf(chatId, from);
  if (!ctx) return;
  try {
    if (!(await isTelegramIntakeEnabled())) {
      const u = await getTelegramUser(ctx.userId).catch(() => null);
      await sendTelegramDirectMessage(chatId, T.unavailable((u?.language as Lang) || langOf(from?.language_code)));
      return;
    }
    await handleIntakeCallback(buildDeps(), ctx, data);
  } catch (e: any) {
    console.error("[ai-import] callback failed:", e?.message || e);
    const u = await getTelegramUser(ctx.userId).catch(() => null);
    await sendTelegramDirectMessage(chatId, T.unavailable((u?.language as Lang) || langOf(from?.language_code))).catch(() => {});
  }
}

/**
 * A private message. Returns true when it belonged to an active application (and was handled),
 * false when the existing bot logic should handle it.
 */
export async function routeIntakeMessage(message: any, opts: { edited: boolean }): Promise<boolean> {
  if (!message?.chat || message.chat.type !== "private") return false;
  const ctx = contextOf(Number(message.chat.id), message.from);
  if (!ctx) return false;
  try {
    if (!(await isTelegramIntakeEnabled())) return false;
    if (opts.edited) {
      // An edited answer is not re-processed; it is only kept out of the generic lead path.
      const session = await supabaseIntakeStore.getSession(ctx.userId);
      return Boolean(session);
    }
    return await handleIntakeMessage(buildDeps(), ctx, message as IntakeMessage);
  } catch (e: any) {
    console.error("[ai-import] message failed:", e?.message || e);
    const u = await getTelegramUser(ctx.userId).catch(() => null);
    await sendTelegramDirectMessage(ctx.chatId, T.unavailable((u?.language as Lang) || langOf(message.from?.language_code))).catch(() => {});
    return true;
  }
}

export type JobVideoRequest = VideoRequestResult | "has_video" | "not_found" | "invalid_state" | "disabled";

/**
 * Admin action «request the video»: an Instagram link alone gives the AI nothing to analyse, so
 * the bot asks the sender for the video file. Only for jobs that are still waiting and have none.
 */
export async function requestJobVideo(jobId: string, actor: string): Promise<JobVideoRequest> {
  if (!(await isTelegramIntakeEnabled())) return "disabled";
  const { data: job, error } = await supabaseAdmin
    .from("listing_import_jobs")
    .select("id, status, telegram_user_id, telegram_chat_id, language, source_url")
    .eq("id", jobId)
    .maybeSingle();
  if (error) throw new Error(`job lookup failed: ${error.message}`);
  if (!job) return "not_found";
  if (job.status !== "new" && job.status !== "failed" && job.status !== "draft_ready") return "invalid_state";
  const { data: video } = await supabaseAdmin.from("listing_import_media").select("id").eq("job_id", jobId).eq("kind", "video").eq("removed", false).limit(1);
  if (video && video.length) return "has_video";
  return requestVideo(
    buildDeps(),
    {
      id: job.id,
      userId: Number(job.telegram_user_id),
      chatId: Number(job.telegram_chat_id || job.telegram_user_id),
      lang: job.language === "ru" ? "ru" : "uz",
      url: job.source_url,
    },
    actor
  );
}

/** After a successful Contact Share: continue an application that was waiting for registration. */
export async function routeIntakeAfterRegistration(chatId: number, from: any): Promise<void> {
  const ctx = contextOf(chatId, from);
  if (!ctx) return;
  try {
    if (!(await isTelegramIntakeEnabled())) return;
    await continueAfterRegistration(buildDeps(), ctx);
  } catch (e: any) {
    console.warn("[ai-import] continue after registration failed:", e?.message || e);
  }
}
