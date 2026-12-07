"use client";

import React, { useMemo, useState } from "react";
import { Pencil, Plus, Power, Save, TicketPercent, Trash2 } from "lucide-react";
import { formatDate, formatSum, type Locale } from "@/lib/monetization/client";
import {
  Dialog, Empty, Field, Loading, MoneyInput, Notice, Panel, Toggle, adminApi, btnDanger, btnPrimary, btnSecondary, inputCls,
  toLocalInput, useAdminData, useNotice, useT,
} from "./shared";

/**
 * «Промокод»: promo codes for listing applications. Validation, limits and the discount
 * are computed only in the database (mon_price_listing_v2) while the application is
 * created; the promo row is locked, so parallel use cannot exceed a limit.
 */

interface Promo {
  id: string;
  code: string;
  discount_type: "percent" | "fixed" | "fixed_amount" | "free";
  discount_value: number;
  services: string[];
  sticker_types: string[] | null;
  min_order_uzs: number;
  max_discount_uzs: number | null;
  max_uses: number | null;
  per_account_limit: number;
  starts_at: string | null;
  ends_at: string | null;
  is_active: boolean;
  note: string | null;
  uses_consumed: number;
  uses_reserved: number;
  discount_given_uzs: number;
}

type Form = {
  code: string;
  discount_type: "percent" | "fixed" | "free";
  discount_value: string;
  listing: boolean;
  sticker: boolean;
  sticker_types: string[];
  min_order_uzs: string;
  max_discount_uzs: string;
  max_uses: string;
  per_account_limit: string;
  starts_at: string;
  ends_at: string;
  is_active: boolean;
  note: string;
};

const EMPTY: Form = {
  code: "", discount_type: "percent", discount_value: "10", listing: true, sticker: true, sticker_types: [],
  min_order_uzs: "", max_discount_uzs: "", max_uses: "", per_account_limit: "1", starts_at: "", ends_at: "", is_active: true, note: "",
};

function toForm(p: Promo): Form {
  return {
    code: p.code,
    discount_type: p.discount_type === "fixed_amount" ? "fixed" : p.discount_type,
    discount_value: String(p.discount_value),
    listing: p.services.includes("listing"),
    sticker: p.services.includes("sticker"),
    sticker_types: p.sticker_types || [],
    min_order_uzs: p.min_order_uzs ? String(p.min_order_uzs) : "",
    max_discount_uzs: p.max_discount_uzs ? String(p.max_discount_uzs) : "",
    max_uses: p.max_uses ? String(p.max_uses) : "",
    per_account_limit: String(p.per_account_limit || 1),
    starts_at: toLocalInput(p.starts_at),
    ends_at: toLocalInput(p.ends_at),
    is_active: p.is_active,
    note: p.note || "",
  };
}

function toBody(f: Form) {
  return {
    code: f.code.trim().toUpperCase(),
    discount_type: f.discount_type,
    discount_value: f.discount_type === "free" ? 100 : Number(f.discount_value),
    services: [f.listing && "listing", f.sticker && "sticker"].filter(Boolean),
    sticker_types: f.sticker ? f.sticker_types : [],
    min_order_uzs: f.min_order_uzs ? Number(f.min_order_uzs) : 0,
    max_discount_uzs: f.max_discount_uzs ? Number(f.max_discount_uzs) : null,
    max_uses: f.max_uses ? Number(f.max_uses) : null,
    per_account_limit: f.per_account_limit ? Number(f.per_account_limit) : 1,
    starts_at: f.starts_at ? new Date(f.starts_at).toISOString() : null,
    ends_at: f.ends_at ? new Date(f.ends_at).toISOString() : null,
    is_active: f.is_active,
    note: f.note.trim() || null,
  };
}

