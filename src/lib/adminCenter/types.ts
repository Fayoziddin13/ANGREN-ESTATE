/** Shared by the server and the admin interface (no server imports here). */

export type Bilingual = { uz: string; ru: string };

export type NoticeKind =
  | "stale"
  | "listing"
  | "user"
  | "payment"
  | "moderation"
  | "lead"
  | "price"
  | "status"
  | "report";

export interface Notice {
  /** Stable id of the event: the same event always gives the same key, so it never repeats. */
  key: string;
  kind: NoticeKind;
  at: string;
  title: Bilingual;
  text: Bilingual;
  href?: string;
  /** For kind "report": the week to open. */
  week?: string;
  /** Needs a decision from the admin. */
  waiting: boolean;
  read: boolean;
}

export interface StaleListing {
  key: string;
  id: string;
  title: Bilingual;
  district: Bilingual;
  image: string | null;
  deal_type: "sale" | "rent";
  price: number | null;
  currency: string;
  price_negotiable: boolean;
  days_on_market: number;
  published_at: string;
  last_confirmed_at: string | null;
  views: number;
  /** Whom to ask: the owner when the listing has their number, else the number on the listing. */
  contact: { role: "owner" | "listing"; name: string | null; phone: string | null; telegram: string | null };
  read: boolean;
}

export interface NotificationFeed {
  generated_at: string;
  items: Notice[];
  stale: StaleListing[];
  unread: { messages: number; stale: number; total: number };
  /** Sources that could not be read this time (the rest of the feed is still shown). */
  warnings: string[];
}

export interface StatusChange {
  id: string;
  from: string;
  to: string;
  at: string;
  title: Bilingual;
}

/** app_settings key `admin_status_log`: the database does not keep when a status changed. */
export interface StatusLog {
  since: string;
  statuses: Record<string, string>;
  changes: StatusChange[];
}

/** app_settings key `admin_notification_state`. */
export interface NotificationState {
  read: Record<string, string>;
  /** property id -> when the admin last answered «still on sale». */
  stale_ack: Record<string, string>;
}

// ------------------------------------------------------------ weekly report ---

export interface PeriodPair {
  value: number;
  prev: number;
}

export interface RoomPrice {
  deal_type: "sale" | "rent";
  property_type: string;
  rooms: number;
  currency: string;
  n: number;
  /** null when there are fewer than MIN_SAMPLE listings. */
  avg_price: number | null;
  avg_per_m2: number | null;
  min: number;
  max: number;
}

export interface FloorPrice {
  deal_type: "sale" | "rent";
  property_type: string;
  rooms: number;
  floor: number;
  currency: string;
  n: number;
  avg_price: number | null;
  min: number;
  max: number;
}

export interface LandPrice {
  deal_type: "sale" | "rent";
  currency: string;
  n: number;
  avg_per_sotikh: number | null;
  min: number;
  max: number;
}

export interface DistrictPrice {
  key: string;
  name: Bilingual;
  n: number;
  /** Real unit price of every listing, ascending. */
  values: number[];
  avg: number | null;
}

export interface DistrictGroup {
  deal_type: "sale" | "rent";
  property_type: string;
  rooms: number | null;
  currency: string;
  unit: "m2" | "sotikh";
  /** Most expensive first. */
  districts: DistrictPrice[];
}

export interface PriceChange {
  id: string;
  property_id: string;
  title: Bilingual;
  currency: string;
  from: number;
  to: number;
  at: string;
}

export interface TopListing {
  id: string;
  title: Bilingual;
  district: Bilingual;
  price: number | null;
  currency: string;
  views: number;
  leads: number;
}

export interface WeekPoint {
  week_start: string;
  added: number;
  registrations: number;
  views: number;
}

export interface WeeklyReport {
  version: 1;
  week_start: string;
  week_end: string;
  generated_at: string;
  /** false while the week is still running. */
  final: boolean;
  min_sample: number;
  totals: {
    all: number;
    published: number;
    draft: number;
    sold: number;
    rented: number;
    archived: number;
    by_type: { property_type: string; count: number }[];
  };
  added: PeriodPair;
  sold: PeriodPair;
  rented: PeriodPair;
  registrations: PeriodPair;
  views: PeriodPair;
  visitors: PeriodPair;
  leads: PeriodPair;
  /** Since when status changes are recorded. */
  status_log_since: string | null;
  /** Monday..Sunday; null = a day that has not come yet. */
  views_by_day: (number | null)[];
  views_by_day_prev: number[];
  trend: WeekPoint[];
  top_listings: TopListing[];
  prices: {
    rooms: RoomPrice[];
    floors: FloorPrice[];
    land: LandPrice[];
    districts: DistrictGroup[];
    changes: PriceChange[];
    /** Published listings left out because they have no price (0 / negotiable). */
    without_price: number;
  };
}

export interface PriceSeriesPoint {
  week_start: string;
  rooms: RoomPrice[];
  land: LandPrice[];
}

export interface WeeklyReportResponse {
  success: true;
  report: WeeklyReport;
  /** Stored weeks, newest first. */
  weeks: string[];
  /** Stored reports up to this week, oldest first (for «how prices changed»). */
  series: PriceSeriesPoint[];
}
