"use client";

import React, { useState } from "react";
import Link from "next/link";
import { BarChart3, Building2, CheckCheck, ChevronRight, CreditCard, Inbox, RefreshCw, ShieldCheck, TrendingDown, UserPlus } from "lucide-react";
import type { Locale } from "@/lib/types";
import type { Notice, NotificationFeed } from "@/lib/adminCenter/types";
import { dateTime } from "./format";

const ICONS: Record<Notice["kind"], React.ComponentType<{ className?: string }>> = {
  stale: Building2,
  listing: Building2,
  user: UserPlus,
  payment: CreditCard,
  moderation: ShieldCheck,
  lead: Inbox,
  price: TrendingDown,
  status: RefreshCw,
  report: BarChart3,
};

const FILTERS: { id: string; kinds: Notice["kind"][] | null; uz: string; ru: string }[] = [
  { id: "all", kinds: null, uz: "Hammasi", ru: "Все" },
  { id: "listings", kinds: ["listing", "status", "price"], uz: "Obyektlar", ru: "Объекты" },
  { id: "moderation", kinds: ["moderation"], uz: "Moderatsiya", ru: "Модерация" },
  { id: "payments", kinds: ["payment"], uz: "To‘lovlar", ru: "Платежи" },
  { id: "people", kinds: ["user", "lead"], uz: "Mijozlar", ru: "Клиенты" },
];

export function MessagesTab({
  feed,
  locale,
  onRead,
  onOpenReport,
  onOpenStale,
  onNavigate,
}: {
  feed: NotificationFeed;
  locale: Locale;
  onRead: (keys: string[]) => void;
  onOpenReport: (week: string) => void;
  onOpenStale: () => void;
  onNavigate: () => void;
}) {
  const t = (uz: string, ru: string) => (locale === "ru" ? ru : uz);
  const [filter, setFilter] = useState("all");
  const kinds = FILTERS.find((f) => f.id === filter)?.kinds;
  const items = feed.items.filter((n) => !kinds || kinds.includes(n.kind));
  const unread = items.filter((n) => !n.read);
  const read = items.filter((n) => n.read);

  const row = (n: Notice) => {
    const Icon = ICONS[n.kind];
    const body = (
      <>
        <span className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${n.read ? "bg-slate-100 text-slate-500" : "bg-[#eaf5f0] text-[#167d4f]"}`}>
          <Icon className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1 text-left">
          <span className={`block text-sm leading-snug ${n.read ? "font-medium text-slate-700" : "font-bold text-slate-900"}`}>{n.title[locale]}</span>
          {n.text[locale] && <span className="mt-0.5 line-clamp-2 block break-words text-xs leading-relaxed text-slate-600">{n.text[locale]}</span>}
          <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-slate-500">
            <time dateTime={n.at}>{dateTime(n.at, locale)}</time>
            {n.waiting && (
              <span className="rounded-full bg-amber-100 px-2 py-0.5 font-semibold text-amber-900">{t("Javob kutilmoqda", "Ждёт решения")}</span>
            )}
          </span>
        </span>
        {!n.read && <span className="mt-1.5 h-2 w-2 shrink-0 rounded-full bg-[#167d4f]" aria-label={t("O‘qilmagan", "Не прочитано")} role="img" />}
        <ChevronRight className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" aria-hidden="true" />
      </>
    );
    const cls = `flex w-full items-start gap-3 px-4 py-3 transition-colors hover:bg-slate-50 focus-visible:bg-slate-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#167d4f]`;
    const markOne = () => !n.read && onRead([n.key]);
    return (
      <li key={n.key}>
        {n.href ? (
          <Link
            href={n.href}
            className={cls}
            onClick={() => {
              markOne();
              onNavigate();
            }}
          >
            {body}
          </Link>
        ) : (
          <button
            type="button"
            className={cls}
            onClick={() => {
              markOne();
              if (n.week) onOpenReport(n.week);
            }}
          >
            {body}
          </button>
        )}
      </li>
    );
  };

  const section = (title: string, list: Notice[]) =>
    list.length > 0 && (
      <section>
        <h3 className="mb-2 px-1 text-xs font-bold text-slate-600">
          {title} · {list.length}
        </h3>
        <ul className="divide-y divide-slate-100 overflow-hidden rounded-2xl border border-slate-200 bg-white">{list.map(row)}</ul>
      </section>
    );

  return (
    <div className="space-y-4">
      {feed.stale.length > 0 && filter === "all" && (
        <button
          type="button"
          onClick={onOpenStale}
          className="lg-press flex w-full items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-left"
        >
          <span className="min-w-0 flex-1">
            <span className="block text-sm font-bold text-amber-950">{t("Obyekt sotildimi?", "Объект продан?")}</span>
            <span className="block text-xs text-amber-900">
              {t(`${feed.stale.length} ta obyekt 10 kun va undan ortiq saytda`, `Объектов на сайте 10 дней и дольше: ${feed.stale.length}`)}
            </span>
          </span>
          <ChevronRight className="h-4 w-4 shrink-0 text-amber-900" aria-hidden="true" />
        </button>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {FILTERS.map((f) => (
            <button
              key={f.id}
              type="button"
              aria-pressed={filter === f.id}
              onClick={() => setFilter(f.id)}
              className={`rounded-full px-3 py-1.5 text-xs font-semibold transition-colors ${
                filter === f.id ? "bg-[#167d4f] text-white" : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {f[locale]}
            </button>
          ))}
        </div>
        {unread.length > 0 && (
          <button
            type="button"
            onClick={() => onRead(unread.map((n) => n.key))}
            className="inline-flex items-center gap-1.5 rounded-full px-2 py-1.5 text-xs font-semibold text-[#167d4f] hover:bg-[#eaf5f0]"
          >
            <CheckCheck className="h-4 w-4" />
            {t("Hammasini o‘qilgan qilish", "Отметить всё прочитанным")}
          </button>
        )}
      </div>

      {feed.warnings.length > 0 && (
        <p className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          {t("Ayrim bo‘limlar o‘qilmadi, ro‘yxat to‘liq emas:", "Часть разделов не загрузилась, список неполный:")} {feed.warnings.join(", ")}
        </p>
      )}

      {section(t("O‘qilmagan", "Непрочитанные"), unread)}
      {section(t("O‘qilgan", "Прочитанные"), read)}
      {items.length === 0 && (
        <p className="rounded-2xl border border-dashed border-slate-300 px-4 py-10 text-center text-sm text-slate-600">
          {t("So‘nggi 30 kunda bunday xabar yo‘q", "За последние 30 дней таких уведомлений нет")}
        </p>
      )}
    </div>
  );
}
