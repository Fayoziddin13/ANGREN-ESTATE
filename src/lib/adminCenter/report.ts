import { DAY_MS, WEEK_MS, shiftWeek, tashkentDate, weekBounds } from "./week";
import type {
  Bilingual,
  DistrictGroup,
  FloorPrice,
  LandPrice,
  PeriodPair,
  RoomPrice,
  StatusLog,
  TopListing,
  WeeklyReport,
} from "./types";

/**
 * Weekly report arithmetic. Pure functions: the server gives rows, nothing is read here.
 *
 * Prices are averaged only inside one group: deal + property type + rooms + currency (land:
 * deal + currency, per sotikh). Currencies are never converted into each other. A group with
 * fewer than MIN_SAMPLE listings has no average (null), only the real prices of its listings.
 */
export const MIN_SAMPLE = 3;
/** The site's own view counter rule (/api/analytics): one view per session and listing per 30 min. */
const VIEW_WINDOW_MS = 30 * 60 * 1000;
const TREND_WEEKS = 8;
const TOP_LISTINGS = 5;
const APARTMENT_TYPES = new Set(["apartment", "new_build"]);

export interface ReportProperty {
  id: string;
  status: string;
  deal_type: string | null;
  property_type: string;
  title_uz: string | null;
  title_ru: string | null;
  price: number | string | null;
  price_uzs: number | string | null;
  price_usd: number | string | null;
  currency: string | null;
  area_sqm: number | string | null;
  area: number | string | null;
  area_sotikh: number | string | null;
  rooms: number | null;
  floor: number | null;
  floor_number: number | null;
  district: string | null;
  district_name_uz: string | null;
  district_name_ru: string | null;
  hudud_id?: string | null;
  created_at: string;
  published_at: string | null;
}

export interface PriceHistoryRow {
  id: string;
  property_id: string;
  currency: string;
  previous_amount: number | string;
  new_amount: number | string;
  change_source: string;
  changed_at: string;
}

export interface ViewRow {
  property_id: string | null;
  session_id: string;
  created_at: string;
}

export interface ReportInput {
  properties: ReportProperty[];
  priceHistory: PriceHistoryRow[];
  views: ViewRow[];
  leads: { property_id: string | null; created_at: string }[];
  registrations: string[];
  statusLog: StatusLog | null;
}

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};
const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);
const between = (iso: string | null | undefined, from: number, to: number) => {
  const t = ms(iso);
  return t >= from && t < to;
};
const mean = (v: number[]) => v.reduce((a, b) => a + b, 0) / v.length;
const dealOf = (p: ReportProperty): "sale" | "rent" => (p.deal_type === "rent" ? "rent" : "sale");

export function titleOf(p: { id: string; title_uz?: string | null; title_ru?: string | null }): Bilingual {
  const uz = (p.title_uz || "").trim();
  const ru = (p.title_ru || "").trim();
  return { uz: uz || ru || p.id, ru: ru || uz || p.id };
}

export function districtOf(p: {
  district?: string | null;
  district_name_uz?: string | null;
  district_name_ru?: string | null;
}): Bilingual {
  const uz = (p.district_name_uz || p.district || "").trim();
  const ru = (p.district_name_ru || "").trim();
  return { uz: uz || ru, ru: ru || uz };
}

/** The price in the currency the listing was entered in; null when there is none. */
export function listingPrice(p: Pick<ReportProperty, "currency" | "price" | "price_usd" | "price_uzs">): {
  amount: number | null;
  currency: string;
} {
  const currency = String(p.currency || "UZS").toUpperCase() === "USD" ? "USD" : "UZS";
  const amount = currency === "USD" ? num(p.price_usd) : num(p.price_uzs) || num(p.price);
  return { amount: amount > 0 ? amount : null, currency };
}

/** Status at the moment `t`, undone through the recorded changes. */
function statusAt(p: ReportProperty, t: number, log: StatusLog | null): string {
  let first: { at: number; from: string } | null = null;
  for (const c of log?.changes || []) {
    const at = ms(c.at);
    if (c.id === p.id && at >= t && (!first || at < first.at)) first = { at, from: c.from };
  }
  if (first) return first.from;
  // Published only after `t`, before the log started: it was not on the site at that moment.
  if (p.status === "published" && ms(p.published_at) >= t) return "draft";
  return p.status;
}

