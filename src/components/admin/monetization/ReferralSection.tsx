"use client";

import React, { useEffect, useMemo, useState } from "react";
import { Banknote, Check, CheckCircle2, Copy, Link2, ListChecks, Plus, Power, Save, Search, SlidersHorizontal, Trash2, UserPlus, Users, Wallet, X } from "lucide-react";
import { formatDate, formatSum, type Locale } from "@/lib/monetization/client";
import {
  Empty, Field, Loading, MoneyInput, Notice, Panel, Stat, Toggle, adminApi, btnDanger, btnPrimary, btnSecondary, inputCls,
  useAdminData, useNotice, usePrompt, useT,
} from "./shared";

/**
 * «Рефералка» (owner model 2026-12-07): the admin creates a referral link for one customer
 * (Google or Telegram account). Every person who registers through that link — with Google,
 * or with Telegram after sharing the phone — is counted for the link owner; the owner earns
 * the price of one referral × the number of counted registrations. The admin pays it out
 * and records the transfer; a fake registration can be cancelled before payout.
 * Only new accounts count, once; self / same-phone referrals are refused by the database.
 */

interface Settings {
  referral_enabled?: boolean;
  referral_reward_uzs?: number;
  referral_qualify?: "registration" | "approved_listing" | "paid_listing";
  referral_min_paid_uzs?: number;
  referral_attach_window_days?: number;
}

const REASONS: Record<string, [string, string]> = {
  same_phone_as_referrer: ["Havola egasi bilan bir xil telefon", "Тот же телефон, что у владельца ссылки"],
  phone_already_rewarded: ["Bu telefon avval sanalgan", "Этот телефон уже засчитан"],
  referrer_inactive: ["Havola egasi bloklangan", "Владелец ссылки заблокирован"],
  account_blocked: ["Hisob bloklangan", "Аккаунт заблокирован"],
  self_referral: ["O‘zini taklif qilgan", "Самоприглашение"],
  circular: ["O‘zaro taklif", "Взаимное приглашение"],
  account_too_old: ["Eski hisob", "Старый аккаунт"],
  existing_customer: ["Avval ro‘yxatdan o‘tgan", "Уже был зарегистрирован"],
};

const PROVIDER: Record<string, [string, string, string]> = {
  google: ["Google", "Google", "bg-sky-50 text-sky-700"],
  telegram: ["Telegram", "Telegram", "bg-[#e7f5fc] text-[#1c8ac0]"],
  telegram_unverified: ["Telegram (raqam yo‘q)", "Telegram (без номера)", "bg-slate-100 text-slate-500"],
  unknown: ["—", "—", "bg-slate-100 text-slate-500"],
};

