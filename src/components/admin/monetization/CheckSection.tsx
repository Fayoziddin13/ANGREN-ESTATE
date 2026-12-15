"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { Check, ChevronDown, ClipboardList, ExternalLink, Eye, FileText, Loader2, MessageSquare, RefreshCw, RotateCcw, Trash2, Undo2, X } from "lucide-react";
import { MODERATION_LABELS, ORDER_LABELS, PROPERTY_TYPE_LABELS, REFUND_LABELS, StatusPill, formatDate, formatSum, type Locale } from "@/lib/monetization/client";
import { Empty, Loading, Notice, Panel, adminApi, btnDanger, btnPrimary, btnSecondary, useNotice, usePrompt, useT } from "./shared";

/**
 * «Чек»: every listing application with its payment. Approving a payment never publishes
 * the listing — the application goes to the moderation queue. A rejected PAID application
 * opens a refund; the order becomes REFUNDED only when the admin confirms the transfer
 * back with the bank reference.
 */

const FILTERS = ["all", "RECEIPT_SUBMITTED", "UNDER_REVIEW", "PENDING", "INFO_REQUESTED", "PAID", "REJECTED", "CANCELLED", "REFUNDED", "refund_open", "free", "deleted"] as const;
type Filter = (typeof FILTERS)[number];

const FREE_LABEL = { uz: "Bepul (to‘lovsiz)", ru: "Бесплатно (без оплаты)", tone: "bg-emerald-50 text-emerald-700 border-emerald-200" };