/** Price at the moment `t`: later recorded changes are undone. Null = unknown or absent. */
function priceAt(p: ReportProperty, t: number, history: PriceHistoryRow[]): { amount: number | null; currency: string } {
  const now = listingPrice(p);
  let first: PriceHistoryRow | null = null;
  for (const h of history) {
    if (h.property_id !== p.id || h.change_source === "initial_publish" || !(ms(h.changed_at) >= t)) continue;
    if (!first || ms(h.changed_at) < ms(first.changed_at)) first = h;
  }
  if (!first) return now;
  // The old amount in the old currency is not recorded, so the price is simply not known.
  if (first.change_source === "currency_sync") return { amount: null, currency: now.currency };
  return { amount: num(first.previous_amount) || null, currency: first.currency };
}

/** Views by the counter rule, as timestamps per listing. */
export function countViews(rows: ViewRow[]): { property_id: string; session_id: string; at: number }[] {
  const sorted = rows
    .filter((r) => r.property_id && Number.isFinite(ms(r.created_at)))
    .map((r) => ({ property_id: r.property_id as string, session_id: r.session_id, at: ms(r.created_at) }))
    .sort((a, b) => a.at - b.at);
  const last = new Map<string, number>();
  return sorted.filter((r) => {
    const key = `${r.session_id}|${r.property_id}`;
    const prev = last.get(key);
    if (prev !== undefined && r.at - prev < VIEW_WINDOW_MS) return false;
    last.set(key, r.at);
    return true;
  });
}

function groupBy<T>(rows: T[], key: (r: T) => string): T[][] {
  const map = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    const list = map.get(k);
    if (list) list.push(r);
    else map.set(k, [r]);
  }
  return [...map.values()];
}

interface Priced {
  p: ReportProperty;
  deal: "sale" | "rent";
  amount: number;
  currency: string;
}

const avgOrNull = (v: number[]) => (v.length >= MIN_SAMPLE ? mean(v) : null);

function roomPrices(rows: Priced[]): RoomPrice[] {
  const flats = rows.filter((r) => APARTMENT_TYPES.has(r.p.property_type) && num(r.p.rooms) >= 1);
  return groupBy(flats, (r) => [r.deal, r.p.property_type, r.p.rooms, r.currency].join("|"))
    .map((g) => {
      const prices = g.map((r) => r.amount);
      const perM2 = g.map((r) => perSquareMetre(r)).filter((v): v is number => v !== null);
      return {
        deal_type: g[0].deal,
        property_type: g[0].p.property_type,
        rooms: num(g[0].p.rooms),
        currency: g[0].currency,
        n: g.length,
        avg_price: avgOrNull(prices),
        avg_per_m2: avgOrNull(perM2),
        min: Math.min(...prices),
        max: Math.max(...prices),
      };
    })
    .sort(byGroup);
}

function byGroup(
  a: { deal_type: string; property_type: string; rooms: number | null; currency: string },
  b: { deal_type: string; property_type: string; rooms: number | null; currency: string }
) {
  // Sale before rent, apartments before new builds, then rooms.
  return (
    b.deal_type.localeCompare(a.deal_type) ||
    a.property_type.localeCompare(b.property_type) ||
    (a.rooms ?? 99) - (b.rooms ?? 99) ||
    a.currency.localeCompare(b.currency)
  );
}

function perSquareMetre(r: Priced): number | null {
  const area = num(r.p.area_sqm) || num(r.p.area);
  return area > 0 ? r.amount / area : null;
}

function perSotikh(r: Priced): number | null {
  const sotikh = num(r.p.area_sotikh) || (num(r.p.area_sqm) || num(r.p.area)) / 100;
  return sotikh > 0 ? r.amount / sotikh : null;
}

function floorPrices(rows: Priced[]): FloorPrice[] {
  const flats = rows
    .filter((r) => APARTMENT_TYPES.has(r.p.property_type) && num(r.p.rooms) >= 1)
    .map((r) => ({ ...r, floor: num(r.p.floor_number) || num(r.p.floor) }))
    .filter((r) => r.floor >= 1);
  return groupBy(flats, (r) => [r.deal, r.p.property_type, r.p.rooms, r.floor, r.currency].join("|"))
    .map((g) => {
      const prices = g.map((r) => r.amount);
      return {
        deal_type: g[0].deal,
        property_type: g[0].p.property_type,
        rooms: num(g[0].p.rooms),
        floor: g[0].floor,
        currency: g[0].currency,
        n: g.length,
        avg_price: avgOrNull(prices),
        min: Math.min(...prices),
        max: Math.max(...prices),
      };
    })
    .sort((a, b) => byGroup(a, b) || a.floor - b.floor);
}

