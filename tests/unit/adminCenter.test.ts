import { beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isWeekStart, lastCompletedWeek, shiftWeek, weekBounds, weekStartOf } from "@/lib/adminCenter/week";
import { MIN_SAMPLE, buildWeeklyReport, countViews, listingPrice, type ReportInput, type ReportProperty } from "@/lib/adminCenter/report";
import {
  buildNotices,
  buildStale,
  markRead,
  mergePeople,
  nextStatusLog,
  normalizeState,
  type FeedInput,
  type FeedProperty,
} from "@/lib/adminCenter/feed";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf-8");
const at = (tashkent: string) => Date.parse(`${tashkent}+05:00`);
const iso = (tashkent: string) => new Date(at(tashkent)).toISOString();

// ------------------------------------------------------------ in-memory Supabase ---

type Table = Record<string, any>[];
const db: { tables: Record<string, Table>; fail: Set<string>; writes: string[] } = { tables: {}, fail: new Set(), writes: [] };

/** The few PostgREST calls the admin centre makes, over plain arrays (pages of at most 1000 rows). */
function from(table: string) {
  const rows = () => (db.tables[table] ||= []);
  const filters: ((r: any) => boolean)[] = [];
  let mode: "select" | "insert" | "update" = "select";
  let payload: any;
  let range: [number, number] = [0, 999];
  let order: { col: string; asc: boolean } | null = null;
  const cond = (text: string): ((r: any) => boolean) => {
    const [, col, op, val] = text.match(/^(\w+)\.(gte|in)\.(.*)$/)!;
    return op === "gte" ? (r) => r[col] >= val : (r) => val.slice(1, -1).split(",").includes(r[col]);
  };
  const run = async () => {
    await new Promise((r) => setTimeout(r, 0));
    if (db.fail.has(table)) return { data: null, error: { message: "boom" } };
    if (mode === "insert") {
      if (payload.key && rows().some((r) => r.key === payload.key)) return { data: null, error: { code: "23505", message: "duplicate" } };
      rows().push(structuredClone(payload));
      db.writes.push(`${table}:${payload.key ?? payload.id}`);
      return { data: [payload], error: null };
    }
    const hit = rows().filter((r) => filters.every((f) => f(r)));
    if (mode === "update") {
      hit.forEach((r) => Object.assign(r, structuredClone(payload)));
      hit.forEach((r) => db.writes.push(`${table}:${r.key ?? r.id}`));
      return { data: structuredClone(hit), error: null };
    }
    if (order) hit.sort((a, b) => (a[order!.col] < b[order!.col] ? -1 : 1) * (order!.asc ? 1 : -1));
    return { data: structuredClone(hit.slice(range[0], Math.min(range[1], range[0] + 999) + 1)), error: null };
  };
  const q: any = {
    select: () => q,
    insert: (v: any) => ((mode = "insert"), (payload = v), q),
    update: (v: any) => ((mode = "update"), (payload = v), q),
    eq: (c: string, v: any) => (filters.push((r) => r[c] === v), q),
    gte: (c: string, v: any) => (filters.push((r) => r[c] >= v), q),
    in: (c: string, v: any[]) => (filters.push((r) => v.includes(r[c])), q),
    like: (c: string, v: string) => (filters.push((r) => String(r[c]).startsWith(v.replace("%", ""))), q),
    or: (text: string) => {
      const parts = text.split(/,(?=\w+\.(?:gte|in)\.)/).map(cond);
      filters.push((r) => parts.some((p) => p(r)));
      return q;
    },
    order: (col: string, o?: { ascending?: boolean }) => ((order ||= { col, asc: o?.ascending !== false }), q),
    range: (a: number, b: number) => ((range = [a, b]), q),
    limit: (n: number) => ((range = [0, n - 1]), q),
    maybeSingle: async () => {
      const { data, error } = await run();
      return { data: data?.[0] ?? null, error };
    },
    then: (ok: any, bad: any) => run().then(ok, bad),
  };
  return q;
}

