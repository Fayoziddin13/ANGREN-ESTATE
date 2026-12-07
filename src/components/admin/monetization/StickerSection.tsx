"use client";

import React, { useMemo, useState } from "react";
import { AlertTriangle, ArrowDown, ArrowUp, Eye, Plus, Save, Sparkles, Tag, Trash2 } from "lucide-react";
import { formatSum, type Locale } from "@/lib/monetization/client";
import { Empty, Field, Loading, MoneyInput, Notice, Panel, Toggle, adminApi, btnDanger, btnPrimary, btnSecondary, inputCls, looksNotUzbek, looksUntranslatedRu, useAdminData, useNotice, useT } from "./shared";

/**
 * «Стикер»: the sticker catalog. Every ACTIVE sticker appears automatically in the listing
 * form on the website, mobile and Telegram Mini App (all read /api/monetization/config);
 * several can be chosen for one listing. Stickers are never deleted (orders keep their
 * history): an inactive sticker disappears from new applications only.
 */

interface Sticker {
  code: string;
  label_uz: string;
  label_ru: string;
  description_uz: string | null;
  description_ru: string | null;
  price_uzs: number;
  is_active: boolean;
  sort_order: number;
}

type Draft = { label_uz: string; label_ru: string; description_uz: string; description_ru: string; price_uzs: string; is_active: boolean };

const EMPTY_NEW = { code: "", label_uz: "", label_ru: "", description_uz: "", description_ru: "", price_uzs: "5000", is_active: true };

