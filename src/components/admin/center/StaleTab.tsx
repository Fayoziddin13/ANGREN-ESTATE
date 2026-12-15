"use client";

import React, { useState } from "react";
import Image from "next/image";
import Link from "next/link";
import { Archive, CheckCheck, CheckCircle2, Clock, Loader2, Phone, Send } from "lucide-react";
import type { Locale } from "@/lib/types";
import type { NotificationFeed, StaleListing } from "@/lib/adminCenter/types";
import { formatPhoneDisplay, phoneHref } from "@/lib/phone";
import { dateTime, money, telegramLink } from "./format";

export type StaleAction = "sold" | "rented" | "archived" | "still_on_sale";

export function StaleTab({
  feed,
  locale,
  onRead,
  onAction,
  onNavigate,
}: {
  feed: NotificationFeed;
  locale: Locale;
  onRead: (keys: string[]) => void;
  /** Resolves to false when the change was not saved. */
  onAction: (listing: StaleListing, action: StaleAction) => Promise<boolean>;
  onNavigate: () => void;
}) {
  const t = (uz: string, ru: string) => (locale === "ru" ? ru : uz);
  const [confirm, setConfirm] = useState<{ id: string; action: StaleAction } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const unread = feed.stale.filter((s) => !s.read);

  const run = async (s: StaleListing, action: StaleAction) => {
    setBusy(s.id);
    setFailed(null);
    const ok = await onAction(s, action);
    setBusy(null);
    setConfirm(null);
    if (!ok) setFailed(s.id);
  };

  if (feed.stale.length === 0) {
    return (
      <p className="rounded-2xl border border-dashed border-slate-300 px-4 py-10 text-center text-sm text-slate-600">
        {t("10 kundan ortiq sotuvda turgan obyekt yo‘q", "Нет объектов, которые продаются дольше 10 дней")}
      </p>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="max-w-[60ch] text-xs leading-relaxed text-slate-600">
          {t(
            "Sotuvchi bilan bog‘laning va javobni belgilang. «Hali sotuvda» tanlansa, 10 kundan keyin yana so‘raladi.",
            "Свяжитесь с продавцом и отметьте ответ. После «Ещё продаётся» вопрос появится снова через 10 дней."
          )}
        </p>
        {unread.length > 0 && (
          <button
            type="button"
            onClick={() => onRead(unread.map((s) => s.key))}
            className="inline-flex items-center gap-1.5 rounded-full px-2 py-1.5 text-xs font-semibold text-[#167d4f] hover:bg-[#eaf5f0]"
          >
            <CheckCheck className="h-4 w-4" />
            {t("Hammasini o‘qilgan qilish", "Отметить всё прочитанным")}
          </button>
        )}
      </div>

      <ul className="space-y-3">
        {feed.stale.map((s) => {
          const tg = telegramLink(s.contact.telegram);
          const tel = phoneHref(s.contact.phone);
          const closed: StaleAction = s.deal_type === "rent" ? "rented" : "sold";
          const closedLabel = s.deal_type === "rent" ? t("Ijaraga berildi", "Сдан") : t("Sotildi", "Продан");
          const asking = confirm?.id === s.id ? confirm.action : null;
          return (
            <li key={s.key} className="rounded-2xl border border-slate-200 bg-white p-3 sm:p-4" data-testid="stale-card">
              <div className="flex gap-3">
                <div className="relative h-16 w-16 shrink-0 overflow-hidden rounded-xl bg-slate-100 sm:h-20 sm:w-20">
                  {s.image && <Image src={s.image} alt="" fill sizes="80px" className="object-cover" />}
                </div>
                <div className="min-w-0 flex-1">
                  <div className="flex items-start gap-2">
                    <Link
                      href={`/admin/properties/${encodeURIComponent(s.id)}`}
                      onClick={() => {
                        if (!s.read) onRead([s.key]);
                        onNavigate();
                      }}
                      className={`line-clamp-2 min-w-0 flex-1 break-words text-sm leading-snug text-slate-900 hover:underline ${s.read ? "font-medium" : "font-bold"}`}
                    >
                      {s.title[locale]}
                    </Link>
                    {!s.read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#167d4f]" role="img" aria-label={t("O‘qilmagan", "Не прочитано")} />}
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {[s.district[locale], s.price ? money(s.price, s.currency, locale) : t("Narxi kelishiladi", "Цена договорная")].filter(Boolean).join(" · ")}
                  </p>
                  <p className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-600">
                    <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">
                      <Clock className="h-3 w-3" />
                      {s.deal_type === "rent"
                        ? t(`${s.days_on_market} kundan beri e’londa`, `На сайте ${s.days_on_market} дн.`)
                        : t(`${s.days_on_market} kundan beri sotuvda`, `В продаже ${s.days_on_market} дн.`)}
                    </span>
                    <span>{t(`${s.views} ta ko‘rish`, `Просмотров: ${s.views}`)}</span>
                  </p>
                  {s.last_confirmed_at && (
                    <p className="mt-1 text-[11px] text-slate-500">
                      {t("Oxirgi javob «hali sotuvda»:", "Последний ответ «ещё продаётся»:")} {dateTime(s.last_confirmed_at, locale)}
                    </p>
                  )}
                </div>
              </div>

              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                <span className="mr-auto text-xs text-slate-600">
                  {s.contact.role === "owner" ? t("Sotuvchi", "Продавец") : s.contact.name || t("E’londagi aloqa", "Контакт объявления")}
                </span>
                {tel && (
                  <a href={tel} className="lg-press inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50">
                    <Phone className="h-3.5 w-3.5 text-[#167d4f]" />
                    {formatPhoneDisplay(s.contact.phone)}
                  </a>
                )}
                {tg && (
                  <a href={tg} target="_blank" rel="noopener noreferrer" className="lg-press inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50">
                    <Send className="h-3.5 w-3.5 text-[#167d4f]" />
                    Telegram
                  </a>
                )}
                {!tel && !tg && <span className="text-xs text-slate-500">{t("Aloqa ma’lumoti yo‘q", "Контактов нет")}</span>}
              </div>

              {failed === s.id && (
                <p role="alert" className="mt-3 rounded-xl bg-red-50 px-3 py-2 text-xs font-medium text-red-800">
                  {t("Saqlanmadi. Internetni tekshirib, qayta urinib ko‘ring.", "Не сохранено. Проверьте интернет и повторите.")}
                </p>
              )}

              {asking ? (
                <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl bg-slate-50 p-3">
                  <span className="mr-auto text-xs font-semibold text-slate-900">
                    {asking === "archived"
                      ? t("Arxivga o‘tkazilsinmi? E’lon saytdan olinadi.", "Перенести в архив? Объявление уйдёт с сайта.")
                      : t(`«${closedLabel}» deb belgilansinmi? E’lon saytdan olinadi.`, `Отметить «${closedLabel}»? Объявление уйдёт с сайта.`)}
                  </span>
                  <button type="button" disabled={busy === s.id} onClick={() => setConfirm(null)} className="min-h-[36px] rounded-xl px-3 text-xs font-semibold text-slate-700 hover:bg-slate-100">
                    {t("Bekor", "Отмена")}
                  </button>
                  <button type="button" disabled={busy === s.id} onClick={() => run(s, asking)} className="lg-btn-primary lg-press inline-flex min-h-[36px] items-center gap-1.5 rounded-xl px-3 text-xs font-bold disabled:opacity-60">
                    {busy === s.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {t("Ha", "Да")}
                  </button>
                </div>
              ) : (
                <div className="mt-3 grid grid-cols-2 gap-2 sm:flex">
                  <button type="button" disabled={busy === s.id} onClick={() => setConfirm({ id: s.id, action: closed })} className="lg-btn-primary lg-press inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold sm:min-h-[36px]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {closedLabel}
                  </button>
                  <button type="button" disabled={busy === s.id} onClick={() => run(s, "still_on_sale")} className="lg-press inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl border border-slate-200 px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50 sm:min-h-[36px]">
                    {busy === s.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {s.deal_type === "rent" ? t("Hali bo‘sh", "Ещё свободен") : t("Hali sotuvda", "Ещё продаётся")}
                  </button>
                  <button type="button" disabled={busy === s.id} onClick={() => setConfirm({ id: s.id, action: "archived" })} className="lg-press col-span-2 inline-flex min-h-[40px] items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-semibold text-slate-600 hover:bg-slate-50 sm:min-h-[36px]">
                    <Archive className="h-3.5 w-3.5" />
                    {t("Arxivga", "В архив")}
                  </button>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
