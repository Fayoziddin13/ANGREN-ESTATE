"use client";

import React, { useEffect, useState } from "react";
import { CreditCard, Eye, Save, ShieldCheck } from "lucide-react";
import { formatDate, type Locale } from "@/lib/monetization/client";
import { Field, Loading, Notice, Panel, Toggle, adminApi, btnPrimary, inputCls, useAdminData, useNotice, useT } from "./shared";

/**
 * «Карта»: the card customers transfer to. Saving a different card keeps the old one in
 * history (mon_set_payment_method); every order already created keeps its own immutable
 * copy of the card (payment_snapshot), so changes here affect only new orders.
 */

// Banks of Uzbekistan offered in the list (a different name can be typed under "Boshqa").
export const UZ_BANKS = [
  "Kapitalbank", "Hamkorbank", "Ipak Yo‘li Banki", "Agrobank", "Xalq banki", "Asakabank", "Aloqabank",
  "O‘zmilliybank (NBU)", "Sanoatqurilishbank (SQB)", "Ipoteka-bank", "Mikrokreditbank", "Turonbank",
  "Uzum Bank", "TBC Bank", "Anorbank", "Orient Finans Bank", "Davr Bank", "Trastbank", "InFinBank",
  "Universalbank", "Poytaxt Bank", "Garant Bank", "Tenge Bank", "Octobank", "Hayot Bank", "Ziraat Bank",
];
const OTHER = "__other__";

function groups(digits: string) {
  return digits.replace(/\D/g, "").slice(0, 16).replace(/(\d{4})(?=\d)/g, "$1 ");
}

