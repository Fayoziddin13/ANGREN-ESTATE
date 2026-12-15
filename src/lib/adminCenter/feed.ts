import { DAY_MS, tashkentDate } from "./week";
import { districtOf, isPriceChange, listingPrice, titleOf, type PriceHistoryRow, type ReportProperty } from "./report";
import type { Bilingual, Notice, NotificationState, StaleListing, StatusLog } from "./types";

/**
 * Notification feed. Pure functions: every notification is computed from the rows that already
 * exist, under a key made of the record id (and its state), so the same event can never appear
 * twice and nothing has to be written when something happens.
 */

/** A listing this many days on sale asks «Was it sold?»; «still on sale» asks again after the same time. */
export const STALE_DAYS = 10;
/** Older events are history, not news. */
export const FEED_DAYS = 30;
/** These wait for the admin, so they stay in the feed until handled, however old they are. */
export const WAITING_SUBMISSIONS = ["PENDING_REVIEW"];
export const WAITING_IMPORTS = ["new", "draft_ready", "failed"];
export const WAITING_ORDERS = ["RECEIPT_SUBMITTED", "UNDER_REVIEW"];
export const WAITING_REFUNDS = ["REQUESTED", "MANUAL_REQUIRED", "FAILED"];
const MAX_ITEMS = 200;
const MAX_STATUS_CHANGES = 1000;

export interface FeedProperty extends ReportProperty {
  views_count: number | null;
  updated_at: string | null;
  price_negotiable: boolean | null;
  contact_phone: string | null;
  contact_telegram: string | null;
  telegram: string | null;
  main_image: string | null;
  photos: string[] | null;
  owner_phone?: string | null;
  owner_telegram?: string | null;
  realtors?: { name: string | null; phone: string | null; telegram: string | null } | null;
}

export interface Person {
  /** First one is used in the key, the others let an already read person stay read. */
  ids: string[];
  name: string | null;
  phone: string | null;
  source: "telegram" | "google" | "other";
  at: string;
}

export interface FeedInput {
  properties: FeedProperty[];
  priceHistory: PriceHistoryRow[];
  submissions: { id: string; moderation_status: string; contact_name: string | null; created_at: string; submitted_at: string | null; reviewed_at: string | null; title: string | null }[];
  imports: { id: string; status: string; telegram_name: string | null; contact_phone: string | null; created_at: string; updated_at: string }[];
  orders: { id: string; status: string; final_amount_uzs: number; created_at: string; updated_at: string; paid_at: string | null; reviewed_at: string | null; cancelled_at: string | null; refunded_at: string | null }[];
  refunds: { id: string; status: string; amount_uzs: number; created_at: string }[];
  leads: { id: string; type: string; client_name: string | null; client_phone: string | null; property_title: string | null; created_at: string }[];
  people: Person[];
  statusLog: StatusLog | null;
  reports: { week: string; generated_at: string }[];
}

type Draft = Omit<Notice, "read" | "waiting"> & { waiting?: boolean; aliases?: string[] };

const ms = (iso: string | null | undefined): number => (iso ? Date.parse(iso) : NaN);
const join = (...parts: (string | null | undefined)[]) => parts.map((p) => (p || "").trim()).filter(Boolean).join(" · ");
const same = (s: string): Bilingual => ({ uz: s, ru: s });

export function formatAmount(amount: number, currency: string): Bilingual {
  const digits = Math.round(amount).toString().replace(/\B(?=(\d{3})+(?!\d))/g, " ");
  return currency === "USD" ? same(`$${digits}`) : { uz: `${digits} so‘m`, ru: `${digits} сум` };
}

const both = (a: Bilingual, b: Bilingual, sep = " · "): Bilingual => ({
  uz: [a.uz, b.uz].filter(Boolean).join(sep),
  ru: [a.ru, b.ru].filter(Boolean).join(sep),
});

