"use client";

import React, { useState } from "react";
import Link from "next/link";
import type { Locale } from "@/lib/types";
import type { DistrictGroup, DistrictPrice, FloorPrice, WeeklyReportResponse } from "@/lib/adminCenter/types";
import { getPropertyTypeLabel } from "@/lib/propertyFormatters";
import { Bar, Card, DotStrip, Empty, PriceLine } from "./charts";
import { dayMonth, money, moneyRange } from "./format";
import { PriceDelta, sameGroup, type T } from "./ReportTab";

function groupTitle(g: { deal_type: string; property_type: string; currency: string }, locale: Locale, t: T): string {
  return [
    getPropertyTypeLabel(g.property_type, locale),
    g.deal_type === "rent" ? t("ijara", "аренда") : t("sotuv", "продажа"),
    g.currency === "USD" ? "USD" : t("so‘m", "сум"),
  ].join(" · ");
}

/** Rows that may stand in one table: the same deal, property type and currency. */
function bucket<G extends { deal_type: string; property_type: string; currency: string }>(rows: G[]): G[][] {
  const map = new Map<string, G[]>();
  for (const x of rows) {
    const k = `${x.deal_type}|${x.property_type}|${x.currency}`;
    map.set(k, [...(map.get(k) || []), x]);
  }
  return [...map.values()];
}

/** The stored report before the shown one. */
const previousPoint = (data: WeeklyReportResponse) => (data.series.length > 1 ? data.series[data.series.length - 2] : null);