export function CheckSection({ locale }: { locale: Locale }) {
  const t = useT(locale);
  const [filter, setFilter] = useState<Filter>("all");
  const [data, setData] = useState<{ counts: Record<string, number>; rows: any[] } | null>(null);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const { notice, show, clear } = useNotice();
  const [loadError, setLoadError] = useState<string | null>(null);
  const seq = useRef(0);
  const prompt = usePrompt();
  const [busyRow, setBusyRow] = useState<string | null>(null);

  const load = useCallback(async () => {
    const mine = ++seq.current;
    setLoading(true);
    const r = await adminApi(`checks?filter=${filter}`, {}, locale);
    if (mine !== seq.current) return; // a newer filter was chosen meanwhile
    if (r.ok) {
      setData(r.data);
      setLoadError(null);
    } else {
      setLoadError(r.message || "error");
    }
    setLoading(false);
  }, [filter, locale]);

  useEffect(() => {
    load();
  }, [load]);

  /** Out of the list, not out of the database. A check without a decision is rejected first. */
  async function removeRow(row: any) {
    const undecided = row.status === "RECEIPT_SUBMITTED" || row.status === "UNDER_REVIEW";
    let reason: string | null = null;
    if (undecided) {
      reason = await prompt.ask({
        title: t("Chek hali tekshirilmagan", "Чек ещё не проверен"),
        label: t("O‘chirish uchun to‘lov avval rad etiladi. Sababini yozing (mijozga ko‘rinadi)", "Для удаления оплата сначала будет отклонена. Укажите причину (видна клиенту)"),
        confirmText: t("Rad etish va o‘chirish", "Отклонить и удалить"),
        cancelText: t("Bekor qilish", "Отмена"),
        danger: true,
      });
      if (!reason) return;
    } else if (!window.confirm(t("Chek ro‘yxatdan o‘chirilsinmi? Uni «O‘chirilgan» bo‘limidan tiklash mumkin.", "Удалить чек из списка? Его можно восстановить в разделе «Удалённые»."))) {
      return;
    }
    setBusyRow(row.id);
    let r = undecided
      ? await adminApi(`payments/${row.id}/review`, { method: "POST", body: JSON.stringify({ action: "reject", note: reason }) }, locale)
      : { ok: true, message: undefined as string | undefined };
    if (r.ok) r = await adminApi(`checks/${row.id}`, { method: "DELETE", body: JSON.stringify({ kind: row.kind }) }, locale);
    setBusyRow(null);
    setOpen(null);
    show(r.ok, r.ok ? t("Chek o‘chirildi", "Чек удалён") : r.message || "error");
    load();
  }

  async function restoreRow(row: any) {
    setBusyRow(row.id);
    const r = await adminApi(`checks/${row.id}/restore`, { method: "POST", body: JSON.stringify({ kind: row.kind }) }, locale);
    setBusyRow(null);
    show(r.ok, r.ok ? t("Chek tiklandi", "Чек восстановлен") : r.message || "error");
    load();
  }

  const label = (f: Filter) => {
    if (f === "deleted") return t("O‘chirilgan", "Удалённые");
    if (f === "all") return t("Hammasi", "Все");
    if (f === "free") return t("Bepul", "Бесплатные");
    if (f === "refund_open") return t("Qaytarish kerak", "Нужен возврат");
    if (f === "CANCELLED") return t("Bekor qilingan", "Отменённые");
    return ORDER_LABELS[f]?.[locale] || f;
  };

  return (
    <div className="space-y-4" data-testid="mon-checks">
      <Notice notice={notice} onClose={clear} />
      {loadError && <Notice notice={{ ok: false, text: loadError }} />}
      {prompt.node}
      <Panel
        icon={ClipboardList}
        title={t("Arizalar va to‘lovlar", "Заявки и оплаты")}
        subtitle={t(
          "Chekni oching, pul bank hisobiga tushganini mustaqil tekshiring, keyin tasdiqlang. Tasdiqlangan to‘lov e’lonni chop etmaydi — ariza moderatsiyaga o‘tadi.",
          "Откройте чек, проверьте поступление в банке, затем подтвердите. Подтверждённая оплата не публикует объявление — заявка уходит на модерацию."
        )}
        actions={
          <button type="button" onClick={load} className={btnSecondary}>
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} /> {t("Yangilash", "Обновить")}
          </button>
        }
      >
        <div className="mb-4 flex flex-wrap gap-1.5 pb-1" role="tablist">
          {FILTERS.map((f) => (
            <button
              key={f}
              type="button"
              role="tab"
              aria-selected={filter === f}
              data-testid={`check-filter-${f}`}
              onClick={() => { setFilter(f); setOpen(null); }}
              className={`shrink-0 rounded-full border px-3 py-1.5 text-[11px] font-bold transition ${
                filter === f ? "border-[#167d4f] bg-[#167d4f] text-white" : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
              }`}
            >
              {label(f)}
              {data?.counts?.[f] !== undefined && <span className={`ml-1.5 ${filter === f ? "text-white/80" : "text-slate-400"}`}>{data.counts[f]}</span>}
            </button>
          ))}
        </div>

        {!data ? (
          <Loading />
        ) : data.rows.length === 0 ? (
          <Empty>{t("Bu holatda ariza yo‘q", "Заявок с таким статусом нет")}</Empty>
        ) : (
          <ul className="mon-stagger space-y-2.5">
            {data.rows.map((row) => (
              <li key={`${row.kind}:${row.id}`} className="overflow-hidden rounded-2xl border border-slate-200 bg-white">
                <div className="flex items-stretch">
                <button
                  type="button"
                  className="flex min-w-0 flex-1 flex-col gap-2 px-3.5 py-3 text-left transition hover:bg-slate-50/70 lg:flex-row lg:items-center lg:gap-4"
                  onClick={() => row.kind === "order" && setOpen(open === row.id ? null : row.id)}
                  aria-expanded={open === row.id}
                  disabled={row.kind !== "order"}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-black text-slate-900">
                      {row.submission ? `${PROPERTY_TYPE_LABELS[row.submission.property_type]?.[locale] || t("E’lon", "Объявление")} — ${row.submission.location || "—"}` : t("Buyurtma", "Заказ")}
                    </span>
                    <span className="mt-0.5 block truncate text-[11px] text-slate-500">
                      {row.customer?.name || row.customer?.phone || "—"}
                      {row.customer?.phone && row.customer?.name ? ` · ${row.customer.phone}` : ""}
                      {row.customer?.telegram ? ` · @${row.customer.telegram}` : ""}
                      {" · "}{formatDate(row.created_at, locale)}
                    </span>
                    {(row.stickers.length > 0 || row.promo_code) && (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {row.stickers.map((s: any) => (
                          <span key={s.code} className="rounded-md bg-[#eaf5f0] px-1.5 py-0.5 text-[10px] font-bold text-[#167d4f]">{locale === "uz" ? s.label_uz : s.label_ru}</span>
                        ))}
                        {row.promo_code && <span className="rounded-md bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white">{row.promo_code}</span>}
                      </span>
                    )}
                  </span>
                  <span className="flex flex-wrap items-center gap-2 lg:max-w-[55%] lg:justify-end">
                    <span className="text-right">
                      <b className="block text-sm text-slate-900">{formatSum(row.amount_uzs, locale)}</b>
                      {row.discount_uzs > 0 && <span className="block text-[10px] font-semibold text-emerald-700">−{formatSum(row.discount_uzs, locale)}</span>}
                    </span>
                    <StatusPill label={row.kind === "free" ? FREE_LABEL : ORDER_LABELS[row.status]} locale={locale} />
                    {row.refund_status && <StatusPill label={REFUND_LABELS[row.refund_status]} locale={locale} />}
                    {row.submission?.moderation_status && <StatusPill label={MODERATION_LABELS[row.submission.moderation_status]} locale={locale} />}
                    {row.kind === "order" && (
                      <span className="inline-flex items-center gap-1 text-[11px] text-slate-400">
                        <FileText className="h-3.5 w-3.5" /> {row.receipt_count}
                        <ChevronDown className={`h-4 w-4 transition ${open === row.id ? "rotate-180" : ""}`} />
                      </span>
                    )}
                  </span>
                </button>
                {filter === "deleted" ? (
                  <button type="button" data-testid="check-restore" disabled={busyRow === row.id} onClick={() => restoreRow(row)} aria-label={t("Chekni tiklash", "Восстановить чек")} title={t("Tiklash", "Восстановить")} className="flex w-11 shrink-0 items-center justify-center border-l border-slate-100 text-[#167d4f] transition hover:bg-[#eaf5f0] disabled:opacity-50">
                    {busyRow === row.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCcw className="h-4 w-4" />}
                  </button>
                ) : (
                  <button type="button" data-testid="check-delete" disabled={busyRow === row.id} onClick={() => removeRow(row)} aria-label={t("Chekni o‘chirish", "Удалить чек")} title={t("O‘chirish", "Удалить")} className="flex w-11 shrink-0 items-center justify-center border-l border-slate-100 text-rose-600 transition hover:bg-rose-50 disabled:opacity-50">
                    {busyRow === row.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  </button>
                )}
                </div>
                {open === row.id && row.kind === "order" && (
                  <CheckDetail id={row.id} locale={locale} onChanged={(ok, m) => { show(ok, m); load(); }} />
                )}
              </li>
            ))}
          </ul>
        )}
      </Panel>
    </div>
  );
}