const SUBMISSION_TITLES: Record<string, Bilingual> = {
  AWAITING_PAYMENT: { uz: "Yangi ariza: to‘lov kutilmoqda", ru: "Новая заявка: ожидается оплата" },
  PENDING_REVIEW: { uz: "E’lon moderatsiyani kutmoqda", ru: "Объявление ждёт модерации" },
  REVISION_REQUIRED: { uz: "E’lon tuzatishga qaytarilgan", ru: "Объявление возвращено на доработку" },
  APPROVED: { uz: "E’lon tasdiqlandi", ru: "Объявление одобрено" },
  REJECTED: { uz: "E’lon rad etildi", ru: "Объявление отклонено" },
  CANCELLED_BY_USER: { uz: "Ariza mijoz tomonidan bekor qilindi", ru: "Заявка отменена клиентом" },
};

const IMPORT_TITLES: Record<string, Bilingual> = {
  new: { uz: "Botdan yangi ariza", ru: "Новая заявка из бота" },
  draft_ready: { uz: "Bot arizasi: qoralama tayyor", ru: "Заявка из бота: черновик готов" },
  failed: { uz: "Bot arizasi: tahlilda xatolik", ru: "Заявка из бота: ошибка анализа" },
};

const ORDER_TITLES: Record<string, Bilingual> = {
  PENDING: { uz: "Yangi buyurtma: to‘lov kutilmoqda", ru: "Новый заказ: ожидается оплата" },
  RECEIPT_SUBMITTED: { uz: "To‘lov cheki yuborildi", ru: "Отправлен чек об оплате" },
  UNDER_REVIEW: { uz: "To‘lov cheki tekshiruvni kutmoqda", ru: "Чек об оплате ждёт проверки" },
  INFO_REQUESTED: { uz: "To‘lov bo‘yicha ma’lumot so‘ralgan", ru: "По оплате запрошены данные" },
  PAID: { uz: "To‘lov qabul qilindi", ru: "Оплата принята" },
  REJECTED: { uz: "To‘lov rad etildi", ru: "Оплата отклонена" },
  FAILED: { uz: "To‘lov amalga oshmadi", ru: "Оплата не прошла" },
  CANCELLED: { uz: "Buyurtma bekor qilindi", ru: "Заказ отменён" },
  REFUNDED: { uz: "To‘lov qaytarildi", ru: "Оплата возвращена" },
};

const STATUS_TITLES: Record<string, Bilingual> = {
  sold: { uz: "Obyekt sotildi", ru: "Объект продан" },
  rented: { uz: "Obyekt ijaraga berildi", ru: "Объект сдан в аренду" },
  archived: { uz: "Obyekt arxivga o‘tkazildi", ru: "Объект перемещён в архив" },
};

function orderAt(o: FeedInput["orders"][number]): string {
  const at = { PAID: o.paid_at, REJECTED: o.reviewed_at, CANCELLED: o.cancelled_at, REFUNDED: o.refunded_at }[o.status];
  return at || (o.status === "PENDING" ? o.created_at : o.updated_at);
}