let session: { role: string } | null = { role: "admin" };
vi.mock("@/lib/supabaseServer", () => ({ isSupabaseConfigured: true, supabaseAdmin: { from: (t: string) => from(t) } }));
vi.mock("@/lib/admin-auth", () => ({
  getAdminSessionServer: async () => session,
  verifyAdminSessionToken: () => ({ valid: false }),
}));

// ---------------------------------------------------------------------- fixtures ---

let seq = 0;
function prop(over: Partial<FeedProperty> = {}): FeedProperty {
  return {
    id: `prop-${++seq}`,
    status: "published",
    deal_type: "sale",
    property_type: "apartment",
    title_uz: "Kvartira",
    title_ru: "Квартира",
    price: 0,
    price_uzs: 0,
    price_usd: 30000,
    currency: "USD",
    area_sqm: 50,
    area: 50,
    area_sotikh: null,
    rooms: 2,
    floor: 2,
    floor_number: 2,
    district: "Markaz",
    district_name_uz: "Markaz",
    district_name_ru: "Центр",
    created_at: iso("2026-10-01T12:00:00"),
    published_at: iso("2026-10-01T12:00:00"),
    views_count: 5,
    updated_at: iso("2026-10-01T12:00:00"),
    price_negotiable: false,
    contact_phone: "+998900000000",
    contact_telegram: null,
    telegram: null,
    main_image: null,
    photos: [],
    ...over,
  };
}

const WEEK = "2026-12-07";
const AFTER = at("2026-12-14T00:30:00");
const input = (over: Partial<ReportInput> = {}): ReportInput => ({
  properties: [],
  priceHistory: [],
  views: [],
  leads: [],
  registrations: [],
  statusLog: null,
  ...over,
});
const report = (properties: ReportProperty[], over: Partial<ReportInput> = {}) =>
  buildWeeklyReport(input({ properties, ...over }), WEEK, AFTER);
const feedInput = (over: Partial<FeedInput> = {}): FeedInput => ({
  properties: [],
  priceHistory: [],
  submissions: [],
  imports: [],
  orders: [],
  refunds: [],
  leads: [],
  people: [],
  statusLog: null,
  reports: [],
  ...over,
});
const EMPTY = { read: {}, stale_ack: {} };

// ------------------------------------------------------------------------- weeks ---

describe("weeks are Monday–Sunday in Tashkent", () => {
  it("the boundary is Tashkent midnight, not UTC midnight", () => {
    expect(weekStartOf(at("2026-12-13T23:59:59"))).toBe("2026-12-07");
    expect(weekStartOf(at("2026-12-14T00:00:00"))).toBe("2026-12-14");
    expect(weekBounds("2026-12-14").startMs).toBe(Date.parse("2026-12-13T19:00:00Z"));
  });
  it("works across a year and gives the last finished week", () => {
    expect(shiftWeek("2026-12-28", 1)).toBe("2027-01-04");
    expect(lastCompletedWeek(at("2026-12-14T00:30:00"))).toBe("2026-12-07");
    expect(lastCompletedWeek(at("2026-12-13T23:00:00"))).toBe("2026-11-30");
  });
  it("accepts only real Mondays", () => {
    expect(isWeekStart("2026-12-07")).toBe(true);
    for (const bad of ["2026-12-08", "2026-13-01", "2026-12-7", "weekly", "2026-02-30"]) expect(isWeekStart(bad)).toBe(false);
  });
});

// ----------------------------------------------------------------------- averages ---