function copyText(text: string) {
  try {
    navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function ReferralSection({ locale }: { locale: Locale }) {
  const t = useT(locale);
  const settings = useAdminData<Settings>("settings", locale);
  const overview = useAdminData<any>("referrals", locale);
  const accounts = useAdminData<any[]>("accounts", locale);
  const { notice, show, clear } = useNotice();
  const prompt = usePrompt();
  const [form, setForm] = useState<Required<Settings> | null>(null);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState<"links" | "registrations">("links");
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const [copied, setCopied] = useState<string | null>(null);

  useEffect(() => {
    const s = settings.data;
    if (!s) return;
    setForm({
      referral_enabled: Boolean(s.referral_enabled),
      referral_reward_uzs: Number(s.referral_reward_uzs || 0),
      referral_qualify: s.referral_qualify === "paid_listing" || s.referral_qualify === "approved_listing" ? s.referral_qualify : "registration",
      referral_min_paid_uzs: Number(s.referral_min_paid_uzs || 0),
      referral_attach_window_days: Number(s.referral_attach_window_days || 7),
    });
  }, [settings.data]);

  const deployed = !overview.error || !/migrat|недоступ|mavjud emas/i.test(overview.error);
  const linkOwners = useMemo(() => new Set((overview.data?.links || []).map((l: any) => l.account_id)), [overview.data]);
  const candidates = useMemo(() => {
    const q = query.trim().toLowerCase();
    const list = (accounts.data || []).filter((a: any) => a.status === "active" && !linkOwners.has(a.id));
    if (!q) return list.slice(0, 8);
    return list
      .filter((a: any) =>
        [a.display_name, ...(a.customer_identities || []).flatMap((i: any) => [i.phone_e164, i.email, i.telegram_username])]
          .filter(Boolean)
          .some((v: string) => String(v).toLowerCase().includes(q))
      )
      .slice(0, 8);
  }, [accounts.data, query, linkOwners]);

  async function saveSettings() {
    if (!form) return;
    setBusy(true);
    clear();
    const r = await adminApi("settings", { method: "PATCH", body: JSON.stringify(form) }, locale);
    setBusy(false);
    show(r.ok, r.ok ? t("Referal qoidalari saqlandi", "Правила рефералки сохранены") : r.message || "error");
    settings.reload();
    overview.reload();
  }

  async function issue() {
    if (!picked) return;
    setBusy(true);
    clear();
    const r = await adminApi("referral-codes", { method: "POST", body: JSON.stringify({ account_id: picked, note }) }, locale);
    setBusy(false);
    show(r.ok, r.ok ? t(`Havola yaratildi: ${r.data?.code}`, `Ссылка создана: ${r.data?.code}`) : r.message || "error");
    if (r.ok) {
      setPicked(null);
      setNote("");
      setQuery("");
    }
    overview.reload();
  }

  async function toggleLink(l: any) {
    clear();
    const r = await adminApi(`referral-codes/${l.account_id}/${l.is_active ? "deactivate" : "activate"}`, { method: "POST", body: "{}" }, locale);
    show(r.ok, r.ok ? (l.is_active ? t("Havola to‘xtatildi", "Ссылка остановлена") : t("Havola yoqildi", "Ссылка включена")) : r.message || "error");
    overview.reload();
  }

  /** Only an unused link can be deleted (the server checks it too); a used one keeps its history. */
  const linkUsed = (l: any) => Number(l.registered || 0) > 0 || Number(l.earned_uzs || 0) > 0 || Number(l.paid_uzs || 0) > 0;

  async function deleteLink(l: any) {
    clear();
    if (!window.confirm(t(`${l.code} havolasi butunlay o‘chirilsinmi? Bu amalni qaytarib bo‘lmaydi; kerak bo‘lsa, shu foydalanuvchiga yangi havola yaratish mumkin.`,
                          `Удалить ссылку ${l.code} навсегда? Это действие нельзя отменить; при необходимости этому пользователю можно создать новую ссылку.`))) return;
    const r = await adminApi(`referral-codes/${l.account_id}`, { method: "DELETE" }, locale);
    show(r.ok, r.ok ? t("Havola o‘chirildi", "Ссылка удалена") : r.message || "error");
    overview.reload();
    accounts.reload();
  }

  async function pay(l: any) {
    const ref = await prompt.ask({
      title: t(`To‘lov: ${formatSum(l.balance_uzs, locale)}`, `Выплата: ${formatSum(l.balance_uzs, locale)}`),
      label: t("Pul o‘tkazilganidan keyin: o‘tkazma raqami / izoh", "После перевода: номер перевода / комментарий"),
      placeholder: "Click / Payme / P2P …",
      confirmText: t("To‘landi", "Выплачено"),
      cancelText: t("Bekor qilish", "Отмена"),
    });
    if (!ref) return;
    clear();
    const r = await adminApi(`referral-accounts/${l.account_id}/pay`, { method: "POST", body: JSON.stringify({ payout_ref: ref }) }, locale);
    show(r.ok, r.ok ? t(`To‘landi: ${formatSum(r.data?.paid_uzs, locale)}`, `Выплачено: ${formatSum(r.data?.paid_uzs, locale)}`) : r.message || "error");
    overview.reload();
  }

  async function cancelRegistration(row: any) {
    if (!row.reward) return;
    const reason = await prompt.ask({
      title: t("Ro‘yxatdan o‘tishni bekor qilish", "Отменить регистрацию"),
      label: t("Sabab (masalan: soxta hisob)", "Причина (например: фейковый аккаунт)"),
      confirmText: t("Bekor qilish", "Отменить"),
      cancelText: t("Ortga", "Назад"),
      danger: true,
    });
    if (!reason) return;
    clear();
    const r = await adminApi(`referral-rewards/${row.reward.id}/reject`, { method: "POST", body: JSON.stringify({ note: reason }) }, locale);
    show(r.ok, r.ok ? t("Bekor qilindi — balansdan ayirildi", "Отменено — снято с баланса") : r.message || "error");
    overview.reload();
  }

  const copy = (key: string, text: string) => {
    if (copyText(text)) {
      setCopied(key);
      setTimeout(() => setCopied(null), 1500);
    }
  };

  if (!settings.data) return settings.error ? <Notice notice={{ ok: false, text: settings.error }} /> : <Loading />;
  if (!deployed) {
    return (
      <Panel icon={Users} title={t("Referal dasturi", "Реферальная программа")}>
        <Empty>{t("Referal havolalari uchun ma’lumotlar bazasi migratsiyasi hali qo‘llanmagan.", "Для реферальных ссылок ещё не применена миграция базы данных.")}</Empty>
      </Panel>
    );
  }
  const stats = overview.data?.stats;
  const price = form?.referral_reward_uzs ?? 0;

  return (
    <div className="space-y-4" data-testid="mon-referrals">
      <Notice notice={notice} onClose={clear} />
      {prompt.node}

      {stats && (
        <div className="mon-stagger grid grid-cols-2 gap-3 lg:grid-cols-5">
          <Stat icon={Link2} label={t("Faol havolalar", "Активные ссылки")} value={`${stats.active_links} / ${stats.links}`} />
          <Stat icon={UserPlus} label={t("Ro‘yxatdan o‘tganlar", "Зарегистрировались")} value={stats.registered} />
          <Stat icon={CheckCircle2} label={t("Sanalgan", "Засчитано")} value={stats.counted} tone="green" />
          <Stat icon={Wallet} label={t("To‘lanishi kerak", "К выплате")} value={formatSum(stats.to_pay_uzs, locale)} tone="rose" />
          <Stat icon={Banknote} label={t("To‘langan", "Выплачено")} value={formatSum(stats.paid_uzs, locale)} />
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-[minmax(280px,360px)_minmax(0,1fr)] items-start">
        <div className="min-w-0 space-y-4">
          <Panel icon={SlidersHorizontal} title={t("Qoidalar", "Правила")}>
            {form && (
              <div className="space-y-3">
                <Toggle testId="referral-enabled" checked={form.referral_enabled} onChange={(v) => setForm({ ...form, referral_enabled: v })} label={t("Referal dasturi yoqilgan", "Реферальная программа включена")} />
                <Field label={t("1 ta referal narxi", "Цена 1 реферала")} hint={t("Havola egasi oladi: narx × sanalgan ro‘yxatdan o‘tganlar soni", "Владелец ссылки получает: цена × число засчитанных регистраций")}>
                  <MoneyInput testId="referral-reward" value={String(form.referral_reward_uzs)} onChange={(v) => setForm({ ...form, referral_reward_uzs: Number(v || 0) })} />
                </Field>
                <Field label={t("Qachon sanaladi", "Когда засчитывается")} hint={form.referral_qualify === "registration" ? t("Havola orqali Google yoki Telegram bilan ro‘yxatdan o‘tgan har bir yangi odam.", "Каждый новый человек, зарегистрировавшийся по ссылке через Google или Telegram.") : undefined}>
                  <select className={inputCls} value={form.referral_qualify} onChange={(e) => setForm({ ...form, referral_qualify: e.target.value as any })} data-testid="referral-rule">
                    <option value="registration">{t("Ro‘yxatdan o‘tganda", "При регистрации")}</option>
                    <option value="approved_listing">{t("E’loni tasdiqlanganda", "Когда одобрено объявление")}</option>
                    <option value="paid_listing">{t("Pullik e’loni to‘langanda", "Когда оплачено платное объявление")}</option>
                  </select>
                </Field>
                {form.referral_qualify === "paid_listing" && (
                  <Field label={t("Minimal to‘lov summasi", "Минимальная сумма оплаты")}>
                    <MoneyInput value={String(form.referral_min_paid_uzs)} onChange={(v) => setForm({ ...form, referral_min_paid_uzs: Number(v || 0) })} />
                  </Field>
                )}
                <Field label={t("Yangi hisob muddati (kun)", "Срок «нового» аккаунта (дней)")} hint={t("Shundan eski hisob havola orqali sanalmaydi (1–90).", "Более старые аккаунты по ссылке не засчитываются (1–90).")}>
                  <input type="number" min={1} max={90} className={inputCls} value={form.referral_attach_window_days} onChange={(e) => setForm({ ...form, referral_attach_window_days: Math.max(1, Math.min(90, Number(e.target.value) || 1)) })} />
                </Field>
                <p className="rounded-xl bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-500">
                  {t(
                    "Telegram orqali kelgan odam botda telefon raqamini yuborgandan keyin sanaladi. Har bir yangi hisob bir marta sanaladi; o‘zini taklif qilish va bir xil telefon rad etiladi. Soxta ro‘yxatni to‘lovdan oldin bekor qilish mumkin.",
                    "Пришедший через Telegram засчитывается после отправки номера в боте. Каждый новый аккаунт засчитывается один раз; самоприглашение и тот же телефон отклоняются. Фейковую регистрацию можно отменить до выплаты."
                  )}
                </p>
                <button type="button" data-testid="referral-save" className={`${btnPrimary} w-full`} disabled={busy} onClick={saveSettings}>
                  <Save className="h-4 w-4" /> {t("Saqlash", "Сохранить")}
                </button>
              </div>
            )}
          </Panel>

          <Panel icon={Plus} title={t("Yangi referal havola", "Новая реферальная ссылка")} subtitle={t("Havola tanlangan foydalanuvchiga biriktiriladi (Google yoki Telegram orqali kirgan).", "Ссылка привязывается к выбранному пользователю (вошедшему через Google или Telegram).")} testId="referral-new-link">
            <div className="space-y-2.5">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input className={`${inputCls} pl-9`} placeholder={t("Ism, telefon, email yoki @telegram", "Имя, телефон, email или @telegram")} value={query} onChange={(e) => { setQuery(e.target.value); setPicked(null); }} data-testid="referral-user-search" />
              </div>
              {accounts.error && <p className="text-[11px] text-rose-600">{accounts.error}</p>}
              <ul className="max-h-64 space-y-1.5 overflow-y-auto">
                {candidates.length === 0 && <li className="text-[11px] text-slate-400">{t("Foydalanuvchi topilmadi", "Пользователь не найден")}</li>}
                {candidates.map((a: any) => {
                  const ids = a.customer_identities || [];
                  const prov = ids.some((i: any) => i.provider === "google") ? "google" : ids.some((i: any) => i.provider === "telegram") ? "telegram" : "unknown";
                  const on = picked === a.id;
                  return (
                    <li key={a.id}>
                      <button type="button" aria-pressed={on} onClick={() => setPicked(on ? null : a.id)}
                        className={`flex w-full items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left text-xs transition ${on ? "border-[#167d4f] bg-[#eaf5f0]" : "border-slate-200 bg-white hover:border-slate-300"}`}>
                        <span className="min-w-0">
                          <span className="block truncate font-bold text-slate-900">{a.display_name || a.id.slice(0, 8)}</span>
                          <span className="block truncate text-[11px] text-slate-500">
                            {[ids.find((i: any) => i.phone_e164)?.phone_e164, ids.find((i: any) => i.email)?.email, ids.find((i: any) => i.telegram_username)?.telegram_username && `@${ids.find((i: any) => i.telegram_username).telegram_username}`].filter(Boolean).join(" · ") || "—"}
                          </span>
                        </span>
                        <span className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-bold ${PROVIDER[prov][2]}`}>{PROVIDER[prov][locale === "uz" ? 0 : 1]}</span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              <Field label={t("Izoh (ixtiyoriy)", "Заметка (необязательно)")}>
                <input className={inputCls} maxLength={200} value={note} onChange={(e) => setNote(e.target.value)} placeholder={t("masalan: hamkor rieltor", "например: партнёр-риелтор")} />
              </Field>
              <button type="button" className={`${btnPrimary} w-full`} disabled={!picked || busy} onClick={issue} data-testid="referral-issue">
                <Plus className="h-4 w-4" /> {t("Havola yaratish", "Создать ссылку")}
              </button>
            </div>
          </Panel>
        </div>

        <Panel
          className="min-w-0"
          icon={tab === "links" ? Link2 : ListChecks}
          title={tab === "links" ? t("Referal havolalar", "Реферальные ссылки") : t("Havola orqali ro‘yxatdan o‘tganlar", "Зарегистрировавшиеся по ссылкам")}
          actions={
            <div className="flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-[11px] font-bold">
              {(["links", "registrations"] as const).map((k) => (
                <button key={k} type="button" aria-pressed={tab === k} onClick={() => setTab(k)}
                  className={`rounded-lg px-3 py-1 ${tab === k ? "bg-white text-[#167d4f] shadow-xs" : "text-slate-500"}`}>
                  {k === "links" ? t("Havolalar", "Ссылки") : t("Ro‘yxatdan o‘tganlar", "Регистрации")}
                </button>
              ))}
            </div>
          }
        >
          {overview.error && <Notice notice={{ ok: false, text: overview.error }} />}
          {!overview.data ? (
            <Loading />
          ) : tab === "links" ? (
            overview.data.links.length === 0 ? (
              <Empty>{t("Hali havola yo‘q — chapdan foydalanuvchini tanlab yarating.", "Ссылок пока нет — выберите пользователя слева и создайте.")}</Empty>
            ) : (
              <ul className="mon-stagger space-y-3">
                {overview.data.links.map((l: any) => (
                  <li key={l.account_id} data-testid={`referral-link-${l.code}`} className={`rounded-2xl border p-3.5 ${l.is_active ? "border-slate-200 bg-white" : "border-dashed border-slate-200 bg-slate-50/70"}`}>
                    <div className="flex flex-wrap items-start justify-between gap-2">
                      <div className="min-w-0">
                        <p className="flex flex-wrap items-center gap-2 text-sm font-black text-slate-900">
                          <span className="truncate">{l.owner?.name || l.owner?.phone || l.account_id.slice(0, 8)}</span>
                          {l.owner?.provider && <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${PROVIDER[l.owner.provider]?.[2]}`}>{PROVIDER[l.owner.provider]?.[locale === "uz" ? 0 : 1]}</span>}
                          {!l.is_active && <span className="rounded-full bg-slate-200 px-2 py-0.5 text-[10px] font-bold text-slate-600">{t("O‘chiq", "Выключена")}</span>}
                        </p>
                        <p className="truncate text-[11px] text-slate-500">
                          {[l.owner?.phone, l.owner?.email, l.owner?.telegram && `@${l.owner.telegram}`].filter(Boolean).join(" · ") || "—"}
                          {l.note ? ` · ${l.note}` : ""}
                        </p>
                      </div>
                      <span className="rounded-lg bg-slate-900 px-2 py-1 font-mono text-xs font-black tracking-wider text-white">{l.code}</span>
                    </div>

                    <div className="mt-2.5 space-y-1.5">
                      {([["web", t("Sayt", "Сайт"), l.links.web], ["bot", "Telegram", l.links.telegram]] as const).map(([k, label, url]) => (
                        <div key={k} className="flex min-w-0 items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 py-1 pl-2.5 pr-1">
                          <Link2 className="h-3.5 w-3.5 shrink-0 text-slate-400" />
                          <span className="shrink-0 text-[10px] font-bold uppercase text-slate-400">{label}</span>
                          <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-slate-700">{url}</span>
                          <button type="button" onClick={() => copy(`${l.code}-${k}`, url)} className="inline-flex shrink-0 items-center gap-1 rounded-lg bg-white px-2 py-1 text-[11px] font-bold text-slate-700 border border-slate-200" aria-label={t("Nusxa olish", "Копировать")}>
                            {copied === `${l.code}-${k}` ? <Check className="h-3.5 w-3.5 text-[#167d4f]" /> : <Copy className="h-3.5 w-3.5" />}
                          </button>
                        </div>
                      ))}
                    </div>

                    <div className="mt-3 grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
                      <div className="rounded-xl bg-slate-50 p-2.5">
                        <p className="text-[10px] font-bold uppercase text-slate-400">{t("Sanalgan", "Засчитано")}</p>
                        <p className="text-base font-black text-[#167d4f]">{l.counted}</p>
                        <p className="text-[10px] text-slate-500">Google {l.counted_google} · Telegram {l.counted_telegram}</p>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-2.5">
                        <p className="text-[10px] font-bold uppercase text-slate-400">{t("Kutilmoqda / rad", "Ожидают / откл.")}</p>
                        <p className="text-base font-black text-slate-900">{l.waiting} / {l.rejected}</p>
                        <p className="text-[10px] text-slate-500">{t("jami", "всего")} {l.registered}</p>
                      </div>
                      <div className="rounded-xl bg-slate-50 p-2.5">
                        <p className="text-[10px] font-bold uppercase text-slate-400">{t("Hisoblangan", "Начислено")}</p>
                        <p className="truncate text-sm font-black text-slate-900">{formatSum(l.earned_uzs, locale)}</p>
                        <p className="text-[10px] text-slate-500">{t("to‘langan", "выплачено")} {formatSum(l.paid_uzs, locale)}</p>
                      </div>
                      <div className="rounded-xl bg-rose-50 p-2.5">
                        <p className="text-[10px] font-bold uppercase text-rose-400">{t("To‘lanishi kerak", "К выплате")}</p>
                        <p className="truncate text-sm font-black text-rose-700">{formatSum(l.balance_uzs, locale)}</p>
                      </div>
                    </div>

                    <div className="mt-3 flex flex-wrap gap-2">
                      <button type="button" className={btnPrimary} disabled={l.balance_uzs <= 0} onClick={() => pay(l)} data-testid={`referral-pay-${l.code}`}>
                        <Banknote className="h-3.5 w-3.5" /> {t("To‘landi deb belgilash", "Отметить выплату")}
                      </button>
                      <button type="button" className={l.is_active ? btnSecondary : btnPrimary} onClick={() => toggleLink(l)}>
                        <Power className="h-3.5 w-3.5" /> {l.is_active ? t("Havolani to‘xtatish", "Остановить ссылку") : t("Havolani yoqish", "Включить ссылку")}
                      </button>
                      <button
                        type="button"
                        className={btnDanger}
                        disabled={linkUsed(l)}
                        onClick={() => deleteLink(l)}
                        title={linkUsed(l)
                          ? t("Bu havola orqali ro‘yxatdan o‘tganlar bor — tarix saqlanishi uchun o‘chirib bo‘lmaydi, faqat to‘xtatish mumkin", "По ссылке есть регистрации — удалить нельзя, только остановить")
                          : t("Havolani butunlay o‘chirish", "Удалить ссылку навсегда")}
                        data-testid={`referral-delete-${l.code}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" /> {t("O‘chirish", "Удалить")}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )
          ) : overview.data.referrals.length === 0 ? (
            <Empty>{t("Hali hech kim havola orqali ro‘yxatdan o‘tmagan", "По ссылкам пока никто не зарегистрировался")}</Empty>
          ) : (
            <ul className="mon-stagger space-y-2">
              {overview.data.referrals.map((r: any) => {
                const prov = r.referred?.provider || "unknown";
                const cancellable = r.reward && (r.reward.status === "approved" || r.reward.status === "pending");
                return (
                  <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-slate-200 p-3 text-xs">
                    <div className="min-w-0">
                      <p className="flex flex-wrap items-center gap-1.5 font-bold text-slate-900">
                        <span className="truncate">{r.referred?.name || r.referred?.phone || r.referred?.email || "—"}</span>
                        <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${PROVIDER[prov]?.[2]}`}>{PROVIDER[prov]?.[locale === "uz" ? 0 : 1]}</span>
                      </p>
                      <p className="break-words text-[11px] text-slate-500">
                        {t("havola", "ссылка")} {r.code} · {r.referrer?.name || "—"} · {formatDate(r.created_at, locale)}
                        {r.status_reason ? ` · ${REASONS[r.status_reason]?.[locale === "uz" ? 0 : 1] || r.status_reason}` : ""}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      {r.reward && <b className="text-slate-900">{formatSum(r.reward.amount_uzs, locale)}</b>}
                      <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${r.status === "qualified" ? (r.reward?.status === "paid" ? "bg-emerald-100 text-emerald-800" : "bg-emerald-50 text-emerald-700") : r.status === "rejected" ? "bg-rose-50 text-rose-700" : "bg-slate-100 text-slate-600"}`}>
                        {r.status === "qualified"
                          ? r.reward?.status === "paid" ? t("Sanalgan · to‘langan", "Засчитан · выплачен") : t("Sanalgan", "Засчитан")
                          : r.status === "rejected" ? t("Rad etilgan", "Отклонён") : t("Kutilmoqda", "Ожидает")}
                      </span>
                      {cancellable && (
                        <button type="button" className={`${btnDanger} px-2 py-1`} onClick={() => cancelRegistration(r)} title={t("Bekor qilish", "Отменить")}>
                          <X className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {price > 0 && tab === "links" && overview.data?.links?.length > 0 && (
            <p className="mt-3 text-[11px] text-slate-500">
              {t(`Hisob: sanalgan ro‘yxatdan o‘tish × ${formatSum(price, locale)}. Narx o‘zgarsa, yangi narx keyingi ro‘yxatlarga qo‘llanadi.`, `Расчёт: засчитанные регистрации × ${formatSum(price, locale)}. Новая цена действует для следующих регистраций.`)}
            </p>
          )}
        </Panel>
      </div>
    </div>
  );
}
