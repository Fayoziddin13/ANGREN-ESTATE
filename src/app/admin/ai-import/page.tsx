"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import {
  Bot, RefreshCw, X, Save, Ban, RotateCcw, ArrowRightCircle, ExternalLink, AlertTriangle, Instagram, MessageSquare,
  MapPin, Image as ImageIcon, Trash2, Undo2, CheckSquare, Square, Film, Copy, FileText, Send,
} from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { StatusPill, formatDate, type Locale } from "@/lib/monetization/client";
import { IMPORT_PROPERTY_TYPES, RENOVATIONS, computeUnknownFields, propertyTypeLabel, type DraftFields } from "@/lib/aiImport/core";

/**
 * «Avtomatik obyekt qo‘shish»: applications from the Telegram bot (questionnaire or Instagram
 * link) and the AI drafts made from them. The admin checks every field, fixes the map point,
 * picks photos, and only then converts the draft into a DRAFT property. Nothing is published here.
 */

const AdminLocationPicker = dynamic(() => import("@/components/admin/AdminLocationPicker").then((m) => m.AdminLocationPicker), {
  ssr: false,
  loading: () => <div className="h-72 rounded-2xl bg-slate-100 animate-pulse" />,
});

const ANGREN_CENTRE = { lat: 41.0116, lng: 70.08111 };

const STATUS: Record<string, { uz: string; ru: string; tone: string }> = {
  new: { uz: "Yangi", ru: "Новые", tone: "bg-sky-50 text-sky-700 border-sky-200" },
  queued: { uz: "Tahlil kutilmoqda", ru: "Ожидают анализа", tone: "bg-amber-50 text-amber-700 border-amber-200" },
  processing: { uz: "Tahlil qilinmoqda", ru: "В анализе", tone: "bg-violet-50 text-violet-700 border-violet-200" },
  draft_ready: { uz: "Qoralama tayyor", ru: "Черновик готов", tone: "bg-emerald-50 text-emerald-700 border-emerald-200" },
  failed: { uz: "Xatolik", ru: "Ошибка", tone: "bg-rose-50 text-rose-700 border-rose-200" },
  rejected: { uz: "Rad etilgan", ru: "Отклонённые", tone: "bg-slate-100 text-slate-600 border-slate-200" },
  converted: { uz: "E’lonlarga o‘tkazilgan", ru: "Переданы в объявления", tone: "bg-teal-50 text-teal-700 border-teal-200" },
};
const TABS = ["new", "queued", "processing", "draft_ready", "failed", "rejected", "converted", "all"];

const FIELD_LABELS: Record<string, { uz: string; ru: string }> = {
  property_type: { uz: "Turi", ru: "Тип" },
  deal_type: { uz: "Bitim", ru: "Сделка" },
  price: { uz: "Narx", ru: "Цена" },
  currency: { uz: "Valyuta", ru: "Валюта" },
  price_negotiable: { uz: "Kelishiladi", ru: "Торг" },
  rooms: { uz: "Xonalar", ru: "Комнат" },
  area_sqm: { uz: "Maydon, m²", ru: "Площадь, м²" },
  area_sotikh: { uz: "Yer, sotix", ru: "Участок, сот." },
  floor: { uz: "Qavat", ru: "Этаж" },
  total_floors: { uz: "Qavatlar soni", ru: "Этажность" },
  renovation: { uz: "Ta’mir", ru: "Ремонт" },
  address: { uz: "Manzil", ru: "Адрес" },
  location: { uz: "Xaritadagi nuqta", ru: "Точка на карте" },
  contact_phone: { uz: "Telefon", ru: "Телефон" },
  description: { uz: "Tavsif", ru: "Описание" },
};
// Questionnaire steps that are not form fields themselves; the others map onto FIELD_LABELS.
const STEP_FIELD: Record<string, string> = { type: "property_type", deal: "deal_type", area: "area_sqm", phone: "contact_phone" };
const STEP_LABELS: Record<string, { uz: string; ru: string }> = {
  media: { uz: "Rasm/video", ru: "Фото/видео" },
  confirm: { uz: "Tasdiqlash", ru: "Подтверждение" },
  await_video: { uz: "Video kutilmoqda", ru: "Ожидание видео" },
};
function stepLabel(step: string, locale: Locale): string {
  return FIELD_LABELS[STEP_FIELD[step] || step]?.[locale] || STEP_LABELS[step]?.[locale] || step;
}
const RENOVATION_LABELS: Record<string, { uz: string; ru: string }> = {
  none: { uz: "Ta’mirsiz", ru: "Без ремонта" },
  cosmetic: { uz: "Kosmetik", ru: "Косметический" },
  euro: { uz: "Yevro ta’mir", ru: "Евроремонт" },
  designer: { uz: "Dizaynerlik", ru: "Дизайнерский" },
};
const SOURCE_LABELS: Record<string, { uz: string; ru: string }> = {
  user: { uz: "foydalanuvchi", ru: "пользователь" },
  admin: { uz: "admin", ru: "админ" },
  user_text: { uz: "xabar matni", ru: "текст сообщения" },
  user_voice: { uz: "ovozli xabar", ru: "голосовое сообщение" },
  transcript: { uz: "video nutqi", ru: "речь в видео" },
  instagram_caption: { uz: "Instagram matni", ru: "подпись Instagram" },
  admin_text: { uz: "admin qo‘ygan matn", ru: "текст от админа" },
  llm: { uz: "lokal AI", ru: "локальный ИИ" },
  generated: { uz: "aytilganlardan yozildi", ru: "составлено по сказанному" },
};