export function PromoSection({ locale }: { locale: Locale }) {
  const t = useT(locale);
  const promos = useAdminData<Promo[]>("promo-codes", locale);
  const stickers = useAdminData<Array<{ code: string; label_uz: string; label_ru: string; is_active: boolean }>>("sticker-types", locale);
  const { notice, show, clear } = useNotice();
  const [editing, setEditing] = useState<{ id: string | null; form: Form } | null>(null);
  const [busy, setBusy] = useState(false);
  const [filter, setFilter] = useState<"all" | "active" | "inactive">("all");

  const now = Date.now();
  const stateOf = (p: Promo) => {
    if (!p.is_active) return { key: "off", label: t("O‘chiq", "Выключен"), cls: "bg-slate-100 text-slate-500" };
    if (p.ends_at && Date.parse(p.ends_at) <= now) return { key: "expired", label: t("Muddati tugagan", "Истёк"), cls: "bg-amber-50 text-amber-700" };
    if (p.starts_at && Date.parse(p.starts_at) > now) return { key: "later", label: t("Hali boshlanmagan", "Ещё не начался"), cls: "bg-sky-50 text-sky-700" };
    if (p.max_uses && p.uses_consumed + p.uses_reserved >= p.max_uses) return { key: "limit", label: t("Limit tugagan", "Лимит исчерпан"), cls: "bg-amber-50 text-amber-700" };
    return { key: "on", label: t("Faol", "Активен"), cls: "bg-emerald-50 text-emerald-700" };
  };
  const list = useMemo(
    () => (promos.data || []).filter((p) => (filter === "all" ? true : filter === "active" ? p.is_active : !p.is_active)),
    [promos.data, filter]
  );

  const discountText = (p: Promo) =>
    p.discount_type === "free"
      ? t("Bepul", "Бесплатно")
      : p.discount_type === "percent"
        ? `−${p.discount_value}%`
        : `−${formatSum(p.discount_value, locale)}`;
  const servicesText = (p: Promo) =>
    [p.services.includes("listing") && t("e’lon", "объявление"), p.services.includes("sticker") && (p.sticker_types?.length ? `${t("stiker", "стикер")}: ${p.sticker_types.join(", ")}` : t("stikerlar", "стикеры"))]
      .filter(Boolean)
      .join(" + ");

  async function submit() {
    if (!editing) return;
    const f = editing.form;
    if (!/^[A-Z0-9_-]{3,32}$/.test(f.code.trim().toUpperCase())) return show(false, t("Kod: 3–32 belgi, lotin harf, raqam, - va _", "Код: 3–32 символа, латиница, цифры, - и _"));
    if (!f.listing && !f.sticker) return show(false, t("Kamida bitta xizmatni tanlang", "Выберите хотя бы одну услугу"));
    if (f.discount_type === "percent" && !(Number(f.discount_value) >= 1 && Number(f.discount_value) <= 99)) return show(false, t("Foiz 1–99", "Процент 1–99"));
    if (f.discount_type === "fixed" && !(Number(f.discount_value) >= 1)) return show(false, t("Chegirma summasini kiriting", "Укажите сумму скидки"));
    if (f.starts_at && f.ends_at && Date.parse(f.ends_at) <= Date.parse(f.starts_at)) return show(false, t("Tugash sanasi boshlanishdan keyin bo‘lsin", "Окончание должно быть после начала"));
    setBusy(true);
    clear();
    const body = toBody(f);
    const r = editing.id
      ? await adminApi(`promo-codes/${editing.id}`, { method: "PATCH", body: JSON.stringify(body) }, locale)
      : await adminApi("promo-codes", { method: "POST", body: JSON.stringify(body) }, locale);
    setBusy(false);
    if (!r.ok) return show(false, r.message || "error");
    show(true, editing.id ? t("Promokod yangilandi", "Промокод обновлён") : t("Promokod yaratildi", "Промокод создан"));
    setEditing(null);
    promos.reload();
  }

  async function toggle(p: Promo) {
    clear();
    const r = await adminApi(`promo-codes/${p.id}`, { method: "PATCH", body: JSON.stringify({ is_active: !p.is_active }) }, locale);
    show(r.ok, r.ok ? (p.is_active ? t(`${p.code} o‘chirildi`, `${p.code} выключен`) : t(`${p.code} yoqildi`, `${p.code} включён`)) : r.message || "error");
    promos.reload();
  }

  async function remove(p: Promo) {
    if (!window.confirm(t(`${p.code} o‘chirilsinmi? Ishlatilgan kodni o‘chirib bo‘lmaydi — uni nofaol qiling.`, `Удалить ${p.code}? Использованный код удалить нельзя — выключите его.`))) return;
    clear();
    const r = await adminApi(`promo-codes/${p.id}`, { method: "DELETE" }, locale);
    show(r.ok, r.ok ? t("O‘chirildi", "Удалено") : r.message || "error");
    promos.reload();
  }

  if (!promos.data) return promos.error ? <Notice notice={{ ok: false, text: promos.error }} /> : <Loading />;
  const f = editing?.form;
  const setF = (patch: Partial<Form>) => editing && setEditing({ ...editing, form: { ...editing.form, ...patch } });

  return (
    <div className="space-y-4" data-testid="mon-promo">
      <Notice notice={notice} onClose={clear} />
      <Panel
        icon={TicketPercent}
        title={t("Promokodlar", "Промокоды")}
        subtitle={t(
          "Mijoz e’lon formasida kodni kiritadi; chegirma serverda tekshiriladi. Bitta arizaga bitta kod.",
          "Клиент вводит код в форме объявления; скидка проверяется на сервере. Один код на заявку."
        )}
        actions={
          <>
            <div className="flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-bold">
              {(["all", "active", "inactive"] as const).map((k) => (
                <button key={k} type="button" onClick={() => setFilter(k)} aria-pressed={filter === k}
                  className={`rounded-lg px-2.5 py-1 ${filter === k ? "bg-white text-[#167d4f] shadow-xs" : "text-slate-500"}`}>
                  {k === "all" ? t("Hammasi", "Все") : k === "active" ? t("Faol", "Активные") : t("O‘chiq", "Выключенные")}
                </button>
              ))}
            </div>
            <button type="button" data-testid="promo-new" className={btnPrimary} onClick={() => { clear(); setEditing({ id: null, form: EMPTY }); }}>
              <Plus className="h-4 w-4" /> {t("Yangi promokod", "Новый промокод")}
            </button>
          </>
        }
      >
        {list.length === 0 ? (
          <Empty>{t("Promokod yo‘q", "Промокодов нет")}</Empty>
        ) : (
          <ul className="mon-stagger grid gap-3 lg:grid-cols-2">
            {list.map((p) => {
              const st = stateOf(p);
              const used = p.uses_consumed + p.uses_reserved;
              return (
                <li key={p.id} data-testid={`promo-${p.code}`} className="flex min-w-0 flex-col rounded-2xl border border-slate-200 bg-white p-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <span className="truncate rounded-lg bg-slate-900 px-2 py-1 font-mono text-xs font-black tracking-wider text-white">{p.code}</span>
                      <span className="text-sm font-black text-[#167d4f]">{discountText(p)}</span>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${st.cls}`}>{st.label}</span>
                  </div>
                  <dl className="mt-2.5 grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px] text-slate-500">
                    <div className="col-span-2"><dt className="inline">{t("Xizmat", "Услуги")}: </dt><dd className="inline font-semibold text-slate-700">{servicesText(p)}</dd></div>
                    <div><dt className="inline">{t("Ishlatilgan", "Использовано")}: </dt><dd className="inline font-semibold text-slate-700">{used}{p.max_uses ? ` / ${p.max_uses}` : ""}{p.uses_reserved ? ` (${p.uses_reserved} ${t("band", "в резерве")})` : ""}</dd></div>
                    <div><dt className="inline">{t("1 kishiga", "На 1 клиента")}: </dt><dd className="inline font-semibold text-slate-700">{p.per_account_limit}</dd></div>
                    <div><dt className="inline">{t("Min. buyurtma", "Мин. заказ")}: </dt><dd className="inline font-semibold text-slate-700">{p.min_order_uzs ? formatSum(p.min_order_uzs, locale) : "—"}</dd></div>
                    <div><dt className="inline">{t("Maks. chegirma", "Макс. скидка")}: </dt><dd className="inline font-semibold text-slate-700">{p.max_discount_uzs ? formatSum(p.max_discount_uzs, locale) : "—"}</dd></div>
                    <div className="col-span-2"><dt className="inline">{t("Amal qiladi", "Действует")}: </dt><dd className="inline font-semibold text-slate-700">{p.starts_at ? formatDate(p.starts_at, locale) : "∞"} → {p.ends_at ? formatDate(p.ends_at, locale) : "∞"}</dd></div>
                    <div className="col-span-2"><dt className="inline">{t("Berilgan chegirma", "Выдано скидок")}: </dt><dd className="inline font-semibold text-slate-700">{formatSum(p.discount_given_uzs, locale)}</dd></div>
                    {p.note && <div className="col-span-2 break-words text-slate-600">{p.note}</div>}
                  </dl>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" className={btnSecondary} onClick={() => { clear(); setEditing({ id: p.id, form: toForm(p) }); }}>
                      <Pencil className="h-3.5 w-3.5" /> {t("Tahrirlash", "Изменить")}
                    </button>
                    <button type="button" className={btnSecondary} onClick={() => toggle(p)} data-testid={`promo-${p.code}-toggle`}>
                      <Power className="h-3.5 w-3.5" /> {p.is_active ? t("O‘chirish", "Выключить") : t("Yoqish", "Включить")}
                    </button>
                    {used === 0 && (
                      <button type="button" className={btnDanger} onClick={() => remove(p)}>
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </Panel>

      <Dialog open={Boolean(editing)} title={editing?.id ? t("Promokodni tahrirlash", "Изменить промокод") : t("Yangi promokod", "Новый промокод")} onClose={() => setEditing(null)}>
        {f && (
          <div className="space-y-3" data-testid="promo-form">
            <Field label={t("Kod", "Код")} hint={t("Ishlatilgan kodning nomini o‘zgartirib bo‘lmaydi.", "Использованный код переименовать нельзя.")}>
              <input data-testid="promo-code" className={`${inputCls} font-mono uppercase`} maxLength={32} value={f.code} onChange={(e) => setF({ code: e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, "") })} placeholder="YANGI10" />
            </Field>
            <div className="grid grid-cols-3 gap-1.5 rounded-xl border border-slate-200 bg-slate-50 p-1 text-xs font-bold">
              {(["percent", "fixed", "free"] as const).map((k) => (
                <button key={k} type="button" aria-pressed={f.discount_type === k} onClick={() => setF({ discount_type: k })}
                  className={`rounded-lg px-2 py-1.5 ${f.discount_type === k ? "bg-white text-[#167d4f] shadow-xs" : "text-slate-500"}`}>
                  {k === "percent" ? t("Foiz %", "Процент %") : k === "fixed" ? t("Summa", "Сумма") : t("Bepul ariza", "Бесплатно")}
                </button>
              ))}
            </div>
            {f.discount_type === "percent" && (
              <Field label={t("Chegirma, %", "Скидка, %")}>
                <input data-testid="promo-value" type="number" min={1} max={99} className={inputCls} value={f.discount_value} onChange={(e) => setF({ discount_value: e.target.value })} />
              </Field>
            )}
            {f.discount_type === "fixed" && (
              <Field label={t("Chegirma summasi", "Сумма скидки")}>
                <MoneyInput testId="promo-value" value={f.discount_value} onChange={(v) => setF({ discount_value: v })} />
              </Field>
            )}
            {f.discount_type === "free" && (
              <p className="rounded-xl bg-emerald-50 p-2.5 text-[11px] text-emerald-800">
                {t("Tanlangan xizmatlar 0 so‘m bo‘ladi. Hammasi bepul bo‘lsa, ariza to‘lovsiz moderatsiyaga o‘tadi.", "Выбранные услуги будут за 0 сум. Если всё бесплатно, заявка уйдёт на модерацию без оплаты.")}
              </p>
            )}
            <div>
              <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">{t("Qaysi xizmatga", "К каким услугам")}</span>
              <div className="grid grid-cols-2 gap-2">
                <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold">
                  <input type="checkbox" className="h-4 w-4 accent-[#167d4f]" checked={f.listing} onChange={(e) => setF({ listing: e.target.checked })} /> {t("E’lon narxi", "Цена объявления")}
                </label>
                <label className="flex items-center gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-semibold">
                  <input type="checkbox" className="h-4 w-4 accent-[#167d4f]" checked={f.sticker} onChange={(e) => setF({ sticker: e.target.checked })} /> {t("Stikerlar", "Стикеры")}
                </label>
              </div>
            </div>
            {f.sticker && (stickers.data?.length || 0) > 0 && (
              <div>
                <span className="mb-1 block text-[11px] font-bold uppercase tracking-wide text-slate-500">{t("Faqat shu stikerlarga (bo‘sh = hammasiga)", "Только к этим стикерам (пусто = ко всем)")}</span>
                <div className="flex flex-wrap gap-1.5">
                  {stickers.data!.map((s) => {
                    const on = f.sticker_types.includes(s.code);
                    return (
                      <button key={s.code} type="button" aria-pressed={on}
                        onClick={() => setF({ sticker_types: on ? f.sticker_types.filter((c) => c !== s.code) : [...f.sticker_types, s.code] })}
                        className={`rounded-lg border px-2 py-1 text-[11px] font-bold ${on ? "border-[#167d4f] bg-[#eaf5f0] text-[#167d4f]" : "border-slate-200 text-slate-600"} ${s.is_active ? "" : "opacity-50"}`}>
                        {locale === "uz" ? s.label_uz : s.label_ru}
                      </button>
                    );
                  })}
                </div>
              </div>
            )}
            <div className="grid grid-cols-2 gap-2.5">
              <Field label={t("Jami limit", "Лимит всего")} hint={t("bo‘sh = cheksiz", "пусто = без лимита")}>
                <input type="number" min={1} className={inputCls} value={f.max_uses} onChange={(e) => setF({ max_uses: e.target.value })} />
              </Field>
              <Field label={t("1 foydalanuvchiga", "На 1 пользователя")}>
                <input type="number" min={1} className={inputCls} value={f.per_account_limit} onChange={(e) => setF({ per_account_limit: e.target.value })} />
              </Field>
              <Field label={t("Min. buyurtma", "Мин. заказ")}>
                <MoneyInput value={f.min_order_uzs} onChange={(v) => setF({ min_order_uzs: v })} placeholder="0" />
              </Field>
              <Field label={t("Maks. chegirma", "Макс. скидка")}>
                <MoneyInput value={f.max_discount_uzs} onChange={(v) => setF({ max_discount_uzs: v })} placeholder="—" />
              </Field>
              <Field label={t("Boshlanish", "Начало")}>
                <input type="datetime-local" className={inputCls} value={f.starts_at} onChange={(e) => setF({ starts_at: e.target.value })} />
              </Field>
              <Field label={t("Tugash", "Окончание")}>
                <input type="datetime-local" className={inputCls} value={f.ends_at} onChange={(e) => setF({ ends_at: e.target.value })} />
              </Field>
            </div>
            <Field label={t("Izoh (faqat admin uchun)", "Заметка (только для админа)")}>
              <input className={inputCls} maxLength={300} value={f.note} onChange={(e) => setF({ note: e.target.value })} />
            </Field>
            <Toggle checked={f.is_active} onChange={(v) => setF({ is_active: v })} label={t("Faol", "Активен")} />
            <div className="flex flex-col-reverse gap-2 pt-1 sm:flex-row sm:justify-end">
              <button type="button" className={btnSecondary} onClick={() => setEditing(null)}>{t("Bekor qilish", "Отмена")}</button>
              <button type="button" data-testid="promo-save" className={btnPrimary} disabled={busy} onClick={submit}>
                <Save className="h-4 w-4" /> {t("Saqlash", "Сохранить")}
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}