export function StickerSection({ locale }: { locale: Locale }) {
  const t = useT(locale);
  const { data, error, reload } = useAdminData<Sticker[]>("sticker-types", locale);
  const { notice, show, clear } = useNotice();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [fresh, setFresh] = useState(EMPTY_NEW);

  const list = useMemo(() => [...(data || [])].sort((a, b) => a.sort_order - b.sort_order || a.code.localeCompare(b.code)), [data]);
  const draftOf = (s: Sticker): Draft =>
    drafts[s.code] ?? {
      label_uz: s.label_uz,
      label_ru: s.label_ru,
      description_uz: s.description_uz || "",
      description_ru: s.description_ru || "",
      price_uzs: String(s.price_uzs),
      is_active: s.is_active,
    };
  const setDraft = (code: string, d: Draft) => setDrafts((x) => ({ ...x, [code]: d }));

  async function saveRow(s: Sticker, d: Draft, sortOrder = s.sort_order, quiet = false) {
    const r = await adminApi(
      "sticker-types",
      {
        method: "POST",
        body: JSON.stringify({
          code: s.code,
          label_uz: d.label_uz,
          label_ru: d.label_ru,
          description_uz: d.description_uz,
          description_ru: d.description_ru,
          price_uzs: Number(d.price_uzs || 0),
          is_active: d.is_active,
          sort_order: sortOrder,
        }),
      },
      locale
    );
    if (!quiet) show(r.ok, r.ok ? t(`«${d.label_uz}» saqlandi`, `«${d.label_ru}» сохранён`) : r.message || "error");
    return r.ok;
  }

  async function save(s: Sticker) {
    setBusy(s.code);
    clear();
    if (await saveRow(s, draftOf(s))) {
      setDrafts((x) => {
        const n = { ...x };
        delete n[s.code];
        return n;
      });
      await reload();
    }
    setBusy(null);
  }

  /** Delete a sticker nobody ordered; a used one is refused by the server (keep it, switch it off). */
  async function remove(s: Sticker) {
    clear();
    const name = (locale === "uz" ? s.label_uz : s.label_ru) || s.code;
    if (!window.confirm(t(`«${name}» stikeri butunlay o‘chirilsinmi? Buyurtma qilingan stikerni o‘chirib bo‘lmaydi — uni nofaol qiling.`,
                          `Удалить стикер «${name}» навсегда? Стикер, который уже заказывали, удалить нельзя — сделайте его неактивным.`))) return;
    setBusy(s.code);
    const r = await adminApi(`sticker-types/${encodeURIComponent(s.code)}`, { method: "DELETE" }, locale);
    show(r.ok, r.ok ? t(`«${name}» o‘chirildi`, `«${name}» удалён`) : r.message || "error");
    if (r.ok) {
      setDrafts((x) => { const n = { ...x }; delete n[s.code]; return n; });
      await reload();
    }
    setBusy(null);
  }

  // Moving one step re-numbers the whole list (10, 20, 30…) so the order is always unambiguous.
  async function move(index: number, dir: -1 | 1) {
    const target = index + dir;
    if (target < 0 || target >= list.length) return;
    const next = [...list];
    [next[index], next[target]] = [next[target], next[index]];
    setBusy("order");
    clear();
    let ok = true;
    for (let i = 0; i < next.length; i++) {
      const s = next[i];
      const wanted = (i + 1) * 10;
      if (s.sort_order === wanted) continue;
      const base: Draft = { label_uz: s.label_uz, label_ru: s.label_ru, description_uz: s.description_uz || "", description_ru: s.description_ru || "", price_uzs: String(s.price_uzs), is_active: s.is_active };
      ok = (await saveRow(s, base, wanted, true)) && ok;
    }
    show(ok, ok ? t("Tartib saqlandi", "Порядок сохранён") : t("Tartibni saqlab bo‘lmadi", "Не удалось сохранить порядок"));
    await reload();
    setBusy(null);
  }

  async function create() {
    const code = fresh.code.trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{1,31}$/.test(code)) return show(false, t("Kod: lotin kichik harf, raqam va «_», 2–32 belgi", "Код: латиница, цифры и «_», 2–32 символа"));
    if (list.some((s) => s.code === code)) return show(false, t("Bunday kodli stiker bor", "Стикер с таким кодом уже есть"));
    if (!fresh.label_uz.trim() || !fresh.label_ru.trim()) return show(false, t("Nomini ikkala tilda yozing", "Укажите название на двух языках"));
    setBusy("new");
    clear();
    const r = await adminApi(
      "sticker-types",
      {
        method: "POST",
        body: JSON.stringify({ ...fresh, code, price_uzs: Number(fresh.price_uzs || 0), sort_order: (list.length + 1) * 10 }),
      },
      locale
    );
    setBusy(null);
    show(r.ok, r.ok ? t("Yangi stiker qo‘shildi — formada darhol ko‘rinadi", "Стикер добавлен — сразу появится в форме") : r.message || "error");
    if (r.ok) {
      setFresh(EMPTY_NEW);
      reload();
    }
  }

  if (!data) return error ? <Notice notice={{ ok: false, text: error }} /> : <Loading />;
  const active = list.filter((s) => s.is_active);

  return (
    <div className="space-y-4" data-testid="mon-stickers">
      <Notice notice={notice} onClose={clear} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(280px,340px)] items-start">
        <Panel
          icon={Sparkles}
          title={t("Stikerlar katalogi", "Каталог стикеров")}
          subtitle={t(
            "Narx bir martalik. Faol stikerlar e’lon formasida shu tartibda chiqadi; bir e’longa bir nechtasini tanlash mumkin.",
            "Цена разовая. Активные стикеры показываются в форме в этом порядке; к объявлению можно выбрать несколько."
          )}
        >
          {list.length === 0 ? (
            <Empty>{t("Stiker hali yo‘q", "Стикеров пока нет")}</Empty>
          ) : (
            <ol className="mon-stagger space-y-3">
              {list.map((s, i) => {
                const d = draftOf(s);
                const dirty = Boolean(drafts[s.code]);
                return (
                  <li key={s.code} data-testid={`sticker-${s.code}`} className={`rounded-2xl border p-3.5 transition-[border-color,box-shadow] duration-200 hover:shadow-sm ${d.is_active ? "border-slate-200 bg-white" : "border-dashed border-slate-200 bg-slate-50/70"}`}>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-2">
                        <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-[11px] font-black text-slate-500">{i + 1}</span>
                        <span className="inline-flex min-w-0 items-center gap-1 truncate rounded-lg bg-[#eaf5f0] px-2 py-1 text-xs font-black text-[#167d4f]"><Tag className="h-3 w-3 shrink-0" aria-hidden />{(locale === "uz" ? d.label_uz : d.label_ru) || s.code}</span>
                        <code className="truncate text-[11px] text-slate-400">{s.code}</code>
                      </div>
                      <div className="flex items-center gap-1">
                        <button type="button" aria-label={t("Yuqoriga", "Выше")} className={`${btnSecondary} px-2`} disabled={i === 0 || busy !== null} onClick={() => move(i, -1)}>
                          <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                        <button type="button" aria-label={t("Pastga", "Ниже")} className={`${btnSecondary} px-2`} disabled={i === list.length - 1 || busy !== null} onClick={() => move(i, 1)}>
                          <ArrowDown className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                    <div className="mt-3 grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                      <Field
                        label={t("Nomi (UZ)", "Название (UZ)")}
                        hint={looksNotUzbek(d.label_uz) ? (
                          <span className="inline-flex items-center gap-1 text-amber-700" data-testid={`sticker-${s.code}-uz-hint`}>
                            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                            {t("O‘zbekcha nomda ruscha so‘z bor (o‘zbek lotin yozuvida yozing)", "В узбекском названии русское слово (напишите по-узбекски латиницей)")}
                          </span>
                        ) : undefined}
                      >
                        <input className={`${inputCls} ${looksNotUzbek(d.label_uz) ? "border-amber-300" : ""}`} maxLength={60} value={d.label_uz} onChange={(e) => setDraft(s.code, { ...d, label_uz: e.target.value })} />
                      </Field>
                      <Field
                        label={t("Nomi (RU)", "Название (RU)")}
                        hint={looksUntranslatedRu(d.label_ru, d.label_uz) ? (
                          <span className="inline-flex items-center gap-1 text-amber-700" data-testid={`sticker-${s.code}-ru-hint`}>
                            <AlertTriangle className="h-3 w-3 shrink-0" aria-hidden />
                            {t("Ruscha nom tarjima qilinmagan (kirill harflarida yozing)", "Название на русском не переведено (напишите кириллицей)")}
                          </span>
                        ) : undefined}
                      >
                        <input className={`${inputCls} ${looksUntranslatedRu(d.label_ru, d.label_uz) ? "border-amber-300" : ""}`} maxLength={60} value={d.label_ru} onChange={(e) => setDraft(s.code, { ...d, label_ru: e.target.value })} />
                      </Field>
                      <Field label={t("Narx", "Цена")}>
                        <MoneyInput testId={`sticker-${s.code}-price`} value={d.price_uzs} onChange={(v) => setDraft(s.code, { ...d, price_uzs: v })} />
                      </Field>
                      <div className="flex items-end">
                        <label className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-slate-200 px-3 py-2 text-sm font-bold text-slate-700">
                          {d.is_active ? t("Faol", "Активен") : t("Nofaol", "Неактивен")}
                          <input type="checkbox" className="h-4 w-4 accent-[#167d4f]" checked={d.is_active} onChange={(e) => setDraft(s.code, { ...d, is_active: e.target.checked })} />
                        </label>
                      </div>
                      <Field className="sm:col-span-2" label={t("Tavsif (UZ)", "Описание (UZ)")}>
                        <input className={inputCls} maxLength={300} value={d.description_uz} onChange={(e) => setDraft(s.code, { ...d, description_uz: e.target.value })} />
                      </Field>
                      <Field className="sm:col-span-2" label={t("Tavsif (RU)", "Описание (RU)")}>
                        <input className={inputCls} maxLength={300} value={d.description_ru} onChange={(e) => setDraft(s.code, { ...d, description_ru: e.target.value })} />
                      </Field>
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-2">
                      <button type="button" className={btnPrimary} disabled={!dirty || busy !== null} onClick={() => save(s)} data-testid={`sticker-${s.code}-save`}>
                        <Save className="h-4 w-4" /> {t("Saqlash", "Сохранить")}
                      </button>
                      {dirty && (
                        <button type="button" className={btnSecondary} onClick={() => setDrafts((x) => { const n = { ...x }; delete n[s.code]; return n; })}>
                          {t("Bekor qilish", "Отменить")}
                        </button>
                      )}
                      <button
                        type="button"
                        className={`${btnDanger} ml-auto`}
                        disabled={busy !== null}
                        onClick={() => remove(s)}
                        title={t("Faqat hech qachon buyurtma qilinmagan stikerni o‘chirish mumkin", "Удалить можно только стикер, который ни разу не заказывали")}
                        data-testid={`sticker-${s.code}-delete`}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> {t("O‘chirish", "Удалить")}
                      </button>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </Panel>

        <div className="space-y-4">
          <Panel icon={Plus} title={t("Yangi stiker", "Новый стикер")} testId="sticker-new">
            <div className="space-y-2.5">
              <Field label={t("Kod (o‘zgarmaydi)", "Код (не меняется)")} hint={t("Lotin kichik harf, raqam va «_»: masalan, yangi_uy", "Латиница, цифры и «_»: например, novyi_dom")}>
                <input className={`${inputCls} font-mono`} maxLength={32} value={fresh.code} onChange={(e) => setFresh({ ...fresh, code: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, "") })} />
              </Field>
              <Field label={t("Nomi (UZ)", "Название (UZ)")}>
                <input className={inputCls} maxLength={60} value={fresh.label_uz} onChange={(e) => setFresh({ ...fresh, label_uz: e.target.value })} />
              </Field>
              <Field
                label={t("Nomi (RU)", "Название (RU)")}
                hint={looksUntranslatedRu(fresh.label_ru, fresh.label_uz) ? <span className="text-amber-700">{t("Ruscha nomni kirill harflarida yozing", "Напишите название кириллицей")}</span> : undefined}
              >
                <input className={inputCls} maxLength={60} value={fresh.label_ru} onChange={(e) => setFresh({ ...fresh, label_ru: e.target.value })} />
              </Field>
              <Field label={t("Tavsif (UZ, ixtiyoriy)", "Описание (UZ, необязательно)")}>
                <input className={inputCls} maxLength={300} value={fresh.description_uz} onChange={(e) => setFresh({ ...fresh, description_uz: e.target.value })} />
              </Field>
              <Field label={t("Tavsif (RU, ixtiyoriy)", "Описание (RU, необязательно)")}>
                <input className={inputCls} maxLength={300} value={fresh.description_ru} onChange={(e) => setFresh({ ...fresh, description_ru: e.target.value })} />
              </Field>
              <Field label={t("Narx", "Цена")}>
                <MoneyInput value={fresh.price_uzs} onChange={(v) => setFresh({ ...fresh, price_uzs: v })} />
              </Field>
              <Toggle checked={fresh.is_active} onChange={(v) => setFresh({ ...fresh, is_active: v })} label={t("Darhol faol", "Сразу активен")} />
              <button type="button" className={`${btnPrimary} w-full`} disabled={busy !== null} onClick={create} data-testid="sticker-create">
                <Plus className="h-4 w-4" /> {t("Qo‘shish", "Добавить")}
              </button>
            </div>
          </Panel>
          <Panel icon={Eye} title={t("Formada ko‘rinishi", "Как видно в форме")}>
            {active.length === 0 ? (
              <Empty>{t("Faol stiker yo‘q — formada stiker bloki chiqmaydi", "Нет активных стикеров — блока стикеров в форме не будет")}</Empty>
            ) : (
              <ul className="mon-stagger flex flex-wrap gap-2">
                {active.map((s) => (
                  <li key={s.code} className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-bold text-slate-700">
                    <Tag className="h-3.5 w-3.5 text-[#167d4f]" />
                    {locale === "uz" ? s.label_uz : s.label_ru}
                    <span className="text-[#167d4f]">{formatSum(s.price_uzs, locale)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}
