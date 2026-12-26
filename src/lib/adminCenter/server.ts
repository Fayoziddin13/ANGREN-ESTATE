import { isSupabaseConfigured, supabaseAdmin } from "@/lib/supabaseServer";
import { mutateAppSetting } from "@/lib/appSettingsCas";
import {
  FEED_DAYS,
  WAITING_IMPORTS,
  WAITING_ORDERS,
  WAITING_REFUNDS,
  WAITING_SUBMISSIONS,
  buildNotices,
  buildStale,
  markRead,
  mergePeople,
  nextStatusLog,
  normalizeState,
  type FeedInput,
  type FeedProperty,
  type Person,
} from "./feed";
import { buildWeeklyReport, reportDataSince, type PriceHistoryRow, type ViewRow } from "./report";
import type { NotificationFeed, NotificationState, PriceSeriesPoint, StatusLog, WeeklyReport, WeeklyReportResponse } from "./types";
import { DAY_MS, lastCompletedWeek, weekStartOf } from "./week";

/**
 * Admin notification centre, server side (service role; every route checks the admin session
 * first). It only reads the existing tables. What it keeps for itself — read marks, the status
 * log, finished weekly reports — lives in app_settings, whose public policy exposes only
 * `cms_*` and `site_settings`.
 */
const STATE_KEY = "admin_notification_state";
const STATUS_LOG_KEY = "admin_status_log";
const REPORT_PREFIX = "weekly_report:";
const SERIES_WEEKS = 8;
const PAGE = 1000;

export class AdminCenterError extends Error {
  constructor(public code: string, public status = 400) {
    super(code);
  }
}

type Result<T> = { data: T[] | null; error: { message?: string } | null };

/** Every row of a query: PostgREST returns at most 1000 at a time. */
async function all<T>(label: string, page: (from: number, to: number) => PromiseLike<any>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error }: Result<T> = await page(from, from + PAGE - 1);
    if (error) throw new Error(`${label}: ${error.message || "query failed"}`);
    rows.push(...(data || []));
    if (!data || data.length < PAGE) return rows;
  }
}

async function setting<T>(key: string): Promise<T | null> {
  const { data, error } = await supabaseAdmin.from("app_settings").select("value").eq("key", key).maybeSingle();
  if (error) throw new Error(`app_settings ${key}: ${error.message}`);
  return (data?.value as T) ?? null;
}

const PROPERTY_COLUMNS =
  "id, status, deal_type, property_type, title_uz, title_ru, price, price_uzs, price_usd, currency, price_negotiable, " +
  "area, area_sqm, area_sotikh, rooms, floor, floor_number, district, district_name_uz, district_name_ru, " +
  "contact_phone, contact_telegram, telegram, main_image, photos, views_count, created_at, updated_at, published_at, amenities, " +
  "realtors(name, phone, telegram)";

async function loadProperties(): Promise<FeedProperty[]> {
  const rows = await all<any>("properties", (a, b) =>
    supabaseAdmin.from("properties").select(PROPERTY_COLUMNS).order("id").range(a, b)
  );
  return rows.map(({ amenities, ...p }) => ({
    ...p,
    hudud_id: amenities?.hudud_id || null,
    owner_phone: amenities?.owner_phone || null,
    owner_telegram: amenities?.owner_telegram || null,
  }));
}

const loadPriceHistory = (since?: string) =>
  all<PriceHistoryRow>("property_price_history", (a, b) => {
    let q = supabaseAdmin
      .from("property_price_history")
      .select("id, property_id, currency, previous_amount, new_amount, change_source, changed_at");
    if (since) q = q.gte("changed_at", since);
    return q.order("changed_at").order("id").range(a, b);
  });

async function loadPeople(): Promise<Person[]> {
  const [accounts, identities, profiles, registry] = await Promise.all([
    all<any>("customer_accounts", (a, b) =>
      supabaseAdmin.from("customer_accounts").select("id, display_name, created_at").order("id").range(a, b)
    ),
    all<any>("customer_identities", (a, b) =>
      supabaseAdmin.from("customer_identities").select("account_id, provider, provider_subject, phone_e164").order("id").range(a, b)
    ),
    all<any>("profiles", (a, b) =>
      supabaseAdmin
        .from("profiles")
        .select("id, role, full_name, phone, telegram_user_id, auth_provider, created_at")
        .order("id")
        .range(a, b)
    ),
    setting<unknown>("telegram_users_registry"),
  ]);
  return mergePeople({ accounts, identities, profiles, registry: Array.isArray(registry) ? registry : [] });
}

/** Remember the statuses and record what changed since the last look. */
async function syncStatusLog(properties: FeedProperty[]): Promise<StatusLog | null> {
  const { value } = await mutateAppSetting<StatusLog>(supabaseAdmin, STATUS_LOG_KEY, (current) =>
    nextStatusLog(current, properties, Date.now())
  );
  return value;
}

