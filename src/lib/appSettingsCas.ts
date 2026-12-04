/**
 * Atomic read-modify-write for JSON documents kept in `public.app_settings`.
 *
 * Several shared documents live in one app_settings row each (the Telegram users
 * registry, Telegram favorites, web-login challenges, pending login nonces, the
 * notification log). Writing them with "read the row, change it, upsert it"
 * loses updates whenever two requests touch the same key at the same time: the
 * later upsert silently drops what the earlier one added (a lost phone
 * registration, a lost login challenge, a lost block flag...).
 *
 * `mutateAppSetting` uses optimistic concurrency instead: the write only lands if
 * `updated_at` still holds the value that was read (compare-and-swap), otherwise
 * it re-reads and re-applies the change. No schema change is needed.
 */

interface DbError {
  message?: string;
  code?: string;
}

interface SelectResult {
  data: { value: unknown; updated_at: string | null } | null;
  error: DbError | null;
}

interface WriteResult {
  data: Array<{ key: string }> | null;
  error: DbError | null;
}

/** The subset of the Supabase client this module needs (keeps it testable). */
export interface AppSettingsClient {
  from(table: "app_settings"): any;
}

export type AppSettingMutator<T> = (current: T | null) => T | undefined;

export interface MutateResult<T> {
  /** The stored value after the call (the new value when written). */
  value: T | null;
  /** False when the mutator returned undefined (nothing to change). */
  written: boolean;
}

export class AppSettingConflictError extends Error {
  constructor(key: string, attempts: number) {
    super(`[app_settings] "${key}" is being updated concurrently; gave up after ${attempts} attempts`);
    this.name = "AppSettingConflictError";
  }
}

const DEFAULT_MAX_ATTEMPTS = 8;

/**
 * A stamp strictly later than the one that was read, so a concurrent writer that
 * read the same row can never match it (even within the same millisecond).
 */
export function nextUpdatedAt(previous: string | null | undefined, now: number = Date.now()): string {
  const prev = previous ? Date.parse(previous) : NaN;
  const ms = Number.isFinite(prev) ? Math.max(now, prev + 1) : now;
  return new Date(ms).toISOString();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function dbError(key: string, step: string, error: DbError): Error {
  return new Error(`[app_settings] ${step} "${key}" failed: ${error.code || ""} ${error.message || ""}`.trim());
}

/**
 * Apply `mutate` to the current value of `key` and store the result atomically.
 *
 * `mutate` receives the current value (null when the row does not exist) and
 * returns the new value, or `undefined` to leave the row unchanged. It may run
 * more than once when other writers interfere, so it must not have side
 * effects other than assigning variables it fully re-computes on every call.
 */
export async function mutateAppSetting<T>(
  client: AppSettingsClient,
  key: string,
  mutate: AppSettingMutator<T>,
  opts: { maxAttempts?: number } = {}
): Promise<MutateResult<T>> {
  const maxAttempts = Math.max(1, opts.maxAttempts ?? DEFAULT_MAX_ATTEMPTS);

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const read: SelectResult = await client
      .from("app_settings")
      .select("value, updated_at")
      .eq("key", key)
      .maybeSingle();
    if (read.error) throw dbError(key, "read", read.error);

    const current = read.data ? (read.data.value as T) : null;
    const next = mutate(current);
    if (next === undefined) return { value: current, written: false };

    const stamp = nextUpdatedAt(read.data?.updated_at);

    if (!read.data) {
      const ins: WriteResult = await client
        .from("app_settings")
        .insert({ key, value: next, updated_at: stamp })
        .select("key");
      if (!ins.error) return { value: next, written: true };
      // Another request created the row first: re-read and apply on top of it.
      if (ins.error.code !== "23505") throw dbError(key, "insert", ins.error);
    } else {
      const upd: WriteResult = await client
        .from("app_settings")
        .update({ value: next, updated_at: stamp })
        .eq("key", key)
        .eq("updated_at", read.data.updated_at)
        .select("key");
      if (upd.error) throw dbError(key, "update", upd.error);
      if (Array.isArray(upd.data) && upd.data.length > 0) return { value: next, written: true };
    }

    // Lost the race: back off a little (with jitter) and retry on fresh data.
    if (attempt < maxAttempts) await sleep(Math.min(200, 10 * 2 ** (attempt - 1)) * (0.5 + Math.random()));
  }

  throw new AppSettingConflictError(key, maxAttempts);
}
