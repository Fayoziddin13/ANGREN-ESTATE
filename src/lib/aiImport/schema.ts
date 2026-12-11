// Relative imports: telegramServer imports this file, and some scripts load it without the "@/" alias.
import { isSupabaseConfigured, supabaseAdmin } from "../supabaseServer";

const MISSING_SCHEMA_CODES = new Set(["42703", "42P01", "42883", "PGRST202", "PGRST204", "PGRST205"]);

function isMissingSchemaError(error: { message?: string; code?: string } | null | undefined): boolean {
  if (!error) return false;
  return (
    MISSING_SCHEMA_CODES.has(String(error.code || "")) ||
    /does not exist|schema cache|could not find the (table|function|column)/i.test(String(error.message || ""))
  );
}

/**
 * Whether migration 20261212120000 (AI listing imports) is applied. Production code is
 * deployed before the owner approves the migration, so the new bot button and the admin
 * section stay off until the tables exist. Short TTL: the feature turns on by itself after
 * the migration, without a redeploy. Only a definite "missing table" answer is cached.
 */
const TTL_MS = 30_000;
let cache: { ready: boolean; checkedAt: number } | null = null;

export function resetAiImportSchemaCache(): void {
  cache = null;
}

export async function hasAiImportSchema(): Promise<boolean> {
  if (!isSupabaseConfigured) return false;
  const now = Date.now();
  if (cache && now - cache.checkedAt < TTL_MS) return cache.ready;
  try {
    const [jobs, sessions] = await Promise.all([
      supabaseAdmin.from("listing_import_jobs").select("id").limit(0),
      supabaseAdmin.from("telegram_bot_sessions").select("media").limit(0),
    ]);
    const error = jobs.error || sessions.error;
    if (error && !isMissingSchemaError(error)) return false;
    const ready = !error;
    cache = { ready, checkedAt: now };
    return ready;
  } catch {
    return false;
  }
}

/** The bot's «📲 Telegram orqali ariza qoldirish» button: schema present and not switched off. */
export async function isTelegramIntakeEnabled(): Promise<boolean> {
  if (process.env.TELEGRAM_INTAKE_DISABLED === "1") return false;
  return hasAiImportSchema();
}