async function api(path: string, init: RequestInit = {}) {
  const res = await fetch(`/api/admin/ai-import${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...(init.headers || {}) },
    credentials: "include",
    cache: "no-store",
  });
  const json = await res.json().catch(() => ({}));
  return { ok: res.ok && json.success !== false, status: res.status, json };
}

function errorText(code: string | undefined, t: (uz: string, ru: string) => string): string {
  switch (code) {
    case "version_conflict":
      return t("Qoralama boshqa joyda o‘zgardi (tahlil tugadi?). Sahifani yangilang.", "Черновик изменился (анализ завершён?). Обновите страницу.");
    case "not_editable":
    case "invalid_state":
      return t("Bu holatda amalni bajarib bo‘lmaydi.", "В этом статусе действие недоступно.");
    case "already_converted":
      return t("Bu import allaqachon e’lonlarga o‘tkazilgan.", "Этот импорт уже передан в объявления.");
    case "missing_fields":
      return t("Avval obyekt turi va bitim turini tanlang.", "Сначала выберите тип объекта и тип сделки.");
    case "not_found":
      return t("Topilmadi.", "Не найдено.");
    case "user_busy":
      return t("Foydalanuvchi hozir botda boshqa ariza to‘ldiryapti. Keyinroq qayta urinib ko‘ring.", "Пользователь сейчас заполняет в боте другую заявку. Попробуйте позже.");
    case "send_failed":
      return t("Telegram xabarni yetkazmadi (foydalanuvchi botni bloklagan bo‘lishi mumkin).", "Telegram не доставил сообщение (возможно, пользователь заблокировал бота).");
    case "has_video":
      return t("Bu arizada video allaqachon bor.", "В этой заявке уже есть видео.");
    case "disabled":
      return t("Bot orqali qabul hozir o‘chirilgan.", "Приём через бота сейчас отключён.");
    default:
      return code ? `${t("Xatolik", "Ошибка")}: ${code}` : t("Xatolik", "Ошибка");
  }
}

function priceText(f: DraftFields, locale: Locale): string {
  if (!f.price) return "—";
  const n = Number(f.price).toLocaleString("ru-RU");
  return f.currency === "UZS" ? `${n} ${locale === "uz" ? "so‘m" : "сум"}` : `$${n}`;
}

function sourceLabel(src: string | undefined, locale: Locale): string {
  if (!src) return "";
  return src.split("+").map((s) => SOURCE_LABELS[s]?.[locale] || s).join(" + ");
}

export default function AiImportPage() {
  const { locale: raw } = useLanguage();
  const locale: Locale = raw === "ru" ? "ru" : "uz";
  const t = useCallback((uz: string, ru: string) => (locale === "uz" ? uz : ru), [locale]);
  const [status, setStatus] = useState("draft_ready");
  const [q, setQ] = useState("");
  const [list, setList] = useState<{ enabled: boolean; items: any[]; counts: Record<string, number>; total: number } | null>(null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    const params = new URLSearchParams();
    if (status !== "all") params.set("status", status);
    if (q.trim()) params.set("q", q.trim());
    const r = await api(`?${params.toString()}`);
    if (r.ok) setList(r.json);
    else setErr(errorText(r.json?.error, t));
    setLoading(false);
  }, [status, q, t]);

  useEffect(() => {
    const timer = setTimeout(load, q.trim() ? 300 : 0);
    return () => clearTimeout(timer);
  }, [load, q]);

  async function deleteAllRejected() {
    const n = list?.counts?.rejected || 0;
    if (!window.confirm(t(
      `Rad etilgan ${n} ta ariza butunlay o‘chirilsinmi? Ularning rasmlari ham o‘chadi. Buni qaytarib bo‘lmaydi.`,
      `Удалить навсегда ${n} отклонённых заявок? Их фото тоже удалятся. Это нельзя отменить.`
    ))) return;
    const r = await api(`?status=rejected`, { method: "DELETE" });
    setErr(r.ok ? null : errorText(r.json?.error, t));
    await load();
  }

  useEffect(() => {
    // Deep link from the admin's Telegram notification: /admin/ai-import?id=<job>
    const id = new URLSearchParams(window.location.search).get("id");
    if (id) setOpenId(id);
  }, []);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-5 p-4 pb-16 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[#eaf5f0]/60 text-[#167d4f] border border-[#dee8e3]">
            <Bot className="h-5 w-5" />
          </div>
          <div>
            <h1 className="text-xl sm:text-2xl font-black text-slate-900">{t("Avtomatik obyekt qo‘shish", "Автоматическое добавление объектов")}</h1>
            <p className="text-xs text-slate-500">
              {t("Telegram bot arizalari va Instagram havolalaridan AI qoralamalari. Hech narsa avtomatik chop etilmaydi.", "Заявки из Telegram-бота и черновики ИИ из ссылок Instagram. Ничего не публикуется автоматически.")}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {status === "rejected" && (list?.counts?.rejected || 0) > 0 && (
            <button
              data-testid="aiimp-delete-rejected"
              onClick={deleteAllRejected}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold"
            >
              <Trash2 className="h-4 w-4" /> {t("Rad etilganlarni o‘chirish", "Удалить отклонённые")} ({list?.counts?.rejected})
            </button>
          )}
          <button onClick={load} className="inline-flex items-center gap-2 px-4 py-2.5 rounded-2xl bg-slate-100 text-slate-700 text-xs font-bold">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> {t("Yangilash", "Обновить")}
          </button>
        </div>
      </div>

      {list && !list.enabled && (
        <p className="rounded-2xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-800">
          {t("Bo‘lim hali yoqilmagan: ma’lumotlar bazasi migratsiyasi (20261212120000_ai_listing_imports) qo‘llanmagan.", "Раздел ещё не включён: миграция базы данных (20261212120000_ai_listing_imports) не применена.")}
        </p>
      )}
      {err && <p className="rounded-2xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700">{err}</p>}

      <div className="flex flex-wrap items-center gap-1.5">
        {TABS.map((s) => (
          <button
            key={s}
            data-testid={`aiimp-tab-${s}`}
            onClick={() => setStatus(s)}
            className={`px-3 py-1.5 rounded-xl text-[11px] font-bold border ${status === s ? "bg-slate-900 text-white border-slate-900" : "bg-white border-slate-200 text-slate-600"}`}
          >
            {s === "all" ? t("Hammasi", "Все") : STATUS[s][locale]}
            {s !== "all" && list?.counts?.[s] ? <span className="ml-1 opacity-70">{list.counts[s]}</span> : null}
          </button>
        ))}
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={t("Qidirish: @username, telefon, havola", "Поиск: @username, телефон, ссылка")}
          className="ml-auto w-full sm:w-64 rounded-xl border border-slate-200 px-3 py-1.5 text-xs"
        />
      </div>

      <div className="rounded-3xl bg-white border border-slate-200 overflow-hidden">
        {list && list.items.length === 0 && <p className="p-6 text-center text-xs text-slate-500">{t("Hozircha bo‘sh", "Пока пусто")}</p>}
        {list?.items.map((r) => (
          <button
            key={r.id}
            data-testid="aiimp-row"
            onClick={() => setOpenId(r.id)}
            className="w-full text-left px-3 sm:px-4 py-3 border-b border-slate-100 hover:bg-slate-50 flex items-center gap-3"
          >
            <div className="h-14 w-14 shrink-0 rounded-xl bg-slate-100 overflow-hidden flex items-center justify-center text-slate-400">
              {r.thumb ? <img src={r.thumb} alt="" className="h-full w-full object-cover" loading="lazy" /> : <ImageIcon className="h-5 w-5" />}
            </div>
            <div className="min-w-0 flex-1 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <StatusPill label={STATUS[r.status]} locale={locale} />
                <span className="inline-flex items-center gap-1 text-[11px] font-bold text-slate-500">
                  {r.source === "instagram" ? <Instagram className="h-3.5 w-3.5" /> : <MessageSquare className="h-3.5 w-3.5" />}
                  {r.source === "instagram" ? "Instagram" : t("Telegram anketa", "Анкета Telegram")}
                </span>
                {r.conflict_count > 0 && (
                  <span className="inline-flex items-center gap-1 text-[11px] font-bold text-orange-700"><AlertTriangle className="h-3.5 w-3.5" />{t("Ziddiyat", "Противоречия")}: {r.conflict_count}</span>
                )}
                {r.duplicate_of && <span className="text-[11px] font-bold text-rose-700">{t("Takror bo‘lishi mumkin", "Возможный дубль")}</span>}
              </div>
              <p className="text-sm font-bold text-slate-900 truncate">
                {r.fields?.property_type ? propertyTypeLabel(r.fields.property_type, locale) : t("Turi noma’lum", "Тип неизвестен")}
                {" · "}{priceText(r.fields || {}, locale)}
                {r.fields?.rooms ? ` · ${r.fields.rooms} ${t("xona", "комн.")}` : ""}
                {r.fields?.area_sqm ? ` · ${r.fields.area_sqm} m²` : ""}
                {r.fields?.address ? ` · ${r.fields.address}` : ""}
              </p>
              <p className="text-[11px] text-slate-500 truncate">
                {r.telegram_name || "—"} {r.telegram_username ? `@${r.telegram_username}` : ""} · {formatDate(r.created_at, locale)}
                {typeof r.unknown_count === "number" && r.unknown_count > 0 ? ` · ${t("noma’lum", "неизвестно")}: ${r.unknown_count}` : ""}
              </p>
            </div>
          </button>
        ))}
      </div>

      {openId && <ImportDrawer id={openId} locale={locale} onClose={() => setOpenId(null)} onChanged={load} onOpen={setOpenId} />}
    </div>
  );
}

type FormState = Record<string, string | boolean>;

function toForm(f: DraftFields): FormState {
  const s = (v: unknown) => (v === undefined || v === null ? "" : String(v));
  return {
    property_type: s(f.property_type),
    deal_type: s(f.deal_type),
    price: s(f.price),
    currency: f.currency || "USD",
    price_negotiable: Boolean(f.price_negotiable),
    rooms: s(f.rooms),
    area_sqm: s(f.area_sqm),
    area_sotikh: s(f.area_sotikh),
    floor: s(f.floor),
    total_floors: s(f.total_floors),
    renovation: s(f.renovation),
    address: s(f.address),
    contact_phone: s(f.contact_phone),
    description: s(f.description),
  };
}

function fromForm(form: FormState, point: { lat: number; lng: number } | null, polygon: [number, number][]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const num = (k: string) => {
    const v = String(form[k] ?? "").replace(/\s/g, "").replace(",", ".");
    return v === "" ? undefined : Number(v);
  };
  const str = (k: string) => (String(form[k] ?? "").trim() || undefined);
  out.property_type = str("property_type");
  out.deal_type = str("deal_type");
  out.price = num("price");
  out.currency = out.price !== undefined ? form.currency : undefined;
  out.price_negotiable = Boolean(form.price_negotiable) || undefined;
  for (const k of ["rooms", "area_sqm", "area_sotikh", "floor", "total_floors"]) out[k] = num(k);
  out.renovation = str("renovation");
  out.address = str("address");
  out.contact_phone = str("contact_phone");
  out.description = str("description");
  if (point) {
    out.latitude = point.lat;
    out.longitude = point.lng;
  }
  if (polygon.length >= 3) out.polygon = polygon;
  return out;
}

function ImportDrawer({ id, locale, onClose, onChanged, onOpen }: {
  id: string; locale: Locale; onClose: () => void; onChanged: () => void; onOpen: (id: string) => void;
}) {
  const t = (uz: string, ru: string) => (locale === "uz" ? uz : ru);
  const [data, setData] = useState<any>(null);
  const [form, setForm] = useState<FormState>({});
  const [point, setPoint] = useState<{ lat: number; lng: number } | null>(null);
  const [polygon, setPolygon] = useState<[number, number][]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pasted, setPasted] = useState("");

  const load = useCallback(async () => {
    const r = await api(`/${id}`);
    if (!r.ok) {
      setErr(errorText(r.json?.error, (uz, ru) => (locale === "uz" ? uz : ru)));
      return;
    }
    setData(r.json);
    const f: DraftFields = r.json.draft?.fields || {};
    setForm(toForm(f));
    setPoint(Number.isFinite(f.latitude) && Number.isFinite(f.longitude) ? { lat: f.latitude as number, lng: f.longitude as number } : null);
    setPolygon(Array.isArray(f.polygon) ? f.polygon : []);
  }, [id, locale]);

  useEffect(() => {
    load();
  }, [load]);

  const job = data?.job;
  const draft = data?.draft;
  const editable = job && ["new", "queued", "draft_ready", "failed"].includes(job.status);
  const reviewable = job && ["new", "draft_ready", "failed"].includes(job.status);
  const hasVideo = (data?.media || []).some((m: any) => m.kind === "video" && !m.removed);
  // An Instagram link alone gives the AI nothing to read: offer to ask the sender for the video.
  const needsVideo = job && ["new", "failed", "draft_ready"].includes(job.status) && !hasVideo && (job.source === "instagram" || job.status === "draft_ready");
  const sellerFilled = Boolean(draft?.fields && Object.keys(draft.fields).length);
  const lastVideoRequest = (data?.logs || []).find((l: any) => l.event === "video_requested");
  const confidence: Record<string, number> = draft?.confidence || {};
  const sources: Record<string, string> = draft?.field_sources || {};
  const unknown = useMemo(() => new Set(computeUnknownFields(fromForm(form, point, polygon) as DraftFields)), [form, point, polygon]);
  const userPoint = job?.user_location && Number.isFinite(job.user_location.lat) ? job.user_location : null;

  async function run(fn: () => Promise<{ ok: boolean; json: any }>, okText: string) {
    setBusy(true);
    setErr(null);
    setMsg(null);
    const r = await fn();
    setBusy(false);
    if (!r.ok) {
      setErr(errorText(r.json?.error, t));
      return null;
    }
    setMsg(okText);
    await load();
    onChanged();
    return r.json;
  }

  const save = () =>
    run(
      () => api(`/${id}`, { method: "PATCH", body: JSON.stringify({ fields: fromForm(form, point, polygon), version: draft?.version }) }),
      t("Saqlandi.", "Сохранено.")
    );
  const action = (body: Record<string, unknown>, okText: string) => run(() => api(`/${id}`, { method: "POST", body: JSON.stringify(body) }), okText);
  const media = (mediaId: string, patch: Record<string, boolean>) => run(() => api(`/media/${mediaId}`, { method: "PATCH", body: JSON.stringify(patch) }), t("Yangilandi.", "Обновлено."));

  async function convert() {
    if (!window.confirm(t(
      "Qoralama e’lonlar tizimiga QORALAMA sifatida o‘tkazilsinmi? Chop etish keyin obyekt tahririda qo‘lda qilinadi.",
      "Передать черновик в систему объявлений как ЧЕРНОВИК? Публикация — потом вручную в редакторе объекта."
    ))) return;
    // Unsaved edits first, so the property gets exactly what is on the screen.
    const saved = await save();
    if (!saved) return;
    await action({ action: "convert" }, t("Qoralama obyekt yaratildi. Tekshirib, obyekt tahririda chop eting.", "Создан черновик объекта. Проверьте и опубликуйте его в редакторе."));
  }

  async function remove() {
    if (!window.confirm(t(
      "Bu rad etilgan ariza butunlay o‘chirilsinmi? Rasmlari ham o‘chadi. Buni qaytarib bo‘lmaydi.",
      "Удалить эту отклонённую заявку навсегда? Её фото тоже удалятся. Это нельзя отменить."
    ))) return;
    setBusy(true);
    setErr(null);
    const r = await api(`/${id}`, { method: "DELETE" });
    setBusy(false);
    if (!r.ok) {
      setErr(errorText(r.json?.error, t));
      return;
    }
    onChanged();
    onClose();
  }

  function reject() {
    const note = window.prompt(t("Rad etish sababi:", "Причина отказа:"));
    if (note === null) return;
    action({ action: "reject", note }, t("Rad etildi.", "Отклонено."));
  }

  const input = "w-full rounded-xl border px-3 py-2 text-sm disabled:bg-slate-50";
  const fieldBox = (key: string, el: React.ReactNode) => (
    <label className="block space-y-1">
      <span className="flex items-center justify-between gap-2 text-[11px] font-bold text-slate-600">
        <span>{FIELD_LABELS[key]?.[locale] || key}</span>
        {unknown.has(key) ? (
          <span className="text-amber-700">{t("noma’lum", "неизвестно")}</span>
        ) : confidence[key] !== undefined ? (
          <span className={confidence[key] >= 0.8 ? "text-emerald-700" : confidence[key] >= 0.6 ? "text-amber-700" : "text-rose-700"} title={sourceLabel(sources[key], locale)}>
            {Math.round(confidence[key] * 100)}% · {sourceLabel(sources[key], locale)}
          </span>
        ) : null}
      </span>
      {el}
    </label>
  );
  const cls = (key: string) => `${input} ${unknown.has(key) ? "border-amber-300 bg-amber-50/40" : "border-slate-200"}`;
  const set = (key: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [key]: e.target.value });

  function applyConflict(field: string, value: any) {
    if (field === "price" && value && typeof value === "object") setForm({ ...form, price: String(value.amount), currency: value.currency });
    else setForm({ ...form, [field]: String(value) });
  }

  return (
    <div className="fixed inset-0 z-50 bg-black/40 flex justify-end" onClick={onClose}>
      <div className="h-full w-full max-w-3xl bg-white overflow-y-auto p-4 sm:p-5 space-y-4" onClick={(e) => e.stopPropagation()} data-testid="aiimp-drawer">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {job && <StatusPill label={STATUS[job.status]} locale={locale} />}
              <span className="text-xs font-bold text-slate-500">{job?.source === "instagram" ? "Instagram" : t("Telegram anketa", "Анкета Telegram")}</span>
              {job && <span className="text-xs text-slate-400">{formatDate(job.created_at, locale)}</span>}
            </div>
            <h2 className="text-lg font-black mt-1 truncate">
              {form.property_type ? propertyTypeLabel(String(form.property_type), locale) : t("Turi noma’lum", "Тип неизвестен")}
              {form.address ? ` · ${form.address}` : ""}
            </h2>
          </div>
          <button onClick={onClose} aria-label="close"><X className="h-5 w-5" /></button>
        </div>

        {msg && <p className="rounded-2xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-800">{msg}</p>}
        {err && <p className="rounded-2xl bg-rose-50 border border-rose-200 p-3 text-xs text-rose-700">{err}</p>}
        {!data && !err && <div className="h-40 rounded-2xl bg-slate-100 animate-pulse" />}

        {job && (
          <>
            <div className="grid gap-2 sm:grid-cols-2 text-xs">
              <div className="rounded-2xl bg-slate-50 p-3 space-y-1">
                <p className="font-black text-slate-700">Telegram</p>
                <p>{job.telegram_name || "—"} {job.telegram_username && (
                  <a className="text-[#167d4f] font-bold" href={`https://t.me/${job.telegram_username}`} target="_blank" rel="noopener noreferrer">@{job.telegram_username}</a>
                )}</p>
                <p className="text-slate-500">ID: {job.telegram_user_id} · {job.language?.toUpperCase()}</p>
                <p>{job.contact_phone || "—"} {job.phone_verified ? <span className="text-emerald-700 font-bold">✓ {t("tasdiqlangan", "подтверждён")}</span> : null}</p>
              </div>
              <div className="rounded-2xl bg-slate-50 p-3 space-y-1 min-w-0">
                <p className="font-black text-slate-700">{t("Manba", "Источник")}</p>
                {job.source_url ? (
                  <a className="inline-flex max-w-full items-center gap-1 text-[#167d4f] font-bold break-all" href={job.source_url} target="_blank" rel="noopener noreferrer">
                    <Instagram className="h-3.5 w-3.5 shrink-0" /> {job.source_url}
                  </a>
                ) : <p>{t("Bot anketasi", "Анкета бота")}</p>}
                {job.user_data?.stopped_at_step && <p className="text-slate-500">{t("Anketa to‘xtagan bosqich", "Анкета остановлена на шаге")}: {stepLabel(job.user_data.stopped_at_step, locale)}</p>}
                {Number(job.user_data?.voice_notes) > 0 && (
                  <p className="text-slate-500">
                    {t("Ovozli xabarlar", "Голосовые сообщения")}: {job.user_data.voice_notes}
                    {typeof job.user_data?.voice_text === "string" ? "" : ` · ${["queued", "processing"].includes(job.status) ? t("matnga o‘girilmoqda", "переводится в текст") : t("matn yo‘q", "текста нет")}`}
                  </p>
                )}
                {typeof job.user_data?.voice_text === "string" && job.user_data.voice_text && (
                  <p className="text-slate-700 break-words">🎙 «{job.user_data.voice_text}»</p>
                )}
                {job.last_error && <p className="text-rose-700">{job.last_error}</p>}
                <p className="text-slate-500">{t("Urinishlar", "Попыток")}: {job.attempts}/{job.max_attempts}</p>
              </div>
            </div>

            {needsVideo && (
              <div data-testid="aiimp-no-video" className="rounded-2xl border border-amber-200 bg-amber-50 p-3 text-xs space-y-2">
                <p className="font-black text-amber-900 flex items-center gap-1"><Film className="h-3.5 w-3.5" />{sellerFilled ? t("Video yo‘q", "Видео нет") : t("Video yo‘q — shuning uchun maydonlar bo‘sh", "Видео нет — поэтому поля пустые")}</p>
                <p className="text-amber-900">{sellerFilled ? t(
                  "Maydonlarni sotuvchi o‘zi aytgan. Saytdagi «Uy video obzori» va rasmlar uchun kadrlar kerak bo‘lsa, videoni bot orqali so‘rang.",
                  "Поля заполнены со слов продавца. Если для «Видеообзора» на сайте и кадров нужно видео, запросите его через бота."
                ) : t(
                  "Instagram havolasidan videoni avtomatik olib bo‘lmaydi. Foydalanuvchidan videoni bot orqali so‘rang yoki post matnini pastdagi maydonga qo‘yib tahlil qiling.",
                  "Видео по ссылке Instagram автоматически получить нельзя. Запросите видео у пользователя через бота или вставьте подпись поста в поле ниже."
                )}</p>
                {lastVideoRequest && <p className="text-amber-800">{t("So‘rov yuborilgan", "Запрос отправлен")}: {formatDate(lastVideoRequest.created_at, locale)}</p>}
                <button
                  data-testid="aiimp-request-video"
                  disabled={busy}
                  onClick={() => action({ action: "request_video" }, t("So‘rov foydalanuvchiga botda yuborildi. Video kelgach tahlilga navbatga qo‘yiladi.", "Запрос отправлен пользователю в боте. Когда видео придёт, оно встанет в очередь на анализ."))}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-amber-600 text-white text-xs font-bold disabled:opacity-50"
                >
                  <Send className="h-3.5 w-3.5" />{lastVideoRequest ? t("Qayta so‘rash", "Запросить снова") : t("Videoni so‘rash", "Запросить видео")}
                </button>
              </div>
            )}

            {(draft?.possible_duplicates || []).length > 0 && (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 p-3 text-xs space-y-1">
                <p className="font-black text-rose-800 flex items-center gap-1"><Copy className="h-3.5 w-3.5" />{t("Takror bo‘lishi mumkin", "Возможные дубли")}</p>
                {draft.possible_duplicates.map((d: any) =>
                  d.kind === "property" ? (
                    <Link key={`p${d.id}`} href={`/admin/properties/${d.id}`} target="_blank" className="block text-rose-800 underline">{t("Obyekt", "Объект")} {d.id} ({d.status})</Link>
                  ) : (
                    <button key={`j${d.id}`} onClick={() => onOpen(d.id)} className="block text-left text-rose-800 underline">
                      {t("Import", "Импорт")} {String(d.id).slice(0, 8)} {d.status ? `(${d.status})` : ""} {d.reason === "same_video" ? t("— xuddi shu video", "— то же видео") : ""}
                    </button>
                  )
                )}
              </div>
            )}

            {(draft?.conflicts || []).length > 0 && (
              <div className="rounded-2xl border border-orange-200 bg-orange-50 p-3 text-xs space-y-2">
                <p className="font-black text-orange-800 flex items-center gap-1"><AlertTriangle className="h-3.5 w-3.5" />{t("Ziddiyatli ma’lumotlar — to‘g‘risini tanlang", "Противоречивые данные — выберите верное")}</p>
                {draft.conflicts.map((c: any) => (
                  <div key={c.field} className="space-y-1">
                    <p className="font-bold">{FIELD_LABELS[c.field]?.[locale] || c.field}</p>
                    <div className="flex flex-wrap gap-1.5">
                      {c.options.map((o: any, i: number) => (
                        <button
                          key={i}
                          disabled={!editable}
                          onClick={() => applyConflict(c.field, o.value)}
                          title={(o.evidence || []).join(" | ")}
                          className="rounded-xl border border-orange-300 bg-white px-2.5 py-1 font-bold text-orange-900 disabled:opacity-60"
                        >
                          {typeof o.value === "object" && o.value ? priceText({ price: o.value.amount, currency: o.value.currency }, locale) : c.field === "renovation" ? RENOVATION_LABELS[o.value]?.[locale] || String(o.value) : String(o.value)}
                          <span className="ml-1 font-normal text-orange-700">· {sourceLabel((o.sources || []).join("+"), locale)} · {Math.round((o.confidence || 0) * 100)}%</span>
                        </button>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}

            <div className="rounded-2xl border border-slate-200 p-3 sm:p-4 space-y-3">
              <p className="text-xs font-black text-slate-700">{t("AI to‘ldirgan forma — har bir maydonni tekshiring", "Форма, заполненная ИИ — проверьте каждое поле")}</p>
              <div className="grid gap-3 sm:grid-cols-2">
                {fieldBox("property_type", (
                  <select className={cls("property_type")} value={String(form.property_type || "")} onChange={set("property_type")} disabled={!editable}>
                    <option value="">—</option>
                    {IMPORT_PROPERTY_TYPES.map((p) => <option key={p} value={p}>{propertyTypeLabel(p, locale)}</option>)}
                  </select>
                ))}
                {fieldBox("deal_type", (
                  <select className={cls("deal_type")} value={String(form.deal_type || "")} onChange={set("deal_type")} disabled={!editable}>
                    <option value="">—</option>
                    <option value="sale">{t("Sotuv", "Продажа")}</option>
                    <option value="rent">{t("Ijara", "Аренда")}</option>
                  </select>
                ))}
                {fieldBox("price", (
                  <div className="flex gap-2">
                    <input className={cls("price")} inputMode="decimal" value={String(form.price || "")} onChange={set("price")} disabled={!editable} />
                    <select className={`${input} border-slate-200 w-24`} value={String(form.currency || "USD")} onChange={set("currency")} disabled={!editable}>
                      <option value="USD">USD</option>
                      <option value="UZS">{t("so‘m", "сум")}</option>
                    </select>
                  </div>
                ))}
                <label className="flex items-center gap-2 text-xs font-bold text-slate-600 pt-5">
                  <input type="checkbox" checked={Boolean(form.price_negotiable)} onChange={(e) => setForm({ ...form, price_negotiable: e.target.checked })} disabled={!editable} />
                  {FIELD_LABELS.price_negotiable[locale]}
                </label>
                {form.property_type !== "land" && fieldBox("rooms", <input className={cls("rooms")} inputMode="numeric" value={String(form.rooms || "")} onChange={set("rooms")} disabled={!editable} />)}
                {fieldBox("area_sqm", <input className={cls("area_sqm")} inputMode="decimal" value={String(form.area_sqm || "")} onChange={set("area_sqm")} disabled={!editable} />)}
                {(form.property_type === "land" || form.property_type === "house_yard") &&
                  fieldBox("area_sotikh", <input className={cls("area_sotikh")} inputMode="decimal" value={String(form.area_sotikh || "")} onChange={set("area_sotikh")} disabled={!editable} />)}
                {form.property_type !== "land" && fieldBox("floor", <input className={cls("floor")} inputMode="numeric" value={String(form.floor || "")} onChange={set("floor")} disabled={!editable} />)}
                {form.property_type !== "land" && fieldBox("total_floors", <input className={cls("total_floors")} inputMode="numeric" value={String(form.total_floors || "")} onChange={set("total_floors")} disabled={!editable} />)}
                {form.property_type !== "land" && fieldBox("renovation", (
                  <select className={cls("renovation")} value={String(form.renovation || "")} onChange={set("renovation")} disabled={!editable}>
                    <option value="">—</option>
                    {RENOVATIONS.map((r) => <option key={r} value={r}>{RENOVATION_LABELS[r][locale]}</option>)}
                  </select>
                ))}
                {fieldBox("contact_phone", <input className={cls("contact_phone")} value={String(form.contact_phone || "")} onChange={set("contact_phone")} disabled={!editable} />)}
                <div className="sm:col-span-2">{fieldBox("address", <input className={cls("address")} value={String(form.address || "")} onChange={set("address")} disabled={!editable} />)}</div>
                <div className="sm:col-span-2">{fieldBox("description", <textarea rows={4} className={cls("description")} value={String(form.description || "")} onChange={set("description")} disabled={!editable} />)}</div>
              </div>

              <div className="space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-[11px] font-bold text-slate-600 flex items-center gap-1">
                    <MapPin className="h-3.5 w-3.5" />{FIELD_LABELS.location[locale]}
                    {point ? <span className="font-mono text-slate-500">{point.lat.toFixed(5)}, {point.lng.toFixed(5)}</span> : <span className="text-amber-700">{t("belgilanmagan — xaritani bosing", "не задана — нажмите на карту")}</span>}
                  </p>
                  <div className="flex gap-1.5">
                    {userPoint && editable && (
                      <button onClick={() => setPoint({ lat: userPoint.lat, lng: userPoint.lng })} className="rounded-xl border border-slate-200 px-2.5 py-1 text-[11px] font-bold">
                        {t("Foydalanuvchi yuborgan nuqta", "Точка от пользователя")}
                      </button>
                    )}
                    {point && editable && (
                      <button onClick={() => setPoint(null)} className="rounded-xl border border-slate-200 px-2.5 py-1 text-[11px] font-bold">{t("Tozalash", "Очистить")}</button>
                    )}
                  </div>
                </div>
                <div className={`rounded-2xl overflow-hidden border border-slate-200 ${editable ? "" : "pointer-events-none opacity-80"}`}>
                  <AdminLocationPicker
                    lat={point?.lat ?? userPoint?.lat ?? ANGREN_CENTRE.lat}
                    lng={point?.lng ?? userPoint?.lng ?? ANGREN_CENTRE.lng}
                    onChangeCoordinates={(c) => setPoint({ lat: c.lat, lng: c.lng })}
                    polygonCoords={polygon}
                    onChangePolygon={setPolygon}
                    isLandOrYard={form.property_type === "house_yard" || form.property_type === "land"}
                  />
                </div>
              </div>
            </div>

            <div className="space-y-2">
              <p className="text-xs font-black text-slate-700 flex items-center gap-1"><ImageIcon className="h-3.5 w-3.5" />{t("Rasmlar va kadrlar (belgilanganlari e’longa o‘tadi)", "Фото и кадры (отмеченные попадут в объявление)")}</p>
              {(data.media || []).length === 0 && <p className="text-xs text-slate-500">—</p>}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                {(data.media || []).map((m: any) => (
                  <div key={m.id} className={`rounded-xl border p-1.5 space-y-1 ${m.removed ? "opacity-50 border-dashed" : m.selected ? "border-[#167d4f]" : "border-slate-200"}`}>
                    <div className="aspect-square rounded-lg overflow-hidden bg-slate-100 flex items-center justify-center text-slate-400">
                      {m.thumb_url ? <img src={m.thumb_url} alt="" className="h-full w-full object-cover" loading="lazy" /> : <Film className="h-6 w-6" />}
                    </div>
                    <p className="text-[10px] text-slate-500 truncate">
                      {m.kind === "video" ? `🎬 ${m.duration_sec ? `${Math.round(m.duration_sec)}s` : ""} ${m.size_bytes ? `${(m.size_bytes / 1048576).toFixed(1)} MB` : ""}`
                        : m.kind === "frame" ? `${t("kadr", "кадр")} ${m.frame_time_sec ?? ""}s · ${m.quality_score ?? ""}` : t("foto", "фото")}
                    </p>
                    {m.kind !== "video" && editable && (
                      <div className="flex gap-1">
                        {!m.removed && (
                          <button onClick={() => media(m.id, { selected: !m.selected })} disabled={busy} className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg border px-1 py-0.5 text-[10px] font-bold">
                            {m.selected ? <CheckSquare className="h-3 w-3 text-[#167d4f]" /> : <Square className="h-3 w-3" />}{t("E’longa", "В объявл.")}
                          </button>
                        )}
                        <button onClick={() => media(m.id, { removed: !m.removed })} disabled={busy} className="inline-flex items-center justify-center rounded-lg border px-1.5 py-0.5 text-[10px]" title={m.removed ? t("Qaytarish", "Вернуть") : t("O‘chirish", "Убрать")}>
                          {m.removed ? <Undo2 className="h-3 w-3" /> : <Trash2 className="h-3 w-3 text-rose-600" />}
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>

            {(draft?.transcript || draft?.source_text) && (
              <details className="rounded-2xl bg-slate-50 p-3 text-xs">
                <summary className="cursor-pointer font-black text-slate-700 flex items-center gap-1"><FileText className="h-3.5 w-3.5" />{t("AI ajratgan matn", "Текст, извлечённый ИИ")}</summary>
                {draft.source_text && <p className="mt-2 whitespace-pre-wrap"><b>{t("Matn", "Текст")}:</b> {draft.source_text}</p>}
                {draft.transcript && <p className="mt-2 whitespace-pre-wrap"><b>{t("Video nutqi", "Речь в видео")}:</b> {draft.transcript}</p>}
                <p className="mt-2 text-slate-500">{draft.extractor} {draft.transcriber ? `· ${draft.transcriber}` : ""}</p>
              </details>
            )}

            {reviewable && (
              <div className="rounded-2xl border border-slate-200 p-3 space-y-2">
                <p className="text-xs font-bold text-slate-600">{t("Instagram post matnini shu yerga qo‘yib, qayta tahlil qilish mumkin", "Можно вставить подпись поста Instagram и проанализировать её")}</p>
                <textarea rows={3} className={`${input} border-slate-200`} value={pasted} onChange={(e) => setPasted(e.target.value)} />
                <button
                  disabled={busy || pasted.trim().length < 3}
                  onClick={async () => {
                    if (await action({ action: "analyze_text", text: pasted }, t("Matn tahlil qilindi.", "Текст проанализирован."))) setPasted("");
                  }}
                  className="rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-bold disabled:opacity-50"
                >
                  {t("Matnni tahlil qilish", "Анализировать текст")}
                </button>
              </div>
            )}

            {job.status === "converted" && data.property && (
              <Link href={`/admin/properties/${data.property.id}`} className="inline-flex items-center gap-1 text-sm font-bold text-[#167d4f]">
                {t("Obyektni tahrirlash va chop etish", "Редактировать и опубликовать объект")} ({data.property.status}) <ExternalLink className="h-4 w-4" />
              </Link>
            )}

            <div className="flex flex-wrap gap-2 border-t pt-3">
              {editable && (
                <button data-testid="aiimp-save" disabled={busy} onClick={save} className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl bg-slate-900 text-white text-xs font-bold disabled:opacity-50">
                  <Save className="h-4 w-4" />{t("Saqlash", "Сохранить")}
                </button>
              )}
              {reviewable && (
                <button data-testid="aiimp-convert" disabled={busy} onClick={convert} className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl bg-[#167d4f] text-white text-xs font-bold disabled:opacity-50">
                  <ArrowRightCircle className="h-4 w-4" />{t("E’lonlar tizimiga o‘tkazish (qoralama)", "Передать в объявления (черновик)")}
                </button>
              )}
              {reviewable && (
                <button disabled={busy} onClick={() => action({ action: "reanalyze" }, t("Qayta tahlilga yuborildi.", "Отправлено на повторный анализ."))} className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl border border-slate-200 text-xs font-bold disabled:opacity-50">
                  <RotateCcw className="h-4 w-4" />{t("Qayta tahlil", "Повторный анализ")}
                </button>
              )}
              {job?.status === "rejected" && (
                <button data-testid="aiimp-delete" disabled={busy} onClick={remove} className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold disabled:opacity-50">
                  <Trash2 className="h-4 w-4" />{t("O‘chirish", "Удалить")}
                </button>
              )}
              {editable && (
                <button disabled={busy} onClick={reject} className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-2xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-bold disabled:opacity-50">
                  <Ban className="h-4 w-4" />{t("Rad etish", "Отклонить")}
                </button>
              )}
            </div>

            <details className="text-[11px] text-slate-500">
              <summary className="cursor-pointer font-black text-slate-700">{t("Jurnal", "Журнал")}</summary>
              {(data.logs || []).map((l: any) => (
                <p key={l.id} className={l.level === "error" ? "text-rose-700" : l.level === "warn" ? "text-amber-700" : ""}>
                  {formatDate(l.created_at, locale)} · {l.actor} · <b>{l.event}</b> {l.message ? `· ${l.message}` : ""}
                </p>
              ))}
            </details>
          </>
        )}
      </div>
    </div>
  );
}