describe("average prices", () => {
  it("no average below the minimum sample, only the real prices", () => {
    expect(MIN_SAMPLE).toBe(3);
    const two = report([prop({ price_usd: 20000 }), prop({ price_usd: 40000 })]).prices.rooms[0];
    expect(two).toMatchObject({ n: 2, avg_price: null, avg_per_m2: null, min: 20000, max: 40000 });
    const three = report([20000, 40000, 30000].map((v) => prop({ price_usd: v }))).prices.rooms[0];
    expect(three).toMatchObject({ n: 3, avg_price: 30000, avg_per_m2: 600 });
  });
  it("never mixes rooms, property type, deal or currency", () => {
    const rooms = report([
      ...[1, 2, 3].map(() => prop()),
      prop({ rooms: 3, price_usd: 999999 }),
      prop({ property_type: "new_build", price_usd: 999999 }),
      prop({ deal_type: "rent", price_usd: 300 }),
      prop({ currency: "UZS", price_uzs: 400000000, price_usd: 999999 }),
    ]).prices.rooms;
    expect(rooms).toHaveLength(5);
    expect(rooms.find((r) => r.n === 3)).toMatchObject({ rooms: 2, currency: "USD", deal_type: "sale", avg_price: 30000 });
    expect(rooms.find((r) => r.currency === "UZS")).toMatchObject({ n: 1, min: 400000000, avg_price: null });
  });
  it("a listing without a price is left out and counted, never taken as 0", () => {
    const r = report([...[1, 2, 3].map(() => prop()), prop({ price_usd: 0 })]);
    expect(r.prices.rooms[0]).toMatchObject({ n: 3, avg_price: 30000, min: 30000 });
    expect(r.prices.without_price).toBe(1);
    expect(listingPrice({ currency: "USD", price: 5000, price_usd: 0, price_uzs: 0 } as any).amount).toBeNull();
  });
  it("only listings on the site count", () => {
    expect(report(["draft", "archived", "sold", "rented"].map((status) => prop({ status }))).prices.rooms).toEqual([]);
  });
  it("floors: one cell per rooms + floor", () => {
    const floors = report([
      ...[30000, 33000, 36000].map((v) => prop({ floor_number: 2, price_usd: v })),
      prop({ floor_number: 5, floor: 5, price_usd: 25000 }),
      prop({ floor_number: null, floor: null }),
    ]).prices.floors;
    expect(floors.map((f) => [f.floor, f.n, f.avg_price])).toEqual([
      [2, 3, 33000],
      [5, 1, null],
    ]);
  });
  it("land is averaged per sotikh", () => {
    const land = (price_usd: number, area_sotikh: number | null, area_sqm = 0) =>
      prop({ property_type: "land", rooms: null, price_usd, area_sotikh, area_sqm, area: area_sqm });
    const [l] = report([land(22000, 8), land(30000, 10), land(12000, null, 600), land(9000, null, 0)]).prices.land;
    expect(l).toMatchObject({ n: 3, min: 2000, max: 3000 });
    expect(l.avg_per_sotikh).toBeCloseTo((2750 + 3000 + 2000) / 3);
  });
  it("districts are ranked by unit price inside one group", () => {
    const d = (district_name_uz: string, price_usd: number, rooms = 2) =>
      prop({ district: district_name_uz, district_name_uz, price_usd, rooms });
    const groups = report([d("A", 20000), d("B", 50000), d("a ", 22000), d("C", 900000, 3)]).prices.districts;
    const two = groups.find((g) => g.rooms === 2)!;
    expect(two.districts.map((x) => [x.name.uz.trim(), x.n, x.avg])).toEqual([
      ["B", 1, null],
      ["A", 2, null],
    ]);
    expect(two.districts[1].values).toEqual([400, 440]);
  });
});

// ------------------------------------------------------------------------- counts ---