function landPrices(rows: Priced[]): LandPrice[] {
  const land = rows
    .filter((r) => r.p.property_type === "land")
    .map((r) => ({ ...r, unit: perSotikh(r) }))
    .filter((r): r is Priced & { unit: number } => r.unit !== null);
  return groupBy(land, (r) => `${r.deal}|${r.currency}`)
    .map((g) => {
      const units = g.map((r) => r.unit);
      return {
        deal_type: g[0].deal,
        currency: g[0].currency,
        n: g.length,
        avg_per_sotikh: avgOrNull(units),
        min: Math.min(...units),
        max: Math.max(...units),
      };
    })
    .sort((a, b) => b.deal_type.localeCompare(a.deal_type) || a.currency.localeCompare(b.currency));
}

function districtKey(p: ReportProperty): string {
  return (p.hudud_id || districtOf(p).uz).toLowerCase().replace(/\s+/g, " ").trim();
}

function districtGroups(rows: Priced[]): DistrictGroup[] {
  const units = rows
    .filter((r) => districtKey(r.p))
    .map((r) => {
      const flat = APARTMENT_TYPES.has(r.p.property_type) && num(r.p.rooms) >= 1;
      const land = r.p.property_type === "land";
      return {
        ...r,
        rooms: flat ? num(r.p.rooms) : null,
        unit: (land ? "sotikh" : "m2") as "sotikh" | "m2",
        value: flat ? perSquareMetre(r) : land ? perSotikh(r) : null,
      };
    })
    .filter((r): r is typeof r & { value: number } => r.value !== null);
  return groupBy(units, (r) => [r.deal, r.p.property_type, r.rooms, r.currency].join("|"))
    .map((g) => ({
      deal_type: g[0].deal,
      property_type: g[0].p.property_type,
      rooms: g[0].rooms,
      currency: g[0].currency,
      unit: g[0].unit,
      districts: groupBy(g, (r) => districtKey(r.p))
        .map((d) => {
          const values = d.map((r) => r.value).sort((a, b) => a - b);
          return { key: districtKey(d[0].p), name: districtOf(d[0].p), n: values.length, values, avg: avgOrNull(values) };
        })
        .sort((a, b) => mean(b.values) - mean(a.values)),
    }))
    .sort(byGroup);
}

