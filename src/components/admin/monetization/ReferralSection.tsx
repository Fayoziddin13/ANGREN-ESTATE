"use client";

import React, { useEffect, useState } from "react";
import { Banknote, Check, Save, X } from "lucide-react";
import { formatDate, formatSum, type Locale } from "@/lib/monetization/client";
import { Empty, Field, Loading, MoneyInput, Notice, Panel, Stat, Toggle, adminApi, btnDanger, btnPrimary, btnSecondary, inputCls, useAdminData, useNotice, usePrompt, useT } from "./shared";

/**
 * «Рефералка»: referral rules, invited accounts and the reward approval / payout process.
 * Nothing is credited for opening a link or registering: a reward is created only when the
 * invited account's listing is approved by moderation (rule below) and the database fraud
 * checks pass; the admin approves it (balance) and then marks it paid with a reference.
 */

interface Settings {
  referral_enabled?: boolean;
  referral_reward_uzs?: number;
  referral_qualify?: "approved_listing" | "paid_listing";
  referral_min_paid_uzs?: number;
  referral_attach_window_days?: number;
}

const REASONS: Record<string, [string, string]> = {
  same_phone_as_referrer: ["Taklif qiluvchi bilan bir xil telefon", "Тот же телефон, что у пригласившего"],
  phone_already_rewarded: ["Bu telefon uchun mukofot berilgan", "За этот телефон уже было вознаграждение"],
  referrer_inactive: ["Taklif qiluvchi bloklangan", "Пригласивший заблокирован"],
};