describe("weekly counts", () => {
  it("views follow the site's counter rule: one per session and listing in 30 minutes", () => {
    const v = (t: string, session_id = "s1", property_id = "p1") => ({ property_id, session_id, created_at: iso(`2026-12-08T${t}`) });
    expect(
      countViews([v("10:00:00"), v("10:29:00"), v("10:30:00"), v("10:05:00", "s2"), v("10:05:00", "s1", "p2"), { ...v("11:00:00"), property_id: null }])
    ).toHaveLength(4);
  });
  it("counts this week and the week before, with the boundaries in Tashkent time", () => {
    const p = [
      prop({ id: "a", created_at: iso("2026-12-07T00:00:00") }),
      prop({ id: "b", created_at: iso("2026-12-06T23:59:00") }),
      prop({ id: "c", created_at: iso("2026-12-14T00:00:00") }),
    ];
    const r = report(p, {
      registrations: [iso("2026-12-13T23:00:00"), iso("2026-12-14T00:10:00"), iso("2026-12-01T10:00:00")],
      views: [
        { property_id: "a", session_id: "s", created_at: iso("2026-12-13T22:00:00") },
        { property_id: "a", session_id: "s2", created_at: iso("2026-12-07T01:00:00") },
        { property_id: "b", session_id: "s", created_at: iso("2026-12-02T01:00:00") },
      ],
    });
    expect(r.added).toEqual({ value: 1, prev: 1 });
    expect(r.totals.all).toBe(2); // «c» was created after the week
    expect(r.registrations).toEqual({ value: 1, prev: 1 });
    expect(r.views).toEqual({ value: 2, prev: 1 });
    expect(r.visitors).toEqual({ value: 2, prev: 1 });
    expect(r.views_by_day).toEqual([1, 0, 0, 0, 0, 0, 1]);
    expect(r.views_by_day_prev).toEqual([0, 0, 1, 0, 0, 0, 0]);
    expect(r.top_listings).toMatchObject([{ id: "a", views: 2 }]);
    expect(r.trend).toHaveLength(8);
    expect(r.trend[7]).toMatchObject({ week_start: WEEK, views: 2, added: 1 });
  });
  it("a running week is compared with the same days of the previous week", () => {
    const now = at("2026-12-16T12:00:00");
    const created = ["2026-12-15T10:00:00", "2026-12-08T10:00:00", "2026-12-11T10:00:00"].map((t) => prop({ created_at: iso(t) }));
    const r = buildWeeklyReport(input({ properties: created }), "2026-12-14", now);
    expect(r.final).toBe(false);
    expect(r.added).toEqual({ value: 1, prev: 1 }); // Friday of the week before is not counted yet
    expect(r.views_by_day.slice(3)).toEqual([null, null, null, null]);
  });
  it("sold and rented: the last recorded change of each listing in the week", () => {
    const title = { uz: "x", ru: "x" };
    const c = (id: string, from_: string, to: string, t: string) => ({ id, from: from_, to, at: iso(t), title });
    const statusLog = {
      since: iso("2026-12-01T00:00:00"),
      statuses: {},
      changes: [
        c("a", "published", "sold", "2026-12-08T10:00:00"),
        c("b", "published", "sold", "2026-12-08T10:00:00"),
        c("b", "sold", "published", "2026-12-08T10:05:00"), // pressed by mistake and undone
        c("d", "published", "rented", "2026-12-09T10:00:00"),
        c("e", "published", "sold", "2026-12-02T10:00:00"),
        c("f", "published", "sold", "2026-12-14T09:00:00"),
      ],
    };
    const props = ["a", "b", "d", "e", "f"].map((id) =>
      prop({ id, status: { a: "sold", b: "published", d: "rented", e: "sold", f: "sold" }[id]! })
    );
    const r = report(props, { statusLog });
    expect(r.sold).toEqual({ value: 1, prev: 1 });
    expect(r.rented).toEqual({ value: 1, prev: 0 });
    // «f» was sold after the week: in the finished week's report it is still on the site.
    expect(r.totals).toMatchObject({ published: 2, sold: 2, rented: 1 });
  });
  it("a price changed after the week does not change the finished week's report", () => {
    const p = [1, 2, 3].map(() => prop({ price_usd: 30000 }));
    const h = (id: string, t: string, previous_amount: number, new_amount: number) => ({
      id, property_id: p[0].id, currency: "USD", previous_amount, new_amount, change_source: "owner_update", changed_at: iso(t),
    });
    const r = report(p, { priceHistory: [h("h1", "2026-12-14T00:10:00", 36000, 30000), h("h2", "2026-12-09T00:10:00", 39000, 36000)] });
    expect(r.prices.rooms[0].avg_price).toBe(32000);
    expect(r.prices.changes).toMatchObject([{ id: "h2", from: 39000, to: 36000 }]);
  });
});