// ----------------------------------------------------------- weekly report ---

async function loadReportInput(sinceIso: string) {
  const properties = await loadProperties();
  const [statusLog, priceHistory, views, leads, people] = await Promise.all([
    syncStatusLog(properties),
    loadPriceHistory(),
    all<ViewRow>("analytics_events", (a, b) =>
      supabaseAdmin
        .from("analytics_events")
        .select("property_id, session_id, created_at")
        .eq("event_type", "property_view")
        .gte("created_at", sinceIso)
        .order("created_at")
        .order("id")
        .range(a, b)
    ),
    all<{ property_id: string | null; created_at: string }>("leads", (a, b) =>
      supabaseAdmin.from("leads").select("property_id, created_at").gte("created_at", sinceIso).order("created_at").order("id").range(a, b)
    ),
    loadPeople(),
  ]);
  return { properties, statusLog, priceHistory, views, leads, registrations: people.map((p) => p.at) };
}

async function storedWeeks(): Promise<{ week: string; generated_at: string }[]> {
  const { data, error } = await supabaseAdmin
    .from("app_settings")
    .select("key, updated_at")
    .like("key", `${REPORT_PREFIX}%`)
    .order("key", { ascending: false })
    .limit(104);
  if (error) throw new Error(`app_settings reports: ${error.message}`);
  return (data || []).map((r: any) => ({ week: String(r.key).slice(REPORT_PREFIX.length), generated_at: r.updated_at }));
}

/**
 * The report of the last finished week, made once. Called by the daily cron and when the admin
 * opens the centre, so a missed cron run does not lose a week. A failed query throws: a report
 * with holes is never saved. `created` is false when it already existed.
 */
export async function ensureWeeklyReport(): Promise<{ week: string; created: boolean }> {
  if (!isSupabaseConfigured) throw new AdminCenterError("database_not_configured", 503);
  const week = lastCompletedWeek(Date.now());
  const key = REPORT_PREFIX + week;
  const { data, error } = await supabaseAdmin.from("app_settings").select("key").eq("key", key).maybeSingle();
  if (error) throw new Error(`app_settings ${key}: ${error.message}`);
  if (data) return { week, created: false };

  const input = await loadReportInput(reportDataSince(week));
  const report = buildWeeklyReport(input, week, Date.now());
  const { error: insertError } = await supabaseAdmin
    .from("app_settings")
    .insert({ key, value: report, updated_at: report.generated_at });
  // The key is the primary key: of two simultaneous runs only one saves the report.
  if (insertError && (insertError as any).code !== "23505") throw new Error(`app_settings ${key}: ${insertError.message}`);
  return { week, created: !insertError };
}

export async function getWeeklyReport(week: string): Promise<WeeklyReportResponse> {
  if (!isSupabaseConfigured) throw new AdminCenterError("database_not_configured", 503);
  await ensureWeeklyReport();
  const weeks = (await storedWeeks()).map((w) => w.week);

  let report: WeeklyReport | null;
  if (week === "latest") week = weeks[0] || "live";
  if (week === "live") {
    const current = weekStartOf(Date.now());
    report = buildWeeklyReport(await loadReportInput(reportDataSince(current)), current, Date.now());
  } else {
    report = await setting<WeeklyReport>(REPORT_PREFIX + week);
  }
  if (!report) throw new AdminCenterError("report_not_found", 404);

  const before = weeks.filter((w) => w < report!.week_start).slice(0, SERIES_WEEKS - 1);
  let series: PriceSeriesPoint[] = [];
  if (before.length) {
    const { data, error } = await supabaseAdmin
      .from("app_settings")
      .select("key, value")
      .in("key", before.map((w) => REPORT_PREFIX + w));
    if (error) throw new Error(`app_settings reports: ${error.message}`);
    series = (data || []).map((r: any) => ({
      week_start: r.value.week_start,
      rooms: r.value.prices.rooms,
      land: r.value.prices.land,
    }));
  }
  series.push({ week_start: report.week_start, rooms: report.prices.rooms, land: report.prices.land });
  series.sort((a, b) => a.week_start.localeCompare(b.week_start));
  return { success: true, report, weeks, series };
}

// ------------------------------------------------------------ notifications ---