export function ReferralSection({ locale }: { locale: Locale }) {
  const t = useT(locale);
  const settings = useAdminData<Settings>("settings", locale);
  const overview = useAdminData<any>("referrals", locale);
  const { notice, show, clear } = useNotice();
  const prompt = usePrompt();
  const [form, setForm] = useState<Required<Settings> | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"rewards" | "referrals">("rewards");

  useEffect(() => {
    const s = settings.data;
    if (!s) return;
    setForm({
      referral_enabled: Boolean(s.referral_enabled),
      referral_reward_uzs: Number(s.referral_reward_uzs || 0),
      referral_qualify: s.referral_qualify === "paid_listing" ? "paid_listing" : "approved_listing",
      referral_min_paid_uzs: Number(s.referral_min_paid_uzs || 0),
      referral_attach_window_days: Number(s.referral_attach_window_days || 7),
    });
  }, [settings.data]);

  const deployed = settings.data ? settings.data.referral_enabled !== undefined : true;

  async function saveSettings() {
    if (!form) return;
    setBusy(true);
    clear();
    const r = await adminApi("settings", { method: "PATCH", body: JSON.stringify(form) }, locale);
    setBusy(false);
    show(r.ok, r.ok ? t("Referal qoidalari saqlandi", "Правила рефералки сохранены") : r.message || "error");
    settings.reload();
  }

  async function decide(id: string, action: "approve" | "reject" | "pay") {
    let note: string | null = null;
    let payout: string | null = null;
    if (action === "reject") {
      note = await prompt.ask({ title: t("Mukofotni rad etish", "Отклонить вознаграждение"), label: t("Sabab", "Причина"), confirmText: t("Rad etish", "Отклонить"), cancelText: t("Bekor qilish", "Отмена"), danger: true });
      if (!note) return;
    }
    if (action === "pay") {
      payout = await prompt.ask({
        title: t("To‘langan deb belgilash", "Отметить выплату"),
        label: t("To‘lov raqami / izoh (bank o‘tkazmasi)", "Номер перевода / комментарий"),
        placeholder: "Click / Payme / P2P …",
        confirmText: t("To‘landi", "Выплачено"),
        cancelText: t("Bekor qilish", "Отмена"),
      });
      if (!payout) return;
    }
    clear();
    const r = await adminApi(`referral-rewards/${id}/${action}`, { method: "POST", body: JSON.stringify({ note, payout_ref: payout }) }, locale);
    show(
      r.ok,
      r.ok
        ? action === "approve"
          ? t("Tasdiqlandi — balansga qo‘shildi", "Одобрено — зачислено на баланс")
          : action === "pay"
            ? t("To‘langan deb belgilandi", "Отмечено как выплачено")
            : t("Rad etildi", "Отклонено")
        : r.message || "error"
    );
    overview.reload();
  }

  if (!settings.data) return settings.error ? <Notice notice={{ ok: false, text: settings.error }} /> : <Loading />;
  if (!deployed) {
    return (
      <Panel title={t("Referal dasturi", "Реферальная программа")}>
        <Empty>{t("Referal dasturi uchun ma’lumotlar bazasi migratsiyasi hali qo‘llanmagan.", "Для реферальной программы ещё не применена миграция базы данных.")}</Empty>
      </Panel>
    );
  }
  const stats = overview.data?.stats;

  return (
    <div className="space-y-4" data-testid="mon-referrals">
      <Notice notice={notice} onClose={clear} />
      {prompt.node}
      <div className="grid gap-4 xl:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]">
        <Panel title={t("Qoidalar", "Правила")} subtitle={t("Faqat yangi foydalanuvchi bir marta biriktiriladi. Havolani ochish yoki ro‘yxatdan o‘tish uchun pul berilmaydi.", "Привязывается только новый пользователь, один раз. За переход по ссылке или регистрацию ничего не начисляется.")}>
          {form && (
            <div className="space-y-3">
              <Toggle testId="referral-enabled" checked={form.referral_enabled} onChange={(v) => setForm({ ...form, referral_enabled: v })} label={t("Referal dasturi yoqilgan", "Реферальная программа включена")} />
              <Field label={t("Mukofot (1 ta muvaffaqiyatli taklif)", "Вознаграждение (1 успешное приглашение)")} hint={t("0 = kuzatiladi, mukofot berilmaydi", "0 = учитывается, без вознаграждения")}>
                <MoneyInput testId="referral-reward" value={String(form.referral_reward_uzs)} onChange={(v) => setForm({ ...form, referral_reward_uzs: Number(v || 0) })} />
              </Field>
              <Field label={t("Shart (qualifying event)", "Условие (квалифицирующее событие)")}>
                <select className={inputCls} value={form.referral_qualify} onChange={(e) => setForm({ ...form, referral_qualify: e.target.value as any })}>
                  <option value="approved_listing">{t("Taklif qilingan foydalanuvchining e’loni moderatsiyadan o‘tdi", "Объявление приглашённого одобрено модерацией")}</option>
                  <option value="paid_listing">{t("…va bu e’lon pullik bo‘lib, to‘langan", "…и это объявление платное и оплачено")}</option>
                </select>
              </Field>
              {form.referral_qualify === "paid_listing" && (
                <Field label={t("Minimal to‘lov summasi", "Минимальная сумма оплаты")}>
                  <MoneyInput value={String(form.referral_min_paid_uzs)} onChange={(v) => setForm({ ...form, referral_min_paid_uzs: Number(v || 0) })} />
                </Field>
              )}
              <Field label={t("Biriktirish muddati (kun)", "Срок привязки (дней)")} hint={t("Hisob shuncha kundan eski bo‘lsa, taklif qabul qilinmaydi (1–90).", "Если аккаунт старше, приглашение не принимается (1–90).")}>
                <input type="number" min={1} max={90} className={inputCls} value={form.referral_attach_window_days} onChange={(e) => setForm({ ...form, referral_attach_window_days: Math.max(1, Math.min(90, Number(e.target.value) || 1)) })} />
              </Field>
              <p className="rounded-xl bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-500">
                {t(
                  "Himoya: o‘zini taklif qilish, aylanma takliflar, bir xil telefonli hisoblar, eski va avval e’lon bergan hisoblar rad etiladi; Telegram orqali tasdiqlangan telefon talab qilinadi; bitta taklif uchun bitta mukofot.",
                  "Защита: самоприглашение, встречные приглашения, аккаунты с тем же телефоном, старые аккаунты и аккаунты с объявлениями отклоняются; нужен телефон, подтверждённый Telegram; одно вознаграждение на приглашение."
                )}
              </p>
              <button type="button" data-testid="referral-save" className={`${btnPrimary} w-full`} disabled={busy} onClick={saveSettings}>
                <Save className="h-4 w-4" /> {t("Saqlash", "Сохранить")}
              </button>
            </div>
          )}
        </Panel>

        <div className="min-w-0 space-y-4">
          {overview.error && <Notice notice={{ ok: false, text: overview.error }} />}
          {stats && (
            <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
              <Stat label={t("Taklif qilinganlar", "Приглашено")} value={stats.referrals} />
              <Stat label={t("Muvaffaqiyatli", "Успешных")} value={stats.qualified} tone="green" />
              <Stat label={t("Tasdiq kutilmoqda", "Ждут одобрения")} value={formatSum(stats.pending_uzs, locale)} tone="amber" />
              <Stat label={t("To‘lanishi kerak", "К выплате")} value={formatSum(stats.approved_unpaid_uzs, locale)} tone="rose" />
            </div>
          )}
          <Panel
            actions={
              <div className="flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-bold">
                {(["rewards", "referrals"] as const).map((k) => (
                  <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}
                    className={`rounded-lg px-3 py-1 ${tab === k ? "bg-white text-[#167d4f] shadow-xs" : "text-slate-500"}`}>
                    {k === "rewards" ? t("Mukofotlar", "Вознаграждения") : t("Takliflar", "Приглашения")}
                  </button>
                ))}
              </div>
            }
            title={tab === "rewards" ? t("Mukofotlar", "Вознаграждения") : t("Takliflar", "Приглашения")}
            subtitle={stats ? `${t("Jami to‘langan", "Всего выплачено")}: ${formatSum(stats.paid_uzs, locale)}` : undefined}
          >
            {!overview.data ? (
              <Loading />
            ) : tab === "rewards" ? (
              overview.data.rewards.length === 0 ? (
                <Empty>{t("Hali mukofot yo‘q", "Вознаграждений пока нет")}</Empty>
              ) : (
                <ul className="space-y-2.5">
                  {overview.data.rewards.map((w: any) => (
                    <li key={w.id} data-testid={`reward-${w.id}`} className="rounded-2xl border border-slate-200 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="truncate text-sm font-black text-slate-900">{w.referrer?.name || w.referrer?.phone || w.account_id.slice(0, 8)}</p>
                          <p className="text-[11px] text-slate-500">
                            {formatDate(w.created_at, locale)}
                            {w.referrer?.phone ? ` · ${w.referrer.phone}` : ""}
                            {w.referrer?.telegram ? ` · @${w.referrer.telegram}` : ""}
                          </p>
                        </div>
                        <div className="flex items-center gap-2">
                          <b className="text-sm text-slate-900">{formatSum(w.amount_uzs, locale)}</b>
                          <RewardPill status={w.status} t={t} />
                        </div>
                      </div>
                      {(w.decision_note || w.payout_ref) && (
                        <p className="mt-1.5 break-words text-[11px] text-slate-500">
                          {w.decision_note && `${t("Izoh", "Комментарий")}: ${w.decision_note}`}
                          {w.payout_ref && ` · ${t("To‘lov", "Выплата")}: ${w.payout_ref} (${formatDate(w.paid_at, locale)})`}
                        </p>
                      )}
                      {(w.status === "pending" || w.status === "approved") && (
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          {w.status === "pending" && (
                            <>
                              <button type="button" className={btnPrimary} onClick={() => decide(w.id, "approve")}><Check className="h-3.5 w-3.5" /> {t("Tasdiqlash", "Одобрить")}</button>
                              <button type="button" className={btnDanger} onClick={() => decide(w.id, "reject")}><X className="h-3.5 w-3.5" /> {t("Rad etish", "Отклонить")}</button>
                            </>
                          )}
                          {w.status === "approved" && (
                            <button type="button" className={btnSecondary} onClick={() => decide(w.id, "pay")}><Banknote className="h-3.5 w-3.5" /> {t("To‘landi deb belgilash", "Отметить выплату")}</button>
                          )}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )
            ) : overview.data.referrals.length === 0 ? (
              <Empty>{t("Hali taklif yo‘q", "Приглашений пока нет")}</Empty>
            ) : (
              <ul className="space-y-2">
                {overview.data.referrals.map((r: any) => (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 p-3 text-xs">
                    <div className="min-w-0">
                      <p className="truncate font-bold text-slate-900">
                        {r.referrer?.name || r.referrer?.phone || "—"} <span className="text-slate-400">→</span> {r.referred?.name || r.referred?.phone || "—"}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {formatDate(r.created_at, locale)} · {r.code} · {r.channel}
                        {r.status_reason ? ` · ${REASONS[r.status_reason]?.[locale === "uz" ? 0 : 1] || r.status_reason}` : ""}
                      </p>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${r.status === "qualified" ? "bg-emerald-50 text-emerald-700" : r.status === "rejected" ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600"}`}>
                      {r.status === "qualified" ? t("Muvaffaqiyatli", "Успешно") : r.status === "rejected" ? t("Rad etilgan", "Отклонено") : t("Kutilmoqda", "Ожидает")}
                    </span>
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

function RewardPill({ status, t }: { status: string; t: (uz: string, ru: string) => string }) {
  const map: Record<string, [string, string, string]> = {
    pending: ["Tasdiq kutilmoqda", "Ждёт одобрения", "bg-amber-50 text-amber-700"],
    approved: ["Balansda (to‘lanmagan)", "На балансе (не выплачено)", "bg-sky-50 text-sky-700"],
    paid: ["To‘langan", "Выплачено", "bg-emerald-50 text-emerald-700"],
    rejected: ["Rad etilgan", "Отклонено", "bg-rose-50 text-rose-700"],
  };
  const m = map[status] || [status, status, "bg-slate-100 text-slate-600"];
  return <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${m[2]}`}>{t(m[0], m[1])}</span>;
}
