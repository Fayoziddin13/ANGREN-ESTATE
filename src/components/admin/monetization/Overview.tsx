"use client";

import React from "react";
import Link from "next/link";
import { ArrowRight, BadgePercent, CreditCard, Receipt, Settings2, Tag, Users } from "lucide-react";
import { formatSum, type Locale } from "@/lib/monetization/client";
import { Loading, MONETIZATION_SECTIONS, Notice, Panel, Stat, useAdminData, useT } from "./shared";

const ICONS = { karta: CreditCard, stiker: Tag, tolov: Settings2, promokod: BadgePercent, referal: Users, chek: Receipt } as const;

/** Landing page of «Монетизация»: revenue, what needs attention and the six sections. */
export function MonetizationOverview({ locale }: { locale: Locale }) {
  const t = useT(locale);
  const { data, error } = useAdminData<any>("stats", locale);

  return (
    <div className="space-y-4" data-testid="mon-overview">
      {error && <Notice notice={{ ok: false, text: error }} />}
      {!data && !error ? (
        <Loading />
      ) : data ? (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Stat label={t("Bugun (sof)", "Сегодня (чистыми)")} value={formatSum(data.revenue.today.net, locale)} />
            <Stat label={t("7 kun (sof)", "7 дней (чистыми)")} value={formatSum(data.revenue.last_7_days.net, locale)} />
            <Stat label={t("30 kun (sof)", "30 дней (чистыми)")} value={formatSum(data.revenue.last_30_days.net, locale)} />
            <Stat label={t("Jami (sof)", "Всего (чистыми)")} value={formatSum(data.revenue.all_time.net, locale)} tone="green" />
          </div>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
            <Stat label={t("Chek tekshirish kerak", "Чеки на проверку")} value={data.counts.payments_to_review} tone={data.counts.payments_to_review ? "amber" : "default"} />
            <Stat label={t("Moderatsiyada", "На модерации")} value={data.counts.pending_review} />
            <Stat label={t("To‘lov kutmoqda", "Ждут оплаты")} value={data.counts.awaiting_payment} />
            <Stat label={t("Tuzatishda", "На исправлении")} value={data.counts.revision_required} />
            <Stat label={t("Faol stikerlar", "Активные стикеры")} value={data.counts.stickers_running} />
            <Stat label={t("Ochiq qaytarishlar", "Открытые возвраты")} value={data.counts.refunds_open + data.counts.refunds_manual} tone={data.counts.refunds_open + data.counts.refunds_manual ? "rose" : "default"} />
          </div>
        </>
      ) : null}

      <Panel title={t("Bo‘limlar", "Разделы")}>
        <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
          {MONETIZATION_SECTIONS.map((s) => {
            const Icon = ICONS[s.slug];
            return (
              <li key={s.slug}>
                <Link
                  href={`/admin/monetizatsiya/${s.slug}`}
                  className="group flex h-full items-center gap-3 rounded-2xl border border-slate-200 bg-white p-3.5 transition hover:border-[#167d4f]/50 hover:shadow-sm"
                >
                  <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[#eaf5f0] text-[#167d4f]">
                    <Icon className="h-5 w-5" />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-sm font-black text-slate-900">{s.label[locale]}</span>
                    <span className="block truncate text-[11px] text-slate-500">{s.hint[locale]}</span>
                  </span>
                  <ArrowRight className="h-4 w-4 shrink-0 text-slate-300 transition group-hover:translate-x-0.5 group-hover:text-[#167d4f]" />
                </Link>
              </li>
            );
          })}
        </ul>
      </Panel>
    </div>
  );
}
