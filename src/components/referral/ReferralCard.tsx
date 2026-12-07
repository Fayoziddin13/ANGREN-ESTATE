"use client";

import React, { useEffect, useState } from "react";
import { Check, Copy, Gift, Share2, Users } from "lucide-react";
import { formatSum, monApi, type Locale } from "@/lib/monetization/client";

/**
 * Profile block of the referral programme. Shown only to a customer the admin issued a
 * referral link to (and only while the programme and the link are switched on): the link
 * (website and Telegram bot), how many people registered through it — Google and Telegram
 * separately — and the money: price of one referral × counted registrations, paid and to pay.
 * All numbers come from the server.
 */
export function ReferralCard({ locale }: { locale: Locale }) {
  const t = (uz: string, ru: string) => (locale === "uz" ? uz : ru);
  const [data, setData] = useState<any>(null);
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    monApi("/api/referrals", {}, locale).then((r) => {
      setData(r.ok && r.data?.data?.available ? r.data.data : null);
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

  const when =
    data.rule === "paid_listing"
      ? t("havolangiz orqali ro‘yxatdan o‘tgan odam pullik e’lon joylab, u moderatsiyadan o‘tganda", "когда зарегистрировавшийся по ссылке разместит платное объявление и оно пройдёт модерацию")
      : data.rule === "approved_listing"
        ? t("havolangiz orqali ro‘yxatdan o‘tgan odamning e’loni moderatsiyadan o‘tganda", "когда объявление зарегистрировавшегося по ссылке пройдёт модерацию")
        : t("havolangiz orqali Google yoki Telegram bilan ro‘yxatdan o‘tgan har bir yangi odam uchun", "за каждого нового человека, зарегистрировавшегося по ссылке через Google или Telegram");

  return (
    <section className="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm space-y-4" data-testid="referral-card">
      <div className="flex items-start gap-3">
        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-[#eaf5f0] text-[#167d4f]">
          <Gift className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h2 className="font-black text-slate-900">{t("Referal havolangiz", "Ваша реферальная ссылка")}</h2>
          <p className="text-xs leading-relaxed text-slate-500">
            {data.price_uzs > 0
              ? t(`${formatSum(data.price_uzs, locale)} — ${when}. Telegram orqali kelgan odam botda telefon raqamini yuborgandan keyin sanaladi.`,
                  `${formatSum(data.price_uzs, locale)} — ${when}. Пришедший через Telegram засчитывается после отправки номера в боте.`)
              : t("Havolangiz orqali ro‘yxatdan o‘tganlar shu yerda sanaladi.", "Здесь считаются зарегистрировавшиеся по вашей ссылке.")}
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
          <p className="flex items-center gap-1 text-[11px] text-slate-500"><Users className="h-3 w-3" /> {t("Sanalgan", "Засчитано")}</p>
          <p className="text-lg font-black text-[#167d4f]" data-testid="referral-card-counted">{data.stats.counted}</p>
          <p className="text-[10px] text-slate-500">Google {data.stats.counted_google} · Telegram {data.stats.counted_telegram}</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-[11px] text-slate-500">{t("Kutilmoqda", "Ожидают")}</p>
          <p className="text-lg font-black text-slate-900">{data.stats.waiting}</p>
          <p className="text-[10px] text-slate-500">{t("jami", "всего")} {data.stats.registered}</p>
        </div>
        <div className="rounded-2xl bg-slate-50 p-3">
          <p className="text-[11px] text-slate-500">{t("Hisoblangan", "Начислено")}</p>
          <p className="truncate text-sm font-black text-slate-900">{formatSum(data.rewards.earned_uzs, locale)}</p>
          <p className="truncate text-[10px] text-slate-500">{t("to‘langan", "выплачено")} {formatSum(data.rewards.paid_uzs, locale)}</p>
        </div>
        <div className="rounded-2xl bg-[#eaf5f0] p-3">
          <p className="text-[11px] text-[#167d4f]">{t("To‘lanadi", "К выплате")}</p>
          <p className="truncate text-sm font-black text-[#167d4f]">{formatSum(data.rewards.balance_uzs, locale)}</p>
        </div>
      </div>
    </section>
  );
}