// ------------------------------------------------------------------ notifications ---

describe("«Was it sold?» after 10 days", () => {
  const now = at("2026-12-16T12:00:00");
  it("starts at exactly 10 days, only for published listings", () => {
    const p = (t: string, over = {}) => prop({ published_at: iso(t), ...over });
    const list = [p("2026-12-06T12:00:00", { id: "ten" }), p("2026-12-06T12:00:01", { id: "almost" }), p("2026-10-01T12:00:00", { id: "sold", status: "sold" })];
    expect(buildStale(list, EMPTY, now).map((s) => [s.id, s.days_on_market])).toEqual([["ten", 10]]);
  });
  it("«still on sale» hides it for 10 days, then asks again under a new key", () => {
    const p = [prop({ id: "x", published_at: iso("2026-10-01T12:00:00") })];
    const first = buildStale(p, EMPTY, now)[0];
    const state = { read: { [first.key]: "t" }, stale_ack: { x: new Date(now).toISOString() } };
    expect(buildStale(p, state, now + 9 * 86400000)).toEqual([]);
    const again = buildStale(p, state, now + 10 * 86400000)[0];
    expect(again.key).not.toBe(first.key);
    expect(again.read).toBe(false);
    expect(again.last_confirmed_at).toBe(new Date(now).toISOString());
  });
  it("prefers the owner's number over the one on the listing", () => {
    const own = buildStale([prop({ owner_phone: "+99891", owner_telegram: "owner" })], EMPTY, now)[0].contact;
    expect(own).toMatchObject({ role: "owner", phone: "+99891", telegram: "owner" });
    const none = buildStale([prop({ contact_phone: null, realtors: { name: "R", phone: "+99893", telegram: null } })], EMPTY, now)[0].contact;
    expect(none).toMatchObject({ role: "listing", name: "R", phone: "+99893" });
  });
});