function CheckDetail({ id, locale, onChanged }: { id: string; locale: Locale; onChanged: (ok: boolean, m: string) => void }) {
  const t = useT(locale);
  const [d, setD] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const prompt = usePrompt();

  const load = useCallback(async () => {
    const r = await adminApi(`checks/${id}`, {}, locale);
    if (r.ok) setD(r.data);
    else setError(r.message || "error");
    return r;
  }, [id, locale]);

  useEffect(() => {
    (async () => {
      const r = await load();
      // Opening a submitted receipt takes it into review (recorded in the history).
      if (r.ok && r.data?.order?.status === "RECEIPT_SUBMITTED") {
        await adminApi(`payments/${id}/review`, { method: "POST", body: JSON.stringify({ action: "start" }) }, locale);
        await load();
      }
    })();
  }, [id, load, locale]);

  async function review(action: "approve" | "reject" | "request_info") {
    let note: string | null = null;
    if (action === "approve") {
      if (!window.confirm(t("Pul bank hisobiga tushganini tekshirdingizmi? Tasdiqlansinmi?", "Вы проверили поступление денег в банке? Подтвердить?"))) return;
    } else {
      note = await prompt.ask({
        title: action === "reject" ? t("To‘lovni rad etish", "Отклонить оплату") : t("Qo‘shimcha ma’lumot so‘rash", "Запросить данные"),
        label: action === "reject" ? t("Sabab (mijozga ko‘rinadi)", "Причина (видна клиенту)") : t("Qanday chek / ma’lumot kerak", "Какой чек / данные нужны"),
        confirmText: action === "reject" ? t("Rad etish", "Отклонить") : t("Yuborish", "Отправить"),
        cancelText: t("Bekor qilish", "Отмена"),
        danger: action === "reject",
      });
      if (!note) return;
    }
    setBusy(true);
    const r = await adminApi(`payments/${id}/review`, { method: "POST", body: JSON.stringify({ action, note }) }, locale);
    setBusy(false);
    await load();
    onChanged(
      r.ok,
      r.ok
        ? action === "approve"
          ? r.data?.target === "closed"
            ? t("To‘lov tasdiqlandi, lekin ariza yopilgan edi — qaytarish ochildi", "Оплата подтверждена, но заявка закрыта — открыт возврат")
            : t("To‘lov tasdiqlandi. Ariza moderatsiyaga o‘tdi (avtomatik chop etilmaydi).", "Оплата подтверждена. Заявка ушла на модерацию (не публикуется автоматически).")
          : action === "reject"
            ? t("To‘lov rad etildi", "Оплата отклонена")
            : t("Mijozdan qo‘shimcha ma’lumot so‘raldi", "У клиента запрошены данные")
        : r.message || "error"
    );
  }

  async function confirmRefund(refundId: string) {
    const ref = await prompt.ask({
      title: t("Pul qaytarilganini tasdiqlash", "Подтвердить возврат"),
      label: t("Bank o‘tkazmasi raqami (pul haqiqatan qaytarilgandan keyin)", "Номер банковского перевода (после фактического возврата)"),
      confirmText: t("Qaytarildi", "Возвращено"),
      cancelText: t("Bekor qilish", "Отмена"),
    });
    if (!ref) return;
    setBusy(true);
    const r = await adminApi(`refunds/${refundId}/confirm`, { method: "POST", body: JSON.stringify({ provider_ref: ref }) }, locale);
    setBusy(false);
    await load();
    onChanged(r.ok, r.ok ? t("Qaytarish tasdiqlandi — buyurtma «Pul qaytarildi»", "Возврат подтверждён — заказ «Возвращён»") : r.message || "error");
  }

  async function retryRefund(refundId: string) {
    setBusy(true);
    const r = await adminApi(`refunds/${refundId}/retry`, { method: "POST", body: "{}" }, locale);
    setBusy(false);
    await load();
    onChanged(r.ok, r.ok ? t("Qaytarish qayta ochildi", "Возврат открыт заново") : r.message || "error");
  }

  if (error) return <div className="border-t border-slate-100 p-4"><Notice notice={{ ok: false, text: error }} /></div>;
  if (!d) return <div className="flex justify-center border-t border-slate-100 py-6"><Loader2 className="h-5 w-5 animate-spin text-[#167d4f]" /></div>;
  const o = d.order;
  const reviewable = o.status === "RECEIPT_SUBMITTED" || o.status === "UNDER_REVIEW";
  const snap = o.payment_snapshot;

  return (
    <div className="space-y-4 border-t border-slate-100 bg-slate-50/40 px-3.5 py-4 text-sm">
      {prompt.node}
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2.5 text-xs min-[420px]:grid-cols-2 lg:grid-cols-4">
        <div className="min-w-0"><dt className="font-bold text-slate-500">{t("Buyurtma", "Заказ")}</dt><dd className="break-all text-slate-800">{o.id}</dd></div>
        <div className="min-w-0"><dt className="font-bold text-slate-500">{t("Holat", "Статус")}</dt><dd><StatusPill label={ORDER_LABELS[o.status]} locale={locale} /></dd></div>
        <div className="min-w-0">
          <dt className="font-bold text-slate-500">{t("Summa", "Сумма")}</dt>
          <dd className="text-slate-800">
            {formatSum(o.base_amount_uzs, locale)}
            {Number(o.discount_uzs) > 0 && <span className="text-emerald-700"> − {formatSum(o.discount_uzs, locale)}{d.promo?.code ? ` (${d.promo.code})` : ""}</span>}
            {" = "}<b className="text-slate-900">{formatSum(o.final_amount_uzs, locale)}</b>
          </dd>
        </div>
        <div className="min-w-0"><dt className="font-bold text-slate-500">{t("Yaratilgan", "Создан")}</dt><dd className="text-slate-800">{formatDate(o.created_at, locale)}</dd></div>
        <div className="min-w-0"><dt className="font-bold text-slate-500">{t("Mijoz", "Клиент")}</dt><dd className="break-words text-slate-800">{d.contact?.name || d.customer?.display_name || "—"} {d.contact?.phone ? `· ${d.contact.phone}` : ""}</dd></div>
        <div className="min-w-0">
          <dt className="font-bold text-slate-500">{t("Stikerlar", "Стикеры")}</dt>
          <dd className="text-slate-800">{d.stickers.length ? d.stickers.map((s: any) => `${locale === "uz" ? s.label_uz : s.label_ru} (${formatSum(s.price_uzs, locale)})`).join(", ") : "—"}</dd>
        </div>
        {snap?.last4 && (
          <div className="min-w-0" data-testid="order-card-snapshot">
            <dt className="font-bold text-slate-500">{t("Buyurtmadagi karta", "Карта в заказе")}</dt>
            <dd className="text-slate-800">•••• {snap.last4}{snap.holder_name ? ` · ${snap.holder_name}` : ""}{snap.bank_name ? ` · ${snap.bank_name}` : ""}</dd>
          </div>
        )}
        <div className="min-w-0"><dt className="font-bold text-slate-500">{t("Admin qarori", "Решение")}</dt><dd className="text-slate-800">{o.reviewed_by ? `${o.reviewed_by} · ${formatDate(o.reviewed_at, locale)}` : "—"}</dd></div>
        {o.status_reason && <div className="min-w-0 min-[420px]:col-span-2 lg:col-span-4"><dt className="font-bold text-slate-500">{t("Sabab / so‘rov", "Причина / запрос")}</dt><dd className="break-words text-slate-800">{o.status_reason}</dd></div>}
        {d.submission && (
          <div className="min-w-0 min-[420px]:col-span-2 lg:col-span-4">
            <dt className="font-bold text-slate-500">{t("Ariza (moderatsiya)", "Заявка (модерация)")}</dt>
            <dd className="flex flex-wrap items-center gap-2 text-slate-800">
              <StatusPill label={MODERATION_LABELS[d.submission.moderation_status]} locale={locale} />
              <Link href="/admin/moderatsiya" className="inline-flex items-center gap-1 text-[11px] font-bold text-[#167d4f]">
                {t("Moderatsiyaga o‘tish", "Перейти в модерацию")} <ExternalLink className="h-3 w-3" />
              </Link>
            </dd>
          </div>
        )}
      </dl>

      <div className="space-y-2">
        <p className="text-[11px] font-black uppercase tracking-wide text-slate-500">{t("Cheklar", "Чеки")} ({d.receipts.length})</p>
        {d.receipts.length === 0 && <p className="text-xs text-slate-500">{t("Mijoz hali chek yuklamagan", "Клиент ещё не загрузил чек")}</p>}
        {d.receipts.map((r: any, i: number) => (
          <div key={r.id} className={`space-y-2 rounded-xl border p-2.5 ${i === 0 ? "border-slate-300 bg-white" : "border-slate-200 bg-white/60"}`}>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-500">
              <b className="text-slate-800">{r.mime === "application/pdf" ? "PDF" : r.mime === "image/png" ? "PNG" : "JPG"}</b>
              <span>{Math.ceil(r.size_bytes / 1024)} KB</span>
              <span>{formatDate(r.created_at, locale)}</span>
              <span>{t("holat", "статус")}: {r.state}</span>
              <span title={r.sha256}>SHA-256 {String(r.sha256).slice(0, 12)}…</span>
              {r.card_snapshot?.last4 && <span>{t("karta", "карта")} •••• {r.card_snapshot.last4}</span>}
              {snap?.last4 && r.card_snapshot?.last4 && r.card_snapshot.last4 !== snap.last4 && (
                <b data-testid="card-changed" className="text-amber-700">{t(`Karta o‘zgargan: buyurtmada •••• ${snap.last4}`, `Карта изменилась: в заказе •••• ${snap.last4}`)}</b>
              )}
              {r.url && (
                <a href={r.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-bold text-[#167d4f]">
                  <Eye className="h-3.5 w-3.5" /> {t("Ochish", "Открыть")}
                </a>
              )}
            </div>
            {r.note && <p className="break-words text-xs text-slate-700">{t("Mijoz izohi", "Комментарий клиента")}: {r.note}</p>}
            {i === 0 && r.url && r.mime !== "application/pdf" && (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={r.url} alt={t("To‘lov cheki", "Чек оплаты")} className="max-h-[28rem] w-auto max-w-full rounded-lg border border-slate-200 bg-white object-contain" />
            )}
            {i === 0 && r.url && r.mime === "application/pdf" && (
              <iframe title={t("To‘lov cheki", "Чек оплаты")} src={r.url} className="h-[28rem] w-full rounded-lg border border-slate-200 bg-white" />
            )}
          </div>
        ))}
      </div>

      {reviewable && (
        <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap">
          <button type="button" disabled={busy} onClick={() => review("approve")} className={btnPrimary} data-testid="check-approve">
            <Check className="h-4 w-4" /> {t("Tasdiqlash (pul tushdi)", "Подтвердить (деньги пришли)")}
          </button>
          <button type="button" disabled={busy} onClick={() => review("reject")} className={btnDanger} data-testid="check-reject">
            <X className="h-4 w-4" /> {t("Rad etish", "Отклонить")}
          </button>
          <button type="button" disabled={busy} onClick={() => review("request_info")} className={btnSecondary}>
            <MessageSquare className="h-4 w-4" /> {t("Ma’lumot so‘rash", "Запросить данные")}
          </button>
        </div>
      )}

      {d.refunds.length > 0 && (
        <div className="space-y-2 rounded-xl border border-orange-200 bg-orange-50 p-3">
          <p className="text-[11px] font-black uppercase tracking-wide text-orange-800">{t("Pulni qaytarish", "Возврат денег")}</p>
          {d.refunds.map((f: any) => (
            <div key={f.id} className="flex flex-wrap items-center justify-between gap-2 text-xs text-orange-900">
              <span className="min-w-0 break-words">
                <StatusPill label={REFUND_LABELS[f.status]} locale={locale} /> {formatSum(f.amount_uzs, locale)} · {f.reason}
                {f.provider_ref ? ` · ${t("raqam", "номер")}: ${f.provider_ref}` : ""}
              </span>
              {(f.status === "MANUAL_REQUIRED" || f.status === "REQUESTED") && (
                <button type="button" disabled={busy} onClick={() => confirmRefund(f.id)} className={btnPrimary}>
                  <Undo2 className="h-3.5 w-3.5" /> {t("Pul qaytarildi", "Деньги возвращены")}
                </button>
              )}
              {f.status === "FAILED" && (
                <button type="button" disabled={busy} onClick={() => retryRefund(f.id)} className={btnSecondary}>
                  {t("Qayta urinish", "Повторить")}
                </button>
              )}
            </div>
          ))}
          <p className="text-[11px] text-orange-800/80">
            {t("Buyurtma «Pul qaytarildi» holatiga faqat bank raqami bilan tasdiqlangandan keyin o‘tadi.", "Заказ становится «Возвращён» только после подтверждения с номером банковского перевода.")}
          </p>
        </div>
      )}

      {(d.history?.length > 0 || d.reviews?.length > 0) && (
        <details className="rounded-xl border border-slate-200 bg-white p-3 text-[11px] text-slate-600" open={false}>
          <summary className="cursor-pointer font-black uppercase tracking-wide text-slate-500">{t("Tekshiruv tarixi", "История проверки")}</summary>
          <ol className="mt-2 space-y-1">
            {d.history.map((h: any) => (
              <li key={h.id} className="break-words">
                <span className="text-slate-400">{formatDate(h.created_at, locale)}</span> · <b>{h.action}</b> · {h.actor}{h.reason ? ` — ${h.reason}` : ""}
              </li>
            ))}
          </ol>
        </details>
      )}
    </div>
  );
}