export function RoomPrices({ data, locale, t }: { data: WeeklyReportResponse; locale: Locale; t: T }) {
  const groups = bucket(data.report.prices.rooms);
  const previous = previousPoint(data);
  return (
    <Card
      title={t("Kvartiralarning o‘rtacha narxi", "Средняя цена квартир")}
      hint={
        previous
          ? t("Foiz: oldingi haftalik hisobotga nisbatan o‘zgarish", "Процент: изменение к предыдущему недельному отчёту")
          : t("Haftalik o‘zgarish keyingi hisobotdan boshlab ko‘rinadi", "Изменение за неделю появится со следующего отчёта")
      }
    >
      {groups.length === 0 && <Empty text={t("Saytda narxi ko‘rsatilgan kvartira yo‘q", "На сайте нет квартир с ценой")} />}
      <div className="space-y-6">
        {groups.map((rows) => {
          const title = groupTitle(rows[0], locale, t);
          const max = Math.max(...rows.map((x) => x.avg_price ?? 0));
          // The sizes the owner asked about always have a row: missing data is shown as missing.
          const standard = rows[0].property_type === "apartment" && rows[0].deal_type === "sale" ? [1, 2, 3, 4, 5] : [];
          const rooms = [...new Set([...standard, ...rows.map((x) => x.rooms)])].sort((a, b) => a - b);
          return (
            <div key={title}>
              <h4 className="mb-3 text-xs font-semibold text-slate-600">{title}</h4>
              <ul className="space-y-4">
                {rooms.map((n) => {
                  const x = rows.find((row) => row.rooms === n);
                  const before = x && previous?.rooms.find((p) => sameGroup(p, x))?.avg_price;
                  return (
                    <li key={n} className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-3">
                      <span className="text-sm font-semibold text-slate-900">{t(`${n} xona`, `${n}-комн.`)}</span>
                      {x && x.avg_price !== null ? (
                        <div>
                          <div className="flex flex-wrap items-baseline gap-x-3">
                            <span className="text-base font-bold text-slate-900">{money(x.avg_price, x.currency, locale)}</span>
                            {x.avg_per_m2 !== null && (
                              <span className="text-xs text-slate-600">
                                {money(x.avg_per_m2, x.currency, locale)}/{t("m²", "м²")}
                              </span>
                            )}
                            {before ? <PriceDelta now={x.avg_price} prev={before} t={t} /> : null}
                          </div>
                          <div className="my-1.5">
                            <Bar share={x.avg_price / max} />
                          </div>
                          <p className="text-xs text-slate-600">
                            {t(`${x.n} ta obyekt`, `Объектов: ${x.n}`)} · {moneyRange(x.min, x.max, x.currency, locale)}
                          </p>
                        </div>
                      ) : (
                        <p className="pt-0.5 text-xs leading-relaxed text-slate-600">
                          {t("Ma’lumot yetarli emas", "Недостаточно данных")}
                          {x
                            ? ` · ${t(`${x.n} ta obyekt`, `объектов: ${x.n}`)}, ${moneyRange(x.min, x.max, x.currency, locale)}`
                            : ` · ${t("obyekt yo‘q", "объектов нет")}`}
                        </p>
                      )}
                    </li>
                  );
                })}
              </ul>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export function FloorMatrix({ floors, minSample, locale, t }: { floors: FloorPrice[]; minSample: number; locale: Locale; t: T }) {
  const groups = bucket(floors);
  if (groups.length === 0) return null;
  return (
    <Card
      title={t("Qaysi qavatda narx qancha", "Цены по этажам")}
      hint={t(
        `Yashil katak: ${minSample} va undan ko‘p obyektning o‘rtacha narxi. Oq katak: obyekt kam, ularning haqiqiy narxi.`,
        `Зелёная ячейка: средняя цена от ${minSample} объектов. Белая: объектов мало, показаны их реальные цены.`
      )}
    >
      <div className="space-y-6">
        {groups.map((rows) => {
          const title = groupTitle(rows[0], locale, t);
          const cols = [...new Set(rows.map((x) => x.floor))].sort((a, b) => a - b);
          const rooms = [...new Set(rows.map((x) => x.rooms))].sort((a, b) => a - b);
          return (
            <div key={title}>
              <h4 className="mb-2 text-xs font-semibold text-slate-600">{title}</h4>
              <div className="overflow-x-auto pb-1" tabIndex={0} role="region" aria-label={t("Qavatlar jadvali", "Таблица по этажам")}>
                <table className="w-full border-separate border-spacing-0.5 text-xs">
                  <thead>
                    <tr className="text-left text-slate-600">
                      <th scope="col" className="px-2 py-1 font-semibold">
                        {t("Xona", "Комнат")}
                      </th>
                      {cols.map((f) => (
                        <th key={f} scope="col" className="whitespace-nowrap px-2 py-1 font-semibold">
                          {t(`${f}-qavat`, `${f} этаж`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {rooms.map((n) => (
                      <tr key={n}>
                        <th scope="row" className="px-2 py-2 text-left text-sm font-semibold text-slate-900">
                          {n}
                        </th>
                        {cols.map((f) => {
                          const x = rows.find((c) => c.rooms === n && c.floor === f);
                          if (!x)
                            return (
                              <td key={f} className="rounded-lg bg-slate-50 px-2 py-2 text-slate-500">
                                –
                              </td>
                            );
                          return x.avg_price !== null ? (
                            <td key={f} className="whitespace-nowrap rounded-lg bg-[#dcf0e6] px-2 py-2 align-top">
                              <span className="block font-bold text-slate-900">{money(x.avg_price, x.currency, locale)}</span>
                              <span className="text-[11px] text-slate-700">{t(`${x.n} ta, o‘rtacha`, `${x.n} шт., среднее`)}</span>
                            </td>
                          ) : (
                            <td key={f} className="whitespace-nowrap rounded-lg border border-slate-200 px-2 py-2 align-top">
                              <span className="block text-slate-800">{moneyRange(x.min, x.max, x.currency, locale)}</span>
                              <span className="text-[11px] text-slate-600">{t(`${x.n} ta`, `${x.n} шт.`)}</span>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

export function LandPrices({ data, locale, t }: { data: WeeklyReportResponse; locale: Locale; t: T }) {
  const land = data.report.prices.land;
  const previous = previousPoint(data)?.land || [];
  return (
    <Card title={t("1 sotix yerning o‘rtacha narxi", "Средняя цена 1 сотки земли")}>
      {land.length === 0 && <Empty text={t("Saytda narxi ko‘rsatilgan yer uchastkasi yo‘q", "На сайте нет участков с ценой")} />}
      <div className="space-y-4">
        {land.map((x) => {
          const before = previous.find((p) => p.deal_type === x.deal_type && p.currency === x.currency)?.avg_per_sotikh;
          return (
            <div key={`${x.deal_type}${x.currency}`}>
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="text-2xl font-bold text-slate-900">
                  {x.avg_per_sotikh !== null ? money(x.avg_per_sotikh, x.currency, locale) : t("Ma’lumot yetarli emas", "Недостаточно данных")}
                </span>
                {x.avg_per_sotikh !== null && before ? <PriceDelta now={x.avg_per_sotikh} prev={before} t={t} /> : null}
              </div>
              <p className="mt-1 text-xs text-slate-600">
                {x.deal_type === "rent" ? t("Ijara", "Аренда") : t("Sotuv", "Продажа")} ·{" "}
                {t(`${x.n} ta yer uchastkasi`, `участков: ${x.n}`)} · {t("1 sotix uchun", "за 1 сотку")}:{" "}
                {moneyRange(x.min, x.max, x.currency, locale)}
              </p>
            </div>
          );
        })}
      </div>
    </Card>
  );
}

const districtGroupKey = (g: DistrictGroup) => `${g.deal_type}|${g.property_type}|${g.rooms}|${g.currency}`;

export function Districts({ groups, minSample, locale, t }: { groups: DistrictGroup[]; minSample: number; locale: Locale; t: T }) {
  const [selected, setSelected] = useState<string | null>(null);
  // A single district cannot be compared with anything.
  const usable = groups.filter((g) => g.districts.length > 1);
  const g = usable.find((x) => districtGroupKey(x) === selected) || [...usable].sort((a, b) => b.districts.length - a.districts.length)[0];
  const label = (x: DistrictGroup) =>
    [
      x.rooms ? t(`${x.rooms} xonali`, `${x.rooms}-комн.`) : getPropertyTypeLabel(x.property_type, locale),
      x.property_type === "new_build" ? getPropertyTypeLabel(x.property_type, locale) : "",
      x.deal_type === "rent" ? t("ijara", "аренда") : "",
      x.currency === "USD" ? "" : t("so‘m", "сум"),
    ]
      .filter(Boolean)
      .join(" · ");

  return (
    <Card
      title={t("Hududlar bo‘yicha narxlar", "Цены по районам")}
      hint={t(
        `Har bir nuqta bitta obyekt. Qora chiziq: ${minSample} va undan ko‘p obyekti bor hududning o‘rtacha narxi.`,
        `Каждая точка — один объект. Чёрная черта: средняя цена района, где объектов от ${minSample}.`
      )}
    >
      {!g ? (
        <Empty text={t("Hududlarni taqqoslash uchun ma’lumot yetarli emas", "Недостаточно данных для сравнения районов")} />
      ) : (
        <>
          <div className="mb-4 flex flex-wrap gap-1.5">
            {usable.map((x) => (
              <button
                key={districtGroupKey(x)}
                type="button"
                aria-pressed={x === g}
                onClick={() => setSelected(districtGroupKey(x))}
                className={`min-h-[32px] rounded-full px-3 text-xs font-semibold transition-colors ${
                  x === g ? "bg-[#167d4f] text-white" : "border border-slate-200 bg-white text-slate-700 hover:bg-slate-50"
                }`}
              >
                {label(x)}
              </button>
            ))}
          </div>
          <DistrictRows g={g} locale={locale} t={t} />
        </>
      )}
    </Card>
  );
}

function DistrictRows({ g, locale, t }: { g: DistrictGroup; locale: Locale; t: T }) {
  const all = g.districts.flatMap((d) => d.values);
  const min = Math.min(...all);
  const max = Math.max(...all);
  const unit = g.unit === "sotikh" ? t("sotix", "сотка") : t("m²", "м²");
  const format = (v: number) => `${money(v, g.currency, locale)}/${unit}`;
  const real = (d: DistrictPrice) => `${moneyRange(d.values[0], d.values[d.n - 1], g.currency, locale)}/${unit}`;
  const columns = "grid grid-cols-[6.5rem_minmax(0,1fr)] gap-x-3 sm:grid-cols-[9rem_minmax(0,1fr)_9.5rem]";
  const extremes = [
    { title: t("Eng qimmat hudud", "Самый дорогой район"), d: g.districts[0] },
    { title: t("Eng arzon hudud", "Самый дешёвый район"), d: g.districts[g.districts.length - 1] },
  ];
  return (
    <>
      <div className="mb-5 grid grid-cols-2 gap-3">
        {extremes.map(({ title, d }) => (
          <div key={title} className="rounded-2xl bg-slate-50 p-3.5">
            <div className="text-xs text-slate-600">{title}</div>
            <div className="mt-0.5 break-words text-base font-bold text-slate-900">{d.name[locale]}</div>
            <div className="text-xs text-slate-600">
              {d.avg !== null
                ? `${format(d.avg)} · ${t(`${d.n} ta obyekt o‘rtachasi`, `среднее по ${d.n} объектам`)}`
                : `${real(d)} · ${t(`${d.n} ta obyekt narxi`, `по объектам: ${d.n}`)}`}
            </div>
          </div>
        ))}
      </div>
      <ul className="space-y-2">
        {g.districts.map((d) => (
          <li key={d.key} className={`${columns} items-center`}>
            <span className="truncate text-xs font-semibold text-slate-900" title={d.name[locale]}>
              {d.name[locale]}
            </span>
            <DotStrip values={d.values} avg={d.avg} min={min} max={max} format={format} />
            <span className="col-start-2 text-[11px] text-slate-600 sm:col-start-3 sm:text-right">{d.avg !== null ? format(d.avg) : real(d)}</span>
          </li>
        ))}
      </ul>
    </>
  );
}

export function PriceChanges({ data, locale, t, onNavigate }: { data: WeeklyReportResponse; locale: Locale; t: T; onNavigate: () => void }) {
  const { report, series } = data;
  const lines = report.prices.rooms
    .map((x) => ({
      x,
      points: series.map((s) => ({
        label: dayMonth(s.week_start, locale),
        value: s.rooms.find((y) => sameGroup(x, y))?.avg_price ?? null,
      })),
    }))
    .filter((l) => l.points.filter((p) => p.value !== null).length > 1);
  return (
    <Card title={t("Narxlar o‘zgarishi", "Изменение цен")}>
      {lines.length > 0 ? (
        <div className="mb-6 grid gap-5 sm:grid-cols-2">
          {lines.map(({ x, points }) => (
            <div key={`${x.deal_type}${x.property_type}${x.rooms}${x.currency}`}>
              <div className="mb-1 flex items-baseline justify-between gap-2">
                <span className="text-xs text-slate-600">
                  {[
                    t(`${x.rooms} xonali, o‘rtacha`, `${x.rooms}-комн., средняя`),
                    x.deal_type === "rent" ? t("ijara", "аренда") : "",
                    x.property_type === "new_build" ? getPropertyTypeLabel(x.property_type, locale) : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
                <span className="text-sm font-bold text-slate-900">{x.avg_price !== null ? money(x.avg_price, x.currency, locale) : "–"}</span>
              </div>
              <PriceLine points={points} format={(v) => money(v, x.currency, locale)} />
              <div className="mt-1 flex justify-between text-[11px] text-slate-600">
                <span>{points[0].label}</span>
                <span>{points[points.length - 1].label}</span>
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="mb-5">
          <Empty
            text={t(
              "Haftalik taqqoslash uchun kamida ikkita hisobot kerak. Grafik keyingi haftadan chiqadi.",
              "Для сравнения по неделям нужно хотя бы два отчёта. График появится со следующей недели."
            )}
          />
        </div>
      )}
      <h4 className="mb-2 text-xs font-semibold text-slate-600">{t("Shu hafta narxi o‘zgargan obyektlar", "Объекты, у которых изменилась цена")}</h4>
      {report.prices.changes.length === 0 ? (
        <Empty text={t("Bu hafta hech bir obyekt narxi o‘zgarmagan", "На этой неделе цены объектов не менялись")} />
      ) : (
        <ul className="divide-y divide-slate-100">
          {report.prices.changes.map((c) => (
            <li key={c.id} className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2">
              <Link
                href={`/admin/properties/${encodeURIComponent(c.property_id)}`}
                onClick={onNavigate}
                className="min-w-0 break-words text-sm font-medium text-slate-900 hover:underline"
              >
                {c.title[locale]}
              </Link>
              <span className="flex flex-wrap items-baseline gap-x-2 text-xs text-slate-700">
                <span>
                  {money(c.from, c.currency, locale)} → <b className="text-slate-900">{money(c.to, c.currency, locale)}</b>
                </span>
                <PriceDelta now={c.to} prev={c.from} t={t} />
              </span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