export function buildNotices(input: FeedInput, state: NotificationState, nowMs: number): Notice[] {
  const out: Draft[] = [];
  const propertyHref = (id: string) => `/admin/properties/${encodeURIComponent(id)}`;

  for (const p of input.properties) {
    const price = listingPrice(p);
    out.push({
      key: `listing:${p.id}`,
      kind: "listing",
      at: p.created_at,
      title: { uz: "Yangi obyekt qo‘shildi", ru: "Добавлен новый объект" },
      text: both(titleOf(p), price.amount ? formatAmount(price.amount, price.currency) : same("")),
      href: propertyHref(p.id),
    });
  }

  for (const s of input.submissions) {
    const title = SUBMISSION_TITLES[s.moderation_status];
    if (!title) continue;
    const undecided = s.moderation_status === "PENDING_REVIEW" || s.moderation_status === "AWAITING_PAYMENT";
    out.push({
      key: `submission:${s.id}:${s.moderation_status}`,
      kind: "moderation",
      at: (undecided ? s.submitted_at : s.reviewed_at) || s.created_at,
      title,
      text: same(join(s.title, s.contact_name)),
      href: "/admin/moderatsiya",
      waiting: WAITING_SUBMISSIONS.includes(s.moderation_status),
    });
  }

  for (const j of input.imports) {
    const title = IMPORT_TITLES[j.status];
    if (!title) continue;
    out.push({
      key: `import:${j.id}:${j.status}`,
      kind: "moderation",
      at: j.status === "new" ? j.created_at : j.updated_at,
      title,
      text: same(join(j.telegram_name, j.contact_phone)),
      href: "/admin/ai-import",
      waiting: WAITING_IMPORTS.includes(j.status),
    });
  }

  for (const o of input.orders) {
    const title = ORDER_TITLES[o.status];
    if (!title) continue;
    out.push({
      key: `order:${o.id}:${o.status}`,
      kind: "payment",
      at: orderAt(o),
      title,
      text: formatAmount(Number(o.final_amount_uzs) || 0, "UZS"),
      href: "/admin/monetizatsiya/chek",
      waiting: WAITING_ORDERS.includes(o.status),
    });
  }

  for (const r of input.refunds) {
    out.push({
      key: `refund:${r.id}`,
      kind: "payment",
      at: r.created_at,
      title: { uz: "Pul qaytarish so‘rovi", ru: "Запрос на возврат денег" },
      text: formatAmount(Number(r.amount_uzs) || 0, "UZS"),
      href: "/admin/monetizatsiya/chek",
      waiting: WAITING_REFUNDS.includes(r.status),
    });
  }

  for (const l of input.leads) {
    out.push({
      key: `lead:${l.id}`,
      kind: "lead",
      at: l.created_at,
      title:
        l.type === "inquiry"
          ? { uz: "Yangi murojaat", ru: "Новая заявка" }
          : l.type === "telegram"
            ? { uz: "Telegram orqali murojaat", ru: "Обращение через Telegram" }
            : { uz: "Telefon orqali murojaat", ru: "Обращение по телефону" },
      text: same(join(l.client_name, l.client_phone, l.property_title)),
      href: "/admin/leads",
    });
  }

  for (const u of input.people) {
    const via = u.source === "telegram" ? "Telegram" : u.source === "google" ? "Google" : "";
    out.push({
      key: `user:${u.ids[0]}`,
      aliases: u.ids.slice(1).map((id) => `user:${id}`),
      kind: "user",
      at: u.at,
      title: { uz: "Yangi foydalanuvchi ro‘yxatdan o‘tdi", ru: "Зарегистрирован новый пользователь" },
      text: same(join(u.name, u.phone, via)),
      href: "/admin/users",
    });
  }

  const byId = new Map(input.properties.map((p) => [p.id, p]));
  for (const h of input.priceHistory) {
    const p = byId.get(h.property_id);
    if (!p || !isPriceChange(h)) continue;
    const from = formatAmount(Number(h.previous_amount), h.currency);
    const to = formatAmount(Number(h.new_amount), h.currency);
    const down = Number(h.new_amount) < Number(h.previous_amount);
    out.push({
      key: `price:${h.id}`,
      kind: "price",
      at: h.changed_at,
      title: down ? { uz: "Narx tushirildi", ru: "Цена снижена" } : { uz: "Narx oshirildi", ru: "Цена повышена" },
      text: both(titleOf(p), both(from, to, " → ")),
      href: propertyHref(p.id),
    });
  }

  for (const c of input.statusLog?.changes || []) {
    const title = STATUS_TITLES[c.to];
    if (!title) continue;
    out.push({
      key: `status:${c.id}:${c.to}:${ms(c.at)}`,
      kind: "status",
      at: c.at,
      title,
      text: c.title,
      href: byId.has(c.id) ? propertyHref(c.id) : undefined,
    });
  }

  for (const r of input.reports) {
    out.push({
      key: `report:${r.week}`,
      kind: "report",
      at: r.generated_at,
      title: { uz: "Haftalik hisobot tayyor", ru: "Готов недельный отчёт" },
      text: { uz: "Narxlar, ko‘rishlar, yangi obyektlar", ru: "Цены, просмотры, новые объекты" },
      week: r.week,
    });
  }

  const from = nowMs - FEED_DAYS * DAY_MS;
  const seen = new Set<string>();
  return out
    .filter((n) => (n.waiting || ms(n.at) >= from) && ms(n.at) <= nowMs + DAY_MS && !seen.has(n.key) && seen.add(n.key))
    .sort((a, b) => ms(b.at) - ms(a.at) || a.key.localeCompare(b.key))
    .slice(0, MAX_ITEMS)
    .map(({ aliases, waiting, ...n }) => ({ ...n, waiting: Boolean(waiting), read: [n.key, ...(aliases || [])].some((k) => Boolean(state.read[k])) }));
}

