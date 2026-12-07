"use client";

import React, { useEffect, useState } from "react";
import { Check, Copy, Gift, Share2, Users } from "lucide-react";
import { formatSum, monApi, type Locale } from "@/lib/monetization/client";

/**
 * Profile block of the referral programme: the customer's own link (website and Telegram),
 * how many people joined, how many qualified, and the reward balance. Shown only when the
 * admin has switched the programme on; all numbers come from the server.
 */
export function ReferralCard({ locale }: { locale: Locale }) {
  const t = (uz: string, ru: string) => (locale === "uz" ? uz : ru);
  const [data, setData] = useState<any>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    monApi("/api/referrals", {}, locale).then((r) => {
      if (r.ok && r.data?.data?.available) setData(r.data.data);
    });
  }, [locale]);

  if (!data) return null;

  const copy = async (key: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(key);
      setTimeout(() => setCopied(null), 1800);
    } catch {}
  };
  const share = async () => {
    const text = t("ANGREN ESTATE — Angrendagi ko‘chmas mulk e’lonlari", "ANGREN ESTATE — объявления о недвижимости в Ангрене");
    if (typeof navigator !== "undefined" && (navigator as any).share) {
      try {
        await (navigator as any).share({ title: "ANGREN ESTATE", text, url: data.links.web });
        return;
      } catch {}
    }
    copy("web", data.links.web);
  };
  const rule =
    data.rules.qualify === "paid_listing"
      ? t("taklif qilgan odamingiz pullik e’lon joylab, u moderatsiyadan o‘tganda", "когда приглашённый разместит платное объявление и оно пройдёт модерацию")
      : t("taklif qilgan odamingizning e’loni moderatsiyadan o‘tganda", "когда объявление приглашённого пройдёт модерацию");

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm space-y-4" data-testid="referral-card">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#eaf5f0] text-[#167d4f]">
          <Gift className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h2 className="font-black text-slate-900">{t("Do‘stlarni taklif qiling", "Пригласите друзей")}</h2>
          <p className="text-xs leading-relaxed text-slate-500">
            {data.rules.reward_uzs > 0
              ? t(`Mukofot ${formatSum(data.rules.reward_uzs, locale)} — ${rule}. Havolani ochish yoki ro‘yxatdan o‘tish uchun mukofot berilmaydi.`,
                  `Вознаграждение ${formatSum(data.rules.reward_uzs, locale)} — ${rule}. За переход по ссылке или регистрацию вознаграждения нет.`)
              : t("Havolangiz orqali kelganlar sizning takliflaringiz ro‘yxatida ko‘rinadi.", "Пришедшие по вашей ссылке отображаются в списке приглашений.")}
          </p>
        </div>
      </div>

      <div className="space-y-2">
        {([["web", t("Sayt havolasi", "Ссылка на сайт"), data.links.web], ["telegram", t("Telegram bot havolasi", "Ссылка на бота"), data.links.telegram]] as const).map(([key, label, url]) => (
          <div key={key} className="flex min-w-0 items-center gap-2 rounded-2xl border border-slate-200 bg-slate-50 p-2 pl-3">
            <div className="min-w-0 flex-1">
              <p className="text-[10px] font-bold uppercase tracking-wide text-slate-400">{label}</p>
              <p className="truncate font-mono text-xs text-slate-800">{url}</p>
            </div>
            <button type="button" onClick={() => copy(key, url)} className="inline-flex shrink-0 items-center gap-1 rounded-xl bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 border border-slate-200" aria-label={t("Nusxa olish", "Копировать")}>
              {copied === key ? <Check className="h-3.5 w-3.5 text-[#167d4f]" /> : <Copy className="h-3.5 w-3.5" />}
              <span className="hidden min-[380px]:inline">{copied === key ? t("Nusxalandi", "Скопировано") : t("Nusxa", "Копия")}</span>
            </button>
          </div>
        ))}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-slate-500">{t("Kodingiz", "Ваш код")}: <b className="font-mono text-slate-800">{data.code}</b></p>
          <button type="button" onClick={share} className="inline-flex items-center gap-1.5 rounded-xl bg-[#167d4f] px-3 py-2 text-xs font-bold text-white">
            <Share2 className="h-3.5 w-3.5" /> {t("Ulashish", "Поделиться")}
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="flex items-center gap-1 text-[11px] text-slate-500"><Users className="h-3 w-3" /> {t("Taklif qilingan", "Приглашено")}</p>
          <p className="text-lg font-black text-slate-900">{data.stats.invited}</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-[11px] text-slate-500">{t("Muvaffaqiyatli", "Успешных")}</p>
          <p className="text-lg font-black text-[#167d4f]">{data.stats.qualified}</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-[11px] text-slate-500">{t("Tekshiruvda", "На проверке")}</p>
          <p className="truncate text-sm font-black text-amber-700">{formatSum(data.rewards.pending_uzs, locale)}</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-[11px] text-slate-500">{t("Balans (to‘lanadi)", "Баланс (к выплате)")}</p>
          <p className="truncate text-sm font-black text-slate-900">{formatSum(data.rewards.balance_uzs, locale)}</p>
        </div>
      </div>
      {data.rewards.paid_uzs > 0 && (
        <p className="text-[11px] text-slate-500">{t("Jami to‘langan", "Всего выплачено")}: <b>{formatSum(data.rewards.paid_uzs, locale)}</b></p>
      )}
    </section>
  );
}