describe("notifications do not repeat", () => {
  const now = at("2026-12-16T12:00:00");
  const order = { id: "o1", status: "UNDER_REVIEW", final_amount_uzs: 50000, created_at: iso("2026-12-10T10:00:00"), updated_at: iso("2026-12-11T10:00:00"), paid_at: null, reviewed_at: null, cancelled_at: null, refunded_at: null };
  it("keys are stable between calls and unique inside one", () => {
    const data = feedInput({
      properties: [prop({ id: "n", created_at: iso("2026-12-15T10:00:00") })],
      orders: [order, order],
      people: [{ ids: ["acc:1", "tg:5"], name: "A", phone: null, source: "telegram", at: iso("2026-12-15T09:00:00") }],
      reports: [{ week: WEEK, generated_at: iso("2026-12-14T00:30:00") }],
    });
    const a = buildNotices(data, EMPTY, now).map((n) => n.key);
    expect(a).toEqual(["listing:n", "user:acc:1", `report:${WEEK}`, "order:o1:UNDER_REVIEW"]);
    expect(buildNotices(data, EMPTY, now + 60000).map((n) => n.key)).toEqual(a);
  });
  it("read stays read; a new state of the same payment is a new notification", () => {
    const state = markRead(EMPTY, ["order:o1:UNDER_REVIEW"], now);
    expect(buildNotices(feedInput({ orders: [order] }), state, now)[0].read).toBe(true);
    expect(buildNotices(feedInput({ orders: [{ ...order, status: "PAID", paid_at: iso("2026-12-16T10:00:00") }] }), state, now)[0]).toMatchObject({ read: false, waiting: false });
  });
  it("a person read under one id stays read after their records are merged", () => {
    const people = [{ ids: ["acc:1", "tg:5"], name: null, phone: null, source: "telegram" as const, at: iso("2026-12-15T09:00:00") }];
    expect(buildNotices(feedInput({ people }), { read: { "user:tg:5": "t" }, stale_ack: {} }, now)[0].read).toBe(true);
  });
  it("old events leave the feed, but what waits for a decision stays", () => {
    const old = { ...order, created_at: iso("2026-09-01T10:00:00"), updated_at: iso("2026-09-01T10:00:00") };
    expect(buildNotices(feedInput({ orders: [old] }), EMPTY, now)).toMatchObject([{ waiting: true }]);
    expect(buildNotices(feedInput({ orders: [{ ...old, status: "PAID", paid_at: old.created_at }] }), EMPTY, now)).toEqual([]);
  });
  it("only well-formed keys are stored and old marks are forgotten", () => {
    const state = { read: { "lead:old": new Date(now - 200 * 86400000).toISOString() }, stale_ack: {} };
    expect(Object.keys(markRead(state, ["lead:1", "__proto__", "<script>", 5, "x".repeat(500)], now).read)).toEqual(["lead:1"]);
    expect(normalizeState("broken")).toEqual(EMPTY);
  });
});

describe("status log", () => {
  const now = at("2026-12-16T12:00:00");
  const p = (id: string, status: string, updated_at = iso("2026-12-16T11:00:00")) => ({ id, status, updated_at, title_uz: id, title_ru: id });
  it("the first look only remembers; later looks record changes once", () => {
    const base = nextStatusLog(null, [p("a", "published"), p("b", "sold")], at("2026-12-15T12:00:00"))!;
    expect(base.changes).toEqual([]);
    expect(nextStatusLog(base, [p("a", "published"), p("b", "sold")], now)).toBeUndefined();
    const next = nextStatusLog(base, [p("a", "sold"), p("b", "sold"), p("c", "published")], now)!;
    expect(next.changes).toMatchObject([{ id: "a", from: "published", to: "sold", at: iso("2026-12-16T11:00:00") }]);
    expect(nextStatusLog(next, [p("a", "sold"), p("b", "sold"), p("c", "published")], now)).toBeUndefined();
  });
  it("an empty answer is not taken for «everything was deleted»", () => {
    expect(nextStatusLog({ since: "t", statuses: { a: "published" }, changes: [] }, [], now)).toBeUndefined();
  });
});

describe("registered people are counted once", () => {
  it("one person with an account, a profile and a bot registration", () => {
    const people = mergePeople({
      accounts: [{ id: "1", display_name: "Ali", created_at: "2026-12-05T00:00:00Z" }],
      identities: [
        { account_id: "1", provider: "telegram", provider_subject: "77", phone_e164: "+998901" },
        { account_id: "1", provider: "google", provider_subject: "g-1", phone_e164: null },
      ],
      profiles: [
        { id: "g-1", role: "user", full_name: "Ali G", phone: null, telegram_user_id: null, auth_provider: "google", created_at: "2026-12-04T00:00:00Z" },
        { id: "adm", role: "admin", full_name: "Admin", phone: null, telegram_user_id: null, auth_provider: null, created_at: "2026-01-01T00:00:00Z" },
      ],
      registry: [
        { telegram_user_id: 77, first_name: "Ali", phone: "+998901", registered_at: "2026-12-06T00:00:00Z" },
        { telegram_user_id: 88, first_name: "Just opened the bot", created_at: "2026-12-06T00:00:00Z" },
      ],
    });
    expect(people).toHaveLength(1);
    expect(people[0]).toMatchObject({ name: "Ali", phone: "+998901", at: "2026-12-04T00:00:00Z" });
  });
});