export function buildWeeklyReport(input: ReportInput, weekStart: string, nowMs: number): WeeklyReport {
  const { startMs, endMs } = weekBounds(weekStart);
  const final = nowMs >= endMs;
  const until = final ? endMs : nowMs;
  const prevStart = startMs - WEEK_MS;
  // A running week is compared with the same days of the previous week, not with all of it.
  const prevUntil = prevStart + (until - startMs);

  const { properties, priceHistory, statusLog } = input;
  const pair = (count: (from: number, to: number) => number): PeriodPair => ({
    value: count(startMs, until),
    prev: count(prevStart, prevUntil),
  });

  // ---- listings as they were at the end of the period
  const existing = properties
    .filter((p) => ms(p.created_at) < until)
    .map((p) => ({ p, status: final ? statusAt(p, until, statusLog) : p.status }));
  const countStatus = (s: string) => existing.filter((e) => e.status === s).length;
  const published = existing.filter((e) => e.status === "published").map((e) => e.p);

  const priced: Priced[] = [];
  for (const p of published) {
    const { amount, currency } = final ? priceAt(p, until, priceHistory) : listingPrice(p);
    if (amount) priced.push({ p, deal: dealOf(p), amount, currency });
  }

  // ---- closed deals: listings whose last recorded status change in the period is «sold» / «rented»
  const closed = (to: string) => (from: number, until_: number) => {
    const last = new Map<string, { at: number; to: string }>();
    for (const c of statusLog?.changes || []) {
      const at = ms(c.at);
      if (!(at >= from && at < until_)) continue;
      const prev = last.get(c.id);
      if (!prev || at >= prev.at) last.set(c.id, { at, to: c.to });
    }
    return [...last.values()].filter((c) => c.to === to).length;
  };

  // ---- views
  const views = countViews(input.views);
  const viewsIn = (from: number, to: number) => views.filter((v) => v.at >= from && v.at < to);
  const weekViews = viewsIn(startMs, until);
  const added = (from: number, to: number) => properties.filter((p) => between(p.created_at, from, to)).length;
  const registered = (from: number, to: number) => input.registrations.filter((at) => between(at, from, to)).length;

  const perListing = new Map<string, number>();
  for (const v of weekViews) perListing.set(v.property_id, (perListing.get(v.property_id) || 0) + 1);
  const byId = new Map(properties.map((p) => [p.id, p]));
  const top: TopListing[] = [...perListing.entries()]
    .filter(([id]) => byId.has(id))
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_LISTINGS)
    .map(([id, count]) => {
      const p = byId.get(id)!;
      const price = listingPrice(p);
      return {
        id,
        title: titleOf(p),
        district: districtOf(p),
        price: price.amount,
        currency: price.currency,
        views: count,
        leads: input.leads.filter((l) => l.property_id === id && between(l.created_at, startMs, until)).length,
      };
    });

  return {
    version: 1,
    week_start: weekStart,
    week_end: tashkentDate(endMs - 1),
    generated_at: new Date(nowMs).toISOString(),
    final,
    min_sample: MIN_SAMPLE,
    totals: {
      all: existing.length,
      published: published.length,
      draft: countStatus("draft"),
      sold: countStatus("sold"),
      rented: countStatus("rented"),
      archived: countStatus("archived"),
      by_type: groupBy(published, (p) => p.property_type)
        .map((g) => ({ property_type: g[0].property_type, count: g.length }))
        .sort((a, b) => b.count - a.count || a.property_type.localeCompare(b.property_type)),
    },
    added: pair(added),
    sold: pair(closed("sold")),
    rented: pair(closed("rented")),
    registrations: pair(registered),
    views: pair((a, b) => viewsIn(a, b).length),
    visitors: pair((a, b) => new Set(viewsIn(a, b).map((v) => v.session_id)).size),
    leads: pair((a, b) => input.leads.filter((l) => between(l.created_at, a, b)).length),
    status_log_since: statusLog?.since || null,
    views_by_day: Array.from({ length: 7 }, (_, i) => {
      const from = startMs + i * DAY_MS;
      return from >= until ? null : viewsIn(from, Math.min(from + DAY_MS, until)).length;
    }),
    views_by_day_prev: Array.from({ length: 7 }, (_, i) =>
      viewsIn(prevStart + i * DAY_MS, prevStart + (i + 1) * DAY_MS).length
    ),
    trend: Array.from({ length: TREND_WEEKS }, (_, i) => {
      const week = shiftWeek(weekStart, i - (TREND_WEEKS - 1));
      const b = weekBounds(week);
      const to = Math.min(b.endMs, until);
      return {
        week_start: week,
        added: added(b.startMs, to),
        registrations: registered(b.startMs, to),
        views: viewsIn(b.startMs, to).length,
      };
    }),
    top_listings: top,
    prices: {
      rooms: roomPrices(priced),
      floors: floorPrices(priced),
      land: landPrices(priced),
      districts: districtGroups(priced),
      changes: priceHistory
        .filter((h) => isPriceChange(h) && between(h.changed_at, startMs, until) && byId.has(h.property_id))
        .sort((a, b) => ms(b.changed_at) - ms(a.changed_at))
        .slice(0, 20)
        .map((h) => ({
          id: h.id,
          property_id: h.property_id,
          title: titleOf(byId.get(h.property_id)!),
          currency: h.currency,
          from: num(h.previous_amount),
          to: num(h.new_amount),
          at: h.changed_at,
        })),
      without_price: published.length - priced.length,
    },
  };
}

/** A real change of the amount (not the row written when a listing is published). */
export function isPriceChange(h: PriceHistoryRow): boolean {
  return (
    (h.change_source === "owner_update" || h.change_source === "price_drop_promo") &&
    num(h.previous_amount) > 0 &&
    num(h.previous_amount) !== num(h.new_amount)
  );
}

/** Earliest moment whose rows the report of `weekStart` needs (views, trend). */
export function reportDataSince(weekStart: string): string {
  return new Date(weekBounds(shiftWeek(weekStart, -(TREND_WEEKS - 1))).startMs).toISOString();
}

