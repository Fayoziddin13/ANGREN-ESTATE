import type { Locale } from "@/lib/types";
import { TASHKENT_OFFSET_MS } from "@/lib/adminCenter/week";

const MONTHS = {
  uz: ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentabr", "oktabr", "noyabr", "dekabr"],
  ru: ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"],
};

export const WEEKDAYS = {
  uz: ["Du", "Se", "Cho", "Pa", "Ju", "Sha", "Yak"],
  ru: ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"],
};

/** "2026-12-07" -> «7-dekabr» / «7 декабря». */
export function dayMonth(date: string, locale: Locale): string {
  const [, m, d] = date.split("-").map(Number);
  return locale === "ru" ? `${d} ${MONTHS.ru[m - 1]}` : `${d}-${MONTHS.uz[m - 1]}`;
}

export function weekRange(start: string, end: string, locale: Locale): string {
  const sameMonth = start.slice(0, 7) === end.slice(0, 7);
  return sameMonth ? `${Number(start.slice(8))}–${dayMonth(end, locale)}` : `${dayMonth(start, locale)} – ${dayMonth(end, locale)}`;
}

/** Day and time in Tashkent, whatever the browser's time zone is. */
export function dateTime(iso: string, locale: Locale): string {
  const local = new Date(Date.parse(iso) + TASHKENT_OFFSET_MS).toISOString();
  return `${dayMonth(local.slice(0, 10), locale)}, ${local.slice(11, 16)}`;
}

export function group(n: number): string {
  return Math.round(n).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** $28 900 · 412,5 mln so‘m */
export function money(amount: number, currency: string, locale: Locale): string {
  if (currency === "USD") return `$${group(amount)}`;
  if (amount >= 1_000_000) {
    const mln = (amount / 1_000_000).toFixed(amount >= 100_000_000 ? 0 : 1).replace(/\.0$/, "").replace(".", ",");
    return locale === "ru" ? `${mln} млн сум` : `${mln} mln so‘m`;
  }
  return locale === "ru" ? `${group(amount)} сум` : `${group(amount)} so‘m`;
}

export function moneyRange(min: number, max: number, currency: string, locale: Locale): string {
  return Math.round(min) === Math.round(max) ? money(min, currency, locale) : `${money(min, currency, locale)} – ${money(max, currency, locale)}`;
}

/** A Telegram username or link as a safe https link; null for anything else. */
export function telegramLink(raw: string | null): string | null {
  const name = (raw || "").trim().replace(/^https?:\/\/(www\.)?(t|telegram)\.me\//i, "").replace(/^@/, "").replace(/\/+$/, "");
  return /^[A-Za-z0-9_]{4,32}$/.test(name) ? `https://t.me/${name}` : null;
}