// ------------------------------------------------------------------------- server ---

describe("server and API", () => {
  beforeEach(() => {
    session = { role: "admin" };
    db.tables = {
      properties: [1, 2, 3].map((i) => ({ ...prop({ id: `p${i}`, created_at: iso("2026-10-01T12:00:00") }), amenities: { owner_phone: i === 1 ? "+99890" : null } })),
      analytics_events: Array.from({ length: 2300 }, (_, i) => ({
        id: i, event_type: "property_view", property_id: "p1", session_id: `s${i}`, created_at: iso("2026-12-09T10:00:00"),
      })),
    };
    db.fail = new Set();
    db.writes = [];
    vi.useFakeTimers({ toFake: ["Date"], now: at("2026-12-16T12:00:00") });
  });
  const req = (url: string, init?: any) => {
    const u = new URL(`http://localhost${url}`);
    return { nextUrl: u, headers: new Headers(init?.headers), json: async () => JSON.parse(init.body) } as any;
  };

  it("without an admin session every route answers 401 and reads nothing", async () => {
    const notifications = await import("@/app/api/admin/notifications/route");
    const weekly = await import("@/app/api/admin/weekly-report/route");
    for (const s of [null, { role: "user" }]) {
      session = s;
      expect((await notifications.GET(req("/x"))).status).toBe(401);
      expect((await notifications.POST(req("/x", { body: '{"action":"read","keys":["lead:1"]}' }))).status).toBe(401);
      expect((await weekly.GET(req("/x"))).status).toBe(401);
    }
    expect(db.writes).toEqual([]);
  });

  it("the cron needs its secret", async () => {
    const { GET } = await import("@/app/api/cron/weekly-report/route");
    vi.stubEnv("CRON_SECRET", "");
    expect((await GET(req("/x"))).status).toBe(503);
    vi.stubEnv("CRON_SECRET", "s3cret");
    expect((await GET(req("/x", { headers: { authorization: "Bearer wrong" } }))).status).toBe(401);
    const ok = await GET(req("/x", { headers: { authorization: "Bearer s3cret" } }));
    expect(await ok.json()).toEqual({ success: true, week: WEEK, created: true });
    const again = await GET(req("/x", { headers: { authorization: "Bearer s3cret" } }));
    expect(await again.json()).toEqual({ success: true, week: WEEK, created: false });
    vi.unstubAllEnvs();
  });

  it("the finished week is saved once, even when opened by several requests at the same time", async () => {
    const { ensureWeeklyReport } = await import("@/lib/adminCenter/server");
    const runs = await Promise.all([1, 2, 3].map(() => ensureWeeklyReport()));
    expect(runs.filter((r) => r.created)).toHaveLength(1);
    expect(db.writes.filter((w) => w.startsWith("app_settings:weekly_report:"))).toEqual([`app_settings:weekly_report:${WEEK}`]);
  });

  it("reads past PostgREST's 1000-row page", async () => {
    const { getWeeklyReport } = await import("@/lib/adminCenter/server");
    const r = await getWeeklyReport("latest");
    expect(r.report).toMatchObject({ week_start: WEEK, final: true, views: { value: 2300, prev: 0 } });
    expect(r.weeks).toEqual([WEEK]);
    expect(r.series).toHaveLength(1);
  });

  it("a failed query saves no report", async () => {
    const { ensureWeeklyReport } = await import("@/lib/adminCenter/server");
    db.fail.add("analytics_events");
    await expect(ensureWeeklyReport()).rejects.toThrow("analytics_events");
    expect(db.writes.some((w) => w.includes("weekly_report"))).toBe(false);
  });

  it("the running week is not saved; unknown and bad weeks are refused", async () => {
    const { GET } = await import("@/app/api/admin/weekly-report/route");
    const live = await (await GET(req("/x?week=live"))).json();
    expect(live.report).toMatchObject({ week_start: "2026-12-14", final: false });
    expect(db.tables.app_settings.some((r) => r.key === "weekly_report:2026-12-14")).toBe(false);
    expect((await GET(req("/x?week=2026-12-08"))).status).toBe(400);
    expect((await GET(req("/x?week=2026-11-02"))).status).toBe(404);
  });

  it("feed → read → still on sale, through the API", async () => {
    const { GET, POST } = await import("@/app/api/admin/notifications/route");
    const feed = async () => (await (await GET(req("/x"))).json()).feed;
    const first = await feed();
    expect(first.warnings).toEqual([]);
    expect(first.stale).toHaveLength(3);
    expect(first.stale.find((s: any) => s.id === "p1").contact).toMatchObject({ role: "owner", phone: "+99890" });
    expect(first.unread).toEqual({ messages: 1, stale: 3, total: 4 }); // the report is the message

    await POST(req("/x", { body: JSON.stringify({ action: "read", keys: [`report:${WEEK}`] }) }));
    expect((await POST(req("/x", { body: JSON.stringify({ action: "still_on_sale", property_id: "p2" }) }))).status).toBe(200);
    const next = await feed();
    expect(next.stale.map((s: any) => s.id)).toEqual(["p1", "p3"]);
    expect(next.unread).toEqual({ messages: 0, stale: 2, total: 2 });

    expect((await POST(req("/x", { body: JSON.stringify({ action: "still_on_sale", property_id: "none" }) }))).status).toBe(404);
    expect((await POST(req("/x", { body: "{}" }))).status).toBe(400);
  });

  it("a listing sold between two looks becomes a notification and counts as sold", async () => {
    const { getFeed, getWeeklyReport } = await import("@/lib/adminCenter/server");
    await getFeed();
    vi.setSystemTime(at("2026-12-16T13:00:00"));
    Object.assign(db.tables.properties[0], { status: "sold", updated_at: iso("2026-12-16T12:30:00") });
    const feed = await getFeed();
    expect(feed.items[0]).toMatchObject({ kind: "status", at: iso("2026-12-16T12:30:00"), title: { uz: "Obyekt sotildi" } });
    expect(feed.stale.map((s) => s.id)).toEqual(["p2", "p3"]);
    expect((await getWeeklyReport("live")).report.sold).toEqual({ value: 1, prev: 0 });
  });

  it("one unreadable source is named, the rest of the feed still comes", async () => {
    const { getFeed } = await import("@/lib/adminCenter/server");
    db.fail.add("payment_orders");
    const feed = await getFeed();
    expect(feed.warnings).toEqual(["payments"]);
    expect(feed.stale).toHaveLength(3);
  });
});

// -------------------------------------------------------------------------- wiring ---

describe("bell, cron and language", () => {
  it("the bell is in both admin headers, inside the provider; the login page has none", () => {
    const layout = read("src/app/admin/layout.tsx");
    expect(layout).toContain('<NotificationBell variant="brand" />');
    expect(layout).toContain('<NotificationBell variant="light" />');
    expect(layout.indexOf("<NotificationCenterProvider>")).toBeGreaterThan(layout.indexOf("/admin/login"));
  });
  it("the weekly report has a daily cron and the old cron is still there", () => {
    const crons = JSON.parse(read("vercel.json")).crons.map((c: any) => c.path);
    expect(crons).toContain("/api/cron/weekly-report");
    expect(crons.length).toBe(2);
  });
  it("Uzbek texts use typographic apostrophes", () => {
    for (const f of ["MessagesTab", "StaleTab", "ReportTab", "PriceCards", "NotificationCenter"]) {
      expect(read(`src/components/admin/center/${f}.tsx`)).not.toMatch(/[oOgG]'[a-z]/);
    }
  });
});