export function buildStale(properties: FeedProperty[], state: NotificationState, nowMs: number): StaleListing[] {
  const out: StaleListing[] = [];
  for (const p of properties) {
    if (p.status !== "published") continue;
    const since = ms(p.published_at) || ms(p.created_at);
    if (!Number.isFinite(since)) continue;
    const ack = ms(state.stale_ack[p.id]);
    // An answer given before the listing was published again says nothing about it now.
    const confirmed = ack > since ? ack : null;
    const base = confirmed ?? since;
    if (nowMs - base < STALE_DAYS * DAY_MS) continue;
    const price = listingPrice(p);
    const key = `stale:${p.id}:${tashkentDate(base)}`;
    const realtor = Array.isArray(p.realtors) ? p.realtors[0] : p.realtors;
    out.push({
      key,
      id: p.id,
      title: titleOf(p),
      district: districtOf(p),
      image: p.main_image || p.photos?.[0] || null,
      deal_type: p.deal_type === "rent" ? "rent" : "sale",
      price: price.amount,
      currency: price.currency,
      price_negotiable: Boolean(p.price_negotiable),
      days_on_market: Math.floor((nowMs - since) / DAY_MS),
      published_at: new Date(since).toISOString(),
      last_confirmed_at: confirmed ? new Date(confirmed).toISOString() : null,
      views: Number(p.views_count) || 0,
      contact: p.owner_phone
        ? { role: "owner", name: null, phone: p.owner_phone, telegram: p.owner_telegram || null }
        : {
            role: "listing",
            name: realtor?.name || null,
            phone: p.contact_phone || realtor?.phone || null,
            telegram: p.contact_telegram || p.telegram || realtor?.telegram || null,
          },
      read: Boolean(state.read[key]),
    });
  }
  return out.sort((a, b) => b.days_on_market - a.days_on_market || a.id.localeCompare(b.id));
}

/**
 * Compare the statuses with the ones seen last time and record what changed. Returns undefined
 * when there is nothing to write. The first call only remembers the statuses.
 */
export function nextStatusLog(
  log: StatusLog | null,
  properties: Pick<FeedProperty, "id" | "status" | "updated_at" | "title_uz" | "title_ru">[],
  nowMs: number
): StatusLog | undefined {
  // An empty answer is never taken for «everything was deleted».
  if (properties.length === 0) return undefined;
  const now = new Date(nowMs).toISOString();
  const statuses = Object.fromEntries(properties.map((p) => [p.id, p.status]));
  if (!log?.statuses) return { since: now, statuses, changes: [] };

  const changes = [...(log.changes || [])];
  let dirty = Object.keys(log.statuses).length !== properties.length;
  for (const p of properties) {
    const from = log.statuses[p.id];
    if (from === p.status) continue;
    dirty = true;
    if (from === undefined) continue;
    const updated = ms(p.updated_at);
    const plausible = updated >= ms(log.since) && updated <= nowMs;
    changes.push({ id: p.id, from, to: p.status, at: plausible ? new Date(updated).toISOString() : now, title: titleOf(p) });
  }
  if (!dirty) return undefined;
  return { since: log.since, statuses, changes: changes.slice(-MAX_STATUS_CHANGES) };
}