export async function getFeed(counterOnly=false): Promise<NotificationFeed> {
  if (!isSupabaseConfigured) throw new AdminCenterError("database_not_configured", 503);
  const now = Date.now();
  const since = new Date(now - FEED_DAYS * DAY_MS).toISOString();
  const recentOr = (dateColumn: string, statusColumn: string, waiting: string[]) =>
    `${dateColumn}.gte.${since},${statusColumn}.in.(${waiting.join(",")})`;
  const warnings: string[] = [];
  /** One unreadable source must not hide the others; the admin is told which one it was. */
  const optional = async <T>(name: string, load: () => Promise<T>, empty: T): Promise<T> => {
    try {
      return await load();
    } catch (e: any) {
      console.error(`[admin-center] ${name}:`, e?.message || e);
      warnings.push(name);
      return empty;
    }
  };

  const [properties, stateValue] = await Promise.all([loadProperties(), setting<unknown>(STATE_KEY)]);
  const state = normalizeState(stateValue);

  const [statusLog, reports, priceHistory, submissions, imports, orders, refunds, leads, people] = await Promise.all([
    optional("status_log", () => syncStatusLog(properties), null),
    optional("weekly_report", async () => (counterOnly ? storedWeeks() : (await ensureWeeklyReport(), storedWeeks())), []),
    optional("prices", () => loadPriceHistory(since), []),
    optional<FeedInput["submissions"]>(
      "submissions",
      async () =>
        (
          await all<any>("listing_submissions", (a, b) =>
            supabaseAdmin
              .from("listing_submissions")
              .select("id, moderation_status, contact_name, created_at, submitted_at, reviewed_at, payload")
              .or(recentOr("updated_at", "moderation_status", WAITING_SUBMISSIONS))
              .order("id")
              .range(a, b)
          )
        ).map(({ payload, ...s }) => ({ ...s, title: payload?.title || payload?.location || null })),
      []
    ),
    optional<FeedInput["imports"]>(
      "imports",
      () =>
        all("listing_import_jobs", (a, b) =>
          supabaseAdmin
            .from("listing_import_jobs")
            .select("id, status, telegram_name, contact_phone, created_at, updated_at")
            .or(recentOr("updated_at", "status", WAITING_IMPORTS))
            .order("id")
            .range(a, b)
        ),
      []
    ),
    optional<FeedInput["orders"]>(
      "payments",
      () =>
        all("payment_orders", (a, b) =>
          supabaseAdmin
            .from("payment_orders")
            .select("id, status, final_amount_uzs, created_at, updated_at, paid_at, reviewed_at, cancelled_at, refunded_at")
            .or(recentOr("updated_at", "status", WAITING_ORDERS))
            .order("id")
            .range(a, b)
        ),
      []
    ),
    optional<FeedInput["refunds"]>(
      "refunds",
      () =>
        all("refunds", (a, b) =>
          supabaseAdmin
            .from("refunds")
            .select("id, status, amount_uzs, created_at")
            .or(recentOr("created_at", "status", WAITING_REFUNDS))
            .order("id")
            .range(a, b)
        ),
      []
    ),
    optional<FeedInput["leads"]>(
      "leads",
      () =>
        all("leads", (a, b) =>
          supabaseAdmin
            .from("leads")
            .select("id, type, client_name, client_phone, property_title, created_at")
            .gte("created_at", since)
            .order("id")
            .range(a, b)
        ),
      []
    ),
    optional("users", loadPeople, []),
  ]);

  const items = buildNotices(
    { properties, priceHistory, submissions, imports, orders, refunds, leads, people, statusLog, reports },
    state,
    now
  );
  const stale = buildStale(properties, state, now);
  const unreadMessages = items.filter((n) => !n.read).length;
  const unreadStale = stale.filter((n) => !n.read).length;
  return {
    generated_at: new Date(now).toISOString(),
    items,
    stale,
    unread: { messages: unreadMessages, stale: unreadStale, total: unreadMessages + unreadStale },
    warnings,
  };
}

const updateState = (change: (s: NotificationState) => NotificationState) =>
  mutateAppSetting<NotificationState>(supabaseAdmin, STATE_KEY, (current) => change(normalizeState(current)));

export async function readNotices(keys: unknown): Promise<void> {
  if (!Array.isArray(keys) || keys.length === 0) throw new AdminCenterError("keys_required");
  await updateState((s) => markRead(s, keys, Date.now()));
}

/** «Still on sale»: ask about this listing again after STALE_DAYS. */
export async function confirmStillOnSale(propertyId: unknown): Promise<void> {
  if (typeof propertyId !== "string" || !propertyId) throw new AdminCenterError("property_required");
  const { data, error } = await supabaseAdmin.from("properties").select("id, status").eq("id", propertyId).maybeSingle();
  if (error) throw new Error(`properties: ${error.message}`);
  if (!data) throw new AdminCenterError("property_not_found", 404);
  if (data.status !== "published") throw new AdminCenterError("property_not_published", 409);
  await updateState((s) => ({ ...s, stale_ack: { ...s.stale_ack, [propertyId]: new Date().toISOString() } }));
}
