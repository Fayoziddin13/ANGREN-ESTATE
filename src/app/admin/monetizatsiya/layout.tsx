"use client";

import React from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { Coins } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { MONETIZATION_SECTIONS } from "@/components/admin/monetization/shared";

/** «Монетизация»: one admin menu with six subsections (card, stickers, payment, promo codes, referrals, receipts), labelled in the admin's language. */
export default function MonetizationLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname() || "";
  const { locale } = useLanguage();
  const active = MONETIZATION_SECTIONS.find((s) => pathname.startsWith(`/admin/monetizatsiya/${s.slug}`));
  const t = (uz: string, ru: string) => (locale === "ru" ? ru : uz);

  return (
    <div className="mx-auto w-full max-w-7xl space-y-4 p-4 pb-16 sm:p-6 lg:p-8">
      <div className="flex flex-wrap items-center gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border border-[#dee8e3] bg-[#eaf5f0]/60 text-[#167d4f]">
          <Coins className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h1 className="text-xl font-black text-slate-900 sm:text-2xl">
            {t("Monetizatsiya", "Монетизация")}{active ? <span className="text-slate-400"> · {active.label[locale === "ru" ? "ru" : "uz"]}</span> : null}
          </h1>
          <p className="text-xs text-slate-500">
            {active ? active.hint[locale === "ru" ? "ru" : "uz"] : t("Karta, stikerlar, narxlar, promokodlar, referallar va cheklar", "Карта, стикеры, цены, промокоды, рефералы и чеки")}
          </p>
        </div>
      </div>
      <nav aria-label={t("Monetizatsiya", "Монетизация")} className="-mx-4 px-4 sm:mx-0 sm:px-0">
        <ul className="flex flex-wrap gap-1.5 pb-0.5">
          <li className="shrink-0">
            <Link
              href="/admin/monetizatsiya"
              aria-current={!active ? "page" : undefined}
              className={`inline-flex items-center rounded-xl border px-3.5 py-2 text-xs font-bold transition ${!active ? "border-[#167d4f] bg-[#167d4f] text-white shadow-sm" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"}`}
            >
              {t("Umumiy", "Обзор")}
            </Link>
          </li>
          {MONETIZATION_SECTIONS.map((s) => {
            const on = active?.slug === s.slug;
            return (
              <li key={s.slug} className="shrink-0">
                <Link
                  href={`/admin/monetizatsiya/${s.slug}`}
                  data-testid={`mon-nav-${s.slug}`}
                  aria-current={on ? "page" : undefined}
                  className={`inline-flex items-center rounded-xl border px-3.5 py-2 text-xs font-bold transition ${on ? "border-[#167d4f] bg-[#167d4f] text-white shadow-sm" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"}`}
                >
                  {s.label[locale === "ru" ? "ru" : "uz"]}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      {children}
    </div>
  );
}