const KEY_RE = /^[a-z]+:[\w:.\-]{1,160}$/i;
const READ_TTL_DAYS = 120;

/** Mark notifications as read; forget marks far older than the feed keeps events. */
export function markRead(state: NotificationState, keys: unknown[], nowMs: number): NotificationState {
  const now = new Date(nowMs).toISOString();
  const read: Record<string, string> = {};
  for (const [k, at] of Object.entries(state.read)) if (nowMs - ms(at) < READ_TTL_DAYS * DAY_MS) read[k] = at;
  for (const k of keys.slice(0, 1000)) if (typeof k === "string" && KEY_RE.test(k)) read[k] = now;
  return { ...state, read };
}

export function normalizeState(v: unknown): NotificationState {
  const o = (v && typeof v === "object" ? v : {}) as Partial<NotificationState>;
  const map = (m: unknown) => (m && typeof m === "object" && !Array.isArray(m) ? (m as Record<string, string>) : {});
  return { read: map(o.read), stale_ack: map(o.stale_ack) };
}

interface PeopleInput {
  accounts: { id: string; display_name: string | null; created_at: string }[];
  identities: { account_id: string; provider: string; provider_subject: string; phone_e164: string | null }[];
  profiles: { id: string; role: string | null; full_name: string | null; phone: string | null; telegram_user_id: number | null; auth_provider: string | null; created_at: string }[];
  registry: { telegram_user_id?: number; id?: number; first_name?: string; last_name?: string; phone?: string; is_registered?: boolean; registered_at?: string | null; created_at?: string }[];
}

/**
 * Registered people. One person can be a customer account, a site profile (Google) and a bot
 * registration at the same time; records that share an id are one person, registered at the
 * earliest of their dates.
 */
export function mergePeople(input: PeopleInput): Person[] {
  type Rec = { ids: string[]; name: string | null; phone: string | null; source: Person["source"]; at: string };
  const records: Rec[] = [];

  for (const a of input.accounts) {
    const own = input.identities.filter((i) => i.account_id === a.id);
    const tg = own.find((i) => i.provider === "telegram");
    const google = own.find((i) => i.provider === "google");
    records.push({
      ids: [`acc:${a.id}`, ...(tg ? [`tg:${tg.provider_subject}`] : []), ...(google ? [`auth:${google.provider_subject}`] : [])],
      name: a.display_name,
      phone: own.find((i) => i.phone_e164)?.phone_e164 || null,
      source: tg ? "telegram" : google ? "google" : "other",
      at: a.created_at,
    });
  }
  for (const r of input.registry) {
    const id = Number(r.telegram_user_id || r.id);
    // Opening the bot is not a registration: the phone has to be shared.
    if (!id || !(r.is_registered || r.phone)) continue;
    const at = r.registered_at || r.created_at;
    if (!at) continue;
    records.push({ ids: [`tg:${id}`], name: join(r.first_name, r.last_name).replace(" · ", " ") || null, phone: r.phone || null, source: "telegram", at });
  }
  for (const p of input.profiles) {
    if (p.role === "admin") continue;
    records.push({
      ids: [`auth:${p.id}`, ...(p.telegram_user_id ? [`tg:${p.telegram_user_id}`] : [])],
      name: p.full_name,
      phone: p.phone,
      source: p.auth_provider === "telegram" ? "telegram" : p.auth_provider === "google" ? "google" : "other",
      at: p.created_at,
    });
  }

  const people: Rec[] = [];
  for (const rec of records) {
    let merged: Rec = { ...rec, ids: [...rec.ids] };
    for (let i = people.length - 1; i >= 0; i--) {
      const other = people[i];
      if (!other.ids.some((id) => merged.ids.includes(id))) continue;
      people.splice(i, 1);
      merged = {
        ids: [...new Set([...other.ids, ...merged.ids])],
        name: other.name || merged.name,
        phone: other.phone || merged.phone,
        source: other.source,
        at: ms(other.at) <= ms(merged.at) ? other.at : merged.at,
      };
    }
    people.push(merged);
  }
  return people;
}