export function CardSection({ locale }: { locale: Locale }) {
  const t = useT(locale);
  const { data, error, loaded: fetched, reload } = useAdminData<any>("payment-method", locale);
  const { notice, show, clear } = useNotice();
  const [card, setCard] = useState({ card_number: "", holder_name: "", bank: "", bank_other: "", instructions: "", accepting: true });
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    // Only a successful load fills the form: after a failed load the admin must not see an
    // empty form that could overwrite the current card.
    if (!fetched) return;
    const bank = data?.bank_name || "";
    setCard({
      card_number: groups(String(data?.card_number || "")),
      holder_name: data?.holder_name || "",
      bank: bank ? (UZ_BANKS.includes(bank) ? bank : OTHER) : "",
      bank_other: bank && !UZ_BANKS.includes(bank) ? bank : "",
      instructions: data?.instructions || "",
      accepting: data ? Boolean(data.accepting) : true,
    });
    setLoaded(true);
  }, [data, fetched]);

  const digits = card.card_number.replace(/\D/g, "");
  const bankName = card.bank === OTHER ? card.bank_other.trim() : card.bank;
  const valid = digits.length === 16 && card.holder_name.trim().length >= 3;

  async function save(override?: Partial<typeof card>) {
    const next = { ...card, ...override };
    const nextDigits = next.card_number.replace(/\D/g, "");
    if (nextDigits.length !== 16) return show(false, t("Karta raqami 16 ta raqam bo‘lsin", "Номер карты — 16 цифр"));
    if (next.holder_name.trim().length < 3) return show(false, t("Karta egasining ismini yozing", "Укажите владельца карты"));
    setBusy(true);
    clear();
    const r = await adminApi(
      "payment-method",
      {
        method: "POST",
        body: JSON.stringify({
          card_number: nextDigits,
          holder_name: next.holder_name.trim(),
          bank_name: (next.bank === OTHER ? next.bank_other.trim() : next.bank) || null,
          instructions: next.instructions.trim() || null,
          accepting: next.accepting,
        }),
      },
      locale
    );
    setBusy(false);
    if (!r.ok) return show(false, r.message || "error");
    show(true, next.accepting ? t("Karta saqlandi va to‘lov qabul qilinmoqda", "Карта сохранена, оплата принимается") : t("Karta saqlandi, to‘lov qabul qilish o‘chirilgan", "Карта сохранена, приём оплаты выключен"));
    reload();
  }

  if (!loaded) {
    return error ? (
      <div className="space-y-3">
        <Notice notice={{ ok: false, text: error }} />
        <button type="button" className={btnPrimary} onClick={reload}>{t("Qayta yuklash", "Повторить")}</button>
      </div>
    ) : (
      <Loading />
    );
  }

  return (
    <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(280px,360px)] items-start" data-testid="mon-card">
      <Panel
        icon={CreditCard}
        title={t("To‘lov kartasi", "Карта для оплаты")}
        subtitle={t(
          "Mijozlar e’lon va stikerlar uchun shu kartaga o‘tkazadi va chek yuklaydi.",
          "Клиенты переводят на эту карту за объявления и стикеры и загружают чек."
        )}
      >
        <Notice notice={notice} onClose={clear} />
        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <Field label={t("Karta raqami", "Номер карты")} hint={t("16 ta raqam (Uzcard / Humo / Visa)", "16 цифр (Uzcard / Humo / Visa)")}>
            <input
              data-testid="card-number"
              className={`${inputCls} font-mono tracking-wider`}
              inputMode="numeric"
              autoComplete="off"
              value={card.card_number}
              onChange={(e) => setCard({ ...card, card_number: groups(e.target.value) })}
              placeholder="8600 0000 0000 0000"
            />
          </Field>
          <Field label={t("Karta egasi", "Владелец карты")}>
            <input data-testid="card-holder" className={inputCls} value={card.holder_name} maxLength={80} onChange={(e) => setCard({ ...card, holder_name: e.target.value })} />
          </Field>
          <Field label={t("Bank", "Банк")}>
            <select data-testid="card-bank" className={inputCls} value={card.bank} onChange={(e) => setCard({ ...card, bank: e.target.value })}>
              <option value="">{t("— tanlang —", "— выберите —")}</option>
              {UZ_BANKS.map((b) => (
                <option key={b} value={b}>{b}</option>
              ))}
              <option value={OTHER}>{t("Boshqa bank…", "Другой банк…")}</option>
            </select>
          </Field>
          {card.bank === OTHER ? (
            <Field label={t("Bank nomi", "Название банка")}>
              <input className={inputCls} maxLength={80} value={card.bank_other} onChange={(e) => setCard({ ...card, bank_other: e.target.value })} />
            </Field>
          ) : (
            <div className="hidden sm:block" />
          )}
          <Field className="sm:col-span-2" label={t("To‘lov bo‘yicha yo‘riqnoma", "Инструкция по оплате")} hint={t("Mijozning to‘lov sahifasida ko‘rinadi (600 belgigacha).", "Показывается клиенту на странице оплаты (до 600 символов).")}>
            <textarea data-testid="card-instructions" rows={3} maxLength={600} className={inputCls} value={card.instructions} onChange={(e) => setCard({ ...card, instructions: e.target.value })} />
          </Field>
        </div>
        <div className="mt-3">
          <Toggle
            testId="card-accepting"
            checked={card.accepting}
            onChange={(v) => setCard({ ...card, accepting: v })}
            label={t("To‘lov usuli faol (to‘lov qabul qilinadi)", "Способ оплаты активен (оплата принимается)")}
            description={t(
              "O‘chirilsa, pullik e’lon va stikerlar qabul qilinmaydi; bepul arizalar ishlayveradi.",
              "Если выключить, платные объявления и стикеры не принимаются; бесплатные заявки работают."
            )}
          />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <button data-testid="card-save" type="button" disabled={busy || !valid} onClick={() => save()} className={btnPrimary}>
            <Save className="h-4 w-4" /> {t("Saqlash", "Сохранить")}
          </button>
          {data && (
            <span className="text-[11px] text-slate-400">
              {t("Oxirgi o‘zgarish", "Последнее изменение")}: {formatDate(data.updated_at, locale)}
            </span>
          )}
        </div>
      </Panel>

      <div className="space-y-4">
        <Panel icon={Eye} title={t("Mijoz ko‘radigan rekvizitlar", "Что видит клиент")}>
          <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-[#167d4f] to-[#0b3824] p-4 text-white shadow-md">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wider text-white/70">
              <span>{bankName || t("Bank", "Банк")}</span>
              <CreditCard className="h-5 w-5 text-white/80" />
            </div>
            <p className="mt-5 font-mono text-lg font-bold tracking-[0.12em] break-all">{card.card_number || "0000 0000 0000 0000"}</p>
            <p className="mt-2 truncate text-xs font-semibold uppercase tracking-wide text-white/85">{card.holder_name || t("Karta egasi", "Владелец")}</p>
          </div>
          {card.instructions.trim() && <p className="mt-3 whitespace-pre-wrap break-words text-xs text-slate-600">{card.instructions}</p>}
          <p className={`mt-3 inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold ${card.accepting ? "bg-emerald-50 text-emerald-700" : "bg-slate-100 text-slate-500"}`}>
            <span className={`h-1.5 w-1.5 rounded-full ${card.accepting ? "bg-emerald-500" : "bg-slate-400"}`} />
            {card.accepting ? t("To‘lov qabul qilinmoqda", "Оплата принимается") : t("To‘lov qabul qilinmaydi", "Оплата не принимается")}
          </p>
        </Panel>
        <Panel>
          <p className="flex items-start gap-2 text-[11px] leading-relaxed text-slate-500">
            <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#167d4f]" />
            {t(
              "Har bir buyurtma yaratilgan paytdagi karta nusxasini saqlaydi. Kartani almashtirsangiz, eski buyurtmalar va cheklar eski kartani ko‘rsatadi; admin chekni tekshirganda ikkala kartani ham ko‘radi.",
              "Каждый заказ хранит копию карты на момент создания. При смене карты старые заказы и чеки показывают прежнюю карту; при проверке чека администратор видит обе."
            )}
          </p>
        </Panel>
      </div>
    </div>
  );
}
