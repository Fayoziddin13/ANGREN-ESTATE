"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import type { Locale } from "@/lib/types";
import type { PeriodPair, RoomPrice, WeeklyReportResponse } from "@/lib/adminCenter/types";
import { ACCENT, Bar, Card, Empty, Legend, MiniColumns, PREVIOUS, PairedColumns } from "./charts";
import { WEEKDAYS, dateTime, money, weekRange } from "./format";
import { Districts, FloorMatrix, LandPrices, PriceChanges, RoomPrices } from "./PriceCards";
import { shiftWeek, weekBounds } from "@/lib/adminCenter/week";

export type T = (uz: string, ru: string) => string;

const shortDate = (d: string) => `${d.slice(8)}.${d.slice(5, 7)}`;

/** The Sunday of the week that starts on `weekStart`. */
function weekEnd(weekStart: string): string {
  const d = new Date(`${shiftWeek(weekStart, 1)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

export const sameGroup = (a: RoomPrice, b: RoomPrice) =>
  a.deal_type === b.deal_type && a.property_type === b.property_type && a.rooms === b.rooms && a.currency === b.currency;

/** Change against an earlier price. No good/bad colour: a higher price is neither. */
export function PriceDelta({ now, prev, t }: { now: number; prev: number; t: T }) {
  const pct = ((now - prev) / prev) * 100;
  const flat = Math.abs(pct) < 0.05;
  const Icon = flat ? Minus : pct > 0 ? TrendingUp : TrendingDown;
  return (
    <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-700">
      <Icon className="h-3.5 w-3.5" aria-hidden="true" />
      {flat ? t("o‘zgarmadi", "без изменений") : `${pct > 0 ? "+" : "−"}${Math.abs(pct).toFixed(1).replace(".", ",")}%`}
    </span>
  );
}

/** null = not known (nothing was recorded yet), which is not the same as 0. */
type Pair = { [K in keyof PeriodPair]: number | null };

function Kpi({ label, pair, total, sub }: { label: string; pair?: Pair; total?: number; sub: string }) {
  return (
    <div className="rounded-2xl border border-slate-200 bg-white p-3.5 shadow-xs">
      <div className="text-xs leading-snug text-slate-600">{label}</div>
      <div className="mt-1 text-2xl font-bold text-slate-900">{pair ? pair.value ?? "–" : total}</div>
      <div className="mt-0.5 text-[11px] leading-snug text-slate-600">{pair ? `${sub}: ${pair.prev ?? "–"}` : sub}</div>
    </div>
  );
}

export function ReportTab({
  locale,
  week,
  onWeek,
  onNavigate,
}: {
  locale: Locale;
  week: string;
  onWeek: (week: string) => void;
  onNavigate: () => void;
}) {
  const t: T = (uz, ru) => (locale === "ru" ? ru : uz);
  const [data, setData] = useState<WeeklyReportResponse | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const request = useRef(0);

  const load = useCallback(async () => {
    const id = ++request.current;
    setLoading(true);
    setError(false);
    try {
      const res = await fetch(`/api/admin/weekly-report?week=${encodeURIComponent(week)}`, { cache: "no-store" });
      const json = await res.json();
      if (id !== request.current) return;
      if (!res.ok || !json.success) throw new Error(json.error);
      setData(json);
    } catch {
      if (id === request.current) setError(true);
    } finally {
      if (id === request.current) setLoading(false);
    }
  }, [week]);

  useEffect(() => {
    load();
  }, [load]);

  if (error) {
    return (
      <div className="rounded-2xl border border-slate-200 bg-white px-4 py-10 text-center">
        <p className="text-sm text-slate-700">{t("Hisobot yuklanmadi.", "Отчёт не загрузился.")}</p>
        <button type="button" onClick={load} className="lg-btn-primary lg-press mt-3 rounded-xl px-4 py-2 text-xs font-bold">
          {t("Qayta urinish", "Повторить")}
        </button>
      </div>
    );
  }
  if (!data) {
    return (
      <div className="space-y-4" role="status" aria-label={t("Yuklanmoqda", "Загрузка")}>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
          {Array.from({ length: 8 }, (_, i) => (
            <div key={i} className="lg-skeleton h-[88px] rounded-2xl" />
          ))}
        </div>
        <div className="lg-skeleton h-56 rounded-3xl" />
      </div>
    );
  }

  const r = data.report;
  const before = r.final ? t("oldingi hafta", "пред. неделя") : t("oldingi hafta shu paytda", "к этому дню пред. недели");
  const thisWeek = r.final ? t("hisobot haftasi", "неделя отчёта") : t("shu hafta", "эта неделя");
  const weekBefore = t("undan oldingi hafta", "неделя до неё");
  // Closed deals are known only from the moment status changes began to be recorded.
  const logSince = r.status_log_since ? Date.parse(r.status_log_since) : Infinity;
  const bounds = weekBounds(r.week_start);
  const recorded = (p: PeriodPair): Pair => ({
    value: logSince < bounds.endMs ? p.value : null,
    prev: logSince < bounds.startMs ? p.prev : null,
  });
  const logStartsLater = r.status_log_since !== null && logSince > bounds.startMs;

  return (
    <div className={`space-y-4 transition-opacity ${loading ? "opacity-60" : ""}`} aria-busy={loading}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 className="text-lg font-bold text-slate-900">{weekRange(r.week_start, r.week_end, locale)}</h3>
          <p className="text-xs text-slate-600">
            {r.final
              ? `${t("Avtomatik hisobot, tayyorlandi:", "Автоматический отчёт, готов:")} ${dateTime(r.generated_at, locale)}`
              : `${t("Hafta davom etmoqda, hozirgi holat:", "Неделя ещё идёт, данные на:")} ${dateTime(r.generated_at, locale)}`}
          </p>
        </div>
        <select
          aria-label={t("Haftani tanlash", "Выбор недели")}
          value={r.final ? r.week_start : "live"}
          onChange={(e) => onWeek(e.target.value)}
          className="min-h-[40px] max-w-full rounded-xl border border-slate-200 bg-white px-3 text-sm font-semibold text-slate-800"
        >
          <option value="live">{t("Joriy hafta", "Текущая неделя")}</option>
          {data.weeks.map((w) => (
            <option key={w} value={w}>
              {weekRange(w, weekEnd(w), locale)}
            </option>
          ))}
        </select>
      </div>

      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <Kpi label={t("Jami obyektlar", "Всего объектов")} total={r.totals.all} sub={`${t("saytda", "на сайте")}: ${r.totals.published}`} />
        <Kpi label={t("Yangi obyektlar", "Новые объекты")} pair={r.added} sub={before} />
        <Kpi label={t("Sotildi", "Продано")} pair={recorded(r.sold)} sub={before} />
        <Kpi label={t("Ijaraga berildi", "Сдано в аренду")} pair={recorded(r.rented)} sub={before} />
        <Kpi label={t("Yangi foydalanuvchilar", "Новые пользователи")} pair={r.registrations} sub={before} />
        <Kpi label={t("Obyekt ko‘rishlari", "Просмотры объектов")} pair={r.views} sub={before} />
        <Kpi label={t("Obyekt ko‘rgan odamlar", "Смотрели объекты, чел.")} pair={r.visitors} sub={before} />
        <Kpi label={t("Murojaatlar", "Обращения")} pair={r.leads} sub={before} />
      </div>
      {logStartsLater && (
        <p className="px-1 text-xs text-slate-600">
          {t("Sotuv va ijara hisobi boshlangan vaqt:", "Учёт продаж и аренды ведётся с:")} {dateTime(r.status_log_since!, locale)}
        </p>
      )}

      <Card
        title={t("Ko‘rishlar kunlar bo‘yicha", "Просмотры по дням")}
        aside={
          <Legend
            items={[
              { color: ACCENT, label: thisWeek },
              { color: PREVIOUS, label: weekBefore },
            ]}
          />
        }
      >
        <PairedColumns
          labels={[thisWeek, weekBefore]}
          days={r.views_by_day.map((value, i) => ({ label: WEEKDAYS[locale][i], value, prev: r.views_by_day_prev[i] }))}
        />
      </Card>

      <Card title={t("So‘nggi 8 hafta", "Последние 8 недель")}>
        <div className="grid gap-6 sm:grid-cols-3">
          {(
            [
              ["views", t("Ko‘rishlar", "Просмотры")],
              ["added", t("Yangi obyektlar", "Новые объекты")],
              ["registrations", t("Yangi foydalanuvchilar", "Новые пользователи")],
            ] as const
          ).map(([key, title]) => (
            <MiniColumns key={key} title={title} points={r.trend.map((p) => ({ label: shortDate(p.week_start), value: p[key] }))} />
          ))}
        </div>
      </Card>

      <Card title={t("Eng ko‘p ko‘rilgan obyektlar", "Самые просматриваемые объекты")}>
        {r.top_listings.length === 0 ? (
          <Empty text={t("Bu hafta obyektlar ko‘rilmagan", "На этой неделе объекты не просматривали")} />
        ) : (
          <ol className="space-y-3">
            {r.top_listings.map((p) => (
              <li key={p.id}>
                <div className="flex items-baseline justify-between gap-3">
                  <Link
                    href={`/admin/properties/${encodeURIComponent(p.id)}`}
                    onClick={onNavigate}
                    className="min-w-0 truncate text-sm font-semibold text-slate-900 hover:underline"
                  >
                    {p.title[locale]}
                  </Link>
                  <span className="shrink-0 text-sm font-bold tabular-nums text-slate-900">{p.views}</span>
                </div>
                <div className="mt-1.5">
                  <Bar share={p.views / r.top_listings[0].views} />
                </div>
                <p className="mt-1 text-xs text-slate-600">
                  {[
                    p.district[locale],
                    p.price ? money(p.price, p.currency, locale) : "",
                    p.leads ? t(`${p.leads} ta murojaat`, `обращений: ${p.leads}`) : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </p>
              </li>
            ))}
          </ol>
        )}
      </Card>

      <RoomPrices data={data} locale={locale} t={t} />
      <FloorMatrix floors={r.prices.floors} minSample={r.min_sample} locale={locale} t={t} />
      <LandPrices data={data} locale={locale} t={t} />
      <Districts groups={r.prices.districts} minSample={r.min_sample} locale={locale} t={t} />
      <PriceChanges data={data} locale={locale} t={t} onNavigate={onNavigate} />

      <p className="px-1 text-xs leading-relaxed text-slate-600">
        {t(
          `Narxlar saytdagi e’lonlar bo‘yicha. O‘rtacha narx faqat bitim, obyekt turi, xona soni va valyutasi bir xil bo‘lgan kamida ${r.min_sample} ta obyektdan hisoblanadi. Valyutalar bir-biriga aylantirilmaydi.`,
          `Цены — по объявлениям на сайте. Среднее считается минимум от ${r.min_sample} объектов с одинаковыми сделкой, типом, числом комнат и валютой. Валюты не пересчитываются.`
        )}
        {r.prices.without_price > 0 &&
          ` ${t(`Narxi ko‘rsatilmagan obyektlar hisobga olinmadi: ${r.prices.without_price}.`, `Объекты без цены не учтены: ${r.prices.without_price}.`)}`}
      </p>
    </div>
  );
}
