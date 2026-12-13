import { sendTelegramDirectMessage } from "@/lib/telegramServer";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { T, type Lang } from "./botTexts";
import { hasAiImportSchema } from "./schema";
import { logImport } from "./store";

const SITE_URL = "https://angrenestate.uz";

/** The listing in the Telegram Mini App (the property page of the site, opened inside Telegram). */
export function listingMiniAppUrl(property: { id: string; slug?: string | null }, lang: Lang): string {
  return `${SITE_URL}/properties/${encodeURIComponent(property.slug || property.id)}?lang=${lang}`;
}

/**
 * The admin published a listing: if it was made from a bot application, its seller is told so,
 * once, with a button that opens the listing in the Mini App. Until then the bot says nothing
 * more about the application. Never throws (publishing must not fail because of Telegram).
 */
export async function notifySellerPublished(property: { id: string; slug?: string | null }): Promise<number> {
  try {
    if (!(await hasAiImportSchema())) return 0;
    const { data: jobs, error } = await supabaseAdmin
      .from("listing_import_jobs")
      .select("id, telegram_chat_id, telegram_user_id, language, user_data")
      .eq("property_id", property.id)
      .eq("status", "converted");
    if (error || !jobs?.length) return 0;
    let sent = 0;
    for (const job of jobs) {
      const chatId = Number(job.telegram_chat_id || job.telegram_user_id);
      const userData = (job.user_data || {}) as Record<string, unknown>;
      if (!chatId || userData.published_notified) continue;
      // Mark first, so two quick publishes do not message twice.
      const { data: claimed } = await supabaseAdmin
        .from("listing_import_jobs")
        .update({ user_data: { ...userData, published_notified: new Date().toISOString() } })
        .eq("id", job.id)
        .is("user_data->published_notified", null)
        .select("id");
      if (!claimed?.length) continue;
      const lang: Lang = job.language === "ru" ? "ru" : "uz";
      const m = T.published(lang, listingMiniAppUrl(property, lang));
      const res = await sendTelegramDirectMessage(chatId, m.text, m.markup);
      if (res.ok) sent++;
      await logImport(
        job.id,
        res.ok ? "info" : "warn",
        res.ok ? "seller_told_published" : "seller_publish_notice_failed",
        res.ok ? "the seller was told the listing is on the site" : `Telegram did not deliver the notice (${res.error_code || "?"})`,
        { property_id: property.id },
        "site"
      ).catch(() => {});
    }
    return sent;
  } catch (e: any) {
    console.warn("[ai-import] publish notice failed:", e?.message || e);
    return 0;
  }
}
