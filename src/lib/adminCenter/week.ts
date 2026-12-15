/** Weeks of the admin report: Monday 00:00 – Sunday 24:00, Tashkent time (UTC+5, no DST). */

export const TASHKENT_OFFSET_MS = 5 * 60 * 60 * 1000;
export const DAY_MS = 24 * 60 * 60 * 1000;
export const WEEK_MS = 7 * DAY_MS;

const pad = (n: number) => String(n).padStart(2, "0");

/** Calendar date (YYYY-MM-DD) in Tashkent. */
export function tashkentDate(ms: number): string {
  const d = new Date(ms + TASHKENT_OFFSET_MS);
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

/** Monday (YYYY-MM-DD) of the Tashkent week that contains `ms`. */
export function weekStartOf(ms: number): string {
  const d = new Date(ms + TASHKENT_OFFSET_MS);
  const sinceMonday = (d.getUTCDay() + 6) % 7;
  return tashkentDate(ms - sinceMonday * DAY_MS);
}

/** [startMs, endMs) of the week that starts on `weekStart`. */
export function weekBounds(weekStart: string): { startMs: number; endMs: number } {
  const startMs = Date.parse(`${weekStart}T00:00:00Z`) - TASHKENT_OFFSET_MS;
  return { startMs, endMs: startMs + WEEK_MS };
}

export function shiftWeek(weekStart: string, weeks: number): string {
  return tashkentDate(weekBounds(weekStart).startMs + weeks * WEEK_MS);
}

/** The most recent week that is already over. */
export function lastCompletedWeek(nowMs: number): string {
  return shiftWeek(weekStartOf(nowMs), -1);
}

/** A real Monday written as YYYY-MM-DD. */
export function isWeekStart(v: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) && weekStartOf(ms - TASHKENT_OFFSET_MS) === v;
}
