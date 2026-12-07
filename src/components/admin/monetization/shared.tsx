"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AlertCircle, CheckCircle2, Loader2, type LucideIcon } from "lucide-react";
import type { Locale } from "@/lib/monetization/client";
import { useLanguage } from "@/context/LanguageContext";

/** Shared pieces of the admin «Монетизация» section (one backend: /api/admin/monetization/*). */

export const MONETIZATION_SECTIONS = [
  { slug: "karta", label: { uz: "Karta", ru: "Карта" }, hint: { uz: "To‘lov kartasi va rekvizitlar", ru: "Карта и реквизиты для оплаты" } },
  { slug: "stiker", label: { uz: "Stiker", ru: "Стикеры" }, hint: { uz: "Stikerlar katalogi, narx va tartib", ru: "Каталог стикеров, цены и порядок" } },
  { slug: "tolov", label: { uz: "To‘lov", ru: "Оплата" }, hint: { uz: "Monetizatsiya, bepul limit, e’lon narxi", ru: "Монетизация, бесплатный лимит, цена" } },
  { slug: "promokod", label: { uz: "Promokod", ru: "Промокоды" }, hint: { uz: "Chegirma va bepul ariza kodlari", ru: "Скидки и коды бесплатной заявки" } },
  { slug: "referal", label: { uz: "Referal", ru: "Рефералы" }, hint: { uz: "Taklif havolalari va mukofotlar", ru: "Реферальные ссылки и вознаграждения" } },
  { slug: "chek", label: { uz: "Chek", ru: "Чеки" }, hint: { uz: "Arizalar, to‘lovlar, cheklar, qaytarish", ru: "Заявки, оплаты, чеки, возвраты" } },
] as const;
export type MonetizationSlug = (typeof MONETIZATION_SECTIONS)[number]["slug"];

export type T = (uz: string, ru: string) => string;

/** An Uzbek name written in Cyrillic or with common Russian words in Latin letters («SROCHNO», «VYGODNO»). */
export function looksNotUzbek(uz: string): boolean {
  const u = (uz || "").trim();
  if (!u) return false;
  return /[А-Яа-яЁё]/.test(u) || /\b(srochno|vygodno|deshevo|nedorogo|prodaetsya|prodazha|skidka|arenda|novinka)\b/i.test(u);
}

/** A Russian name that is empty-of-Cyrillic or identical to the Uzbek one was most likely not translated. */
export function looksUntranslatedRu(ru: string, uz: string): boolean {
  const r = (ru || "").trim();
  if (!r) return false;
  return r === (uz || "").trim() || !/[А-Яа-яЁё]/.test(r);
}

export function useT(locale: Locale): T {
  return (uz: string, ru: string) => (locale === "uz" ? uz : ru);
}

export interface ApiResult<D = any> {
  ok: boolean;
  status: number;
  data: D;
  code?: string;
  message?: string;
}

export async function adminApi<D = any>(path: string, init: RequestInit = {}, locale: Locale = "uz"): Promise<ApiResult<D>> {
  try {
    const res = await fetch(`/api/admin/monetization/${path}`, {
      ...init,
      headers: { "Content-Type": "application/json", ...(init.headers || {}) },
      credentials: "include",
      cache: "no-store",
    });
    const json = await res.json().catch(() => ({}));
    const message = json?.message?.[locale] || json?.message?.uz || json?.detail || json?.error;
    return { ok: res.ok && json?.success !== false, status: res.status, data: json?.data, code: json?.error, message };
  } catch {
    return { ok: false, status: 0, data: undefined as any, message: locale === "uz" ? "Tarmoq xatosi" : "Ошибка сети" };
  }
}

export function useAdminData<D = any>(path: string | null, locale: Locale) {
  const [data, setData] = useState<D | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // true after a successful load, even when the answer is empty (e.g. no card yet).
  const [loaded, setLoaded] = useState(false);
  // Only the latest request may update the state (a slow older answer must not overwrite it).
  const seq = useRef(0);
  const load = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    setLoading(true);
    const r = await adminApi<D>(path, {}, locale);
    if (mine !== seq.current) return;
    if (r.ok) {
      setData((r.data ?? null) as D | null);
      setError(null);
      setLoaded(true);
    } else {
      setError(r.message || "error");
    }
    setLoading(false);
  }, [path, locale]);
  useEffect(() => {
    load();
  }, [load]);
  return { data, error, loading, loaded, reload: load, setData };
}

/** Success / error line shown under the section header. */
export function useNotice() {
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const show = useCallback((ok: boolean, text: string) => setNotice({ ok, text }), []);
  const clear = useCallback(() => setNotice(null), []);
  return { notice, show, clear };
}

export function Notice({ notice, onClose }: { notice: { ok: boolean; text: string } | null; onClose?: () => void }) {
  if (!notice) return null;
  return (
    <div
      role={notice.ok ? "status" : "alert"}
      className={`flex items-start gap-2 rounded-2xl border px-4 py-2.5 text-sm font-semibold ${
        notice.ok ? "border-emerald-200 bg-emerald-50 text-emerald-800" : "border-rose-200 bg-rose-50 text-rose-700"
      }`}
    >
      {notice.ok ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" /> : <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />}
      <span className="min-w-0 flex-1 break-words">{notice.text}</span>
      {onClose && (
        <button type="button" onClick={onClose} className="shrink-0 text-xs font-bold opacity-70 hover:opacity-100" aria-label="close">
          ✕
        </button>
      )}
    </div>
  );
}

export function Panel({ title, subtitle, actions, children, className = "", testId, icon: Icon }: {
  title?: React.ReactNode;
  /** Small icon in a soft square next to the title. */
  icon?: LucideIcon;
  subtitle?: React.ReactNode;
  actions?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  testId?: string;
}) {
  return (
    <section data-testid={testId} className={`mon-rise rounded-3xl border border-slate-200 bg-white p-4 sm:p-5 shadow-xs ${className}`}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            {Icon && (
              <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[#eaf5f0] text-[#167d4f]" aria-hidden>
                <Icon className="h-[18px] w-[18px]" />
              </span>
            )}
            <div className="min-w-0">
              {title && <h2 className="text-sm sm:text-base font-black text-slate-900">{title}</h2>}
              {subtitle && <p className="mt-0.5 text-xs text-slate-500 leading-relaxed">{subtitle}</p>}
            </div>
          </div>
          {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
        </div>
      )}
      {children}
    </section>
  );
}

export function Loading({ text = "…" }: { text?: string }) {
  return (
    <div className="flex items-center gap-2 py-6 text-xs text-slate-500">
      <Loader2 className="h-4 w-4 animate-spin text-[#167d4f]" /> {text}
    </div>
  );
}

export function Empty({ children }: { children: React.ReactNode }) {
  return <p className="rounded-2xl border border-dashed border-slate-200 bg-slate-50/60 p-5 text-center text-xs text-slate-500">{children}</p>;
}

export const inputCls =
  "w-full min-w-0 rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-900 outline-none transition focus:border-[#167d4f] focus:ring-2 focus:ring-[#167d4f]/20 disabled:bg-slate-50 disabled:text-slate-400";
export const labelCls = "block text-[11px] font-bold uppercase tracking-wide text-slate-500 mb-1";
export const btnPrimary =
  "inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#167d4f] px-3.5 py-2 text-xs font-bold text-white shadow-sm transition hover:bg-[#145d3c] active:scale-[0.98] disabled:opacity-50";
export const btnSecondary =
  "inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-200 bg-white px-3.5 py-2 text-xs font-bold text-slate-700 transition hover:bg-slate-50 active:scale-[0.98] disabled:opacity-50";
export const btnDanger =
  "inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-bold text-rose-700 transition hover:bg-rose-100 active:scale-[0.98] disabled:opacity-50";

export function Field({ label, hint, children, className = "" }: { label: React.ReactNode; hint?: React.ReactNode; children: React.ReactNode; className?: string }) {
  return (
    <label className={`block min-w-0 ${className}`}>
      <span className={labelCls}>{label}</span>
      {children}
      {hint && <span className="mt-1 block text-[11px] text-slate-400 leading-snug">{hint}</span>}
    </label>
  );
}

export function Toggle({ checked, onChange, label, description, testId, disabled }: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: React.ReactNode;
  description?: React.ReactNode;
  testId?: string;
  disabled?: boolean;
}) {
  return (
    <label className={`flex w-full items-start justify-between gap-4 rounded-2xl border border-slate-200 bg-white p-3.5 ${disabled ? "opacity-60" : "cursor-pointer"}`}>
      <span className="min-w-0">
        <span className="block text-sm font-bold text-slate-800">{label}</span>
        {description && <span className="mt-0.5 block text-[11px] text-slate-500 leading-snug">{description}</span>}
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          role="switch"
          data-testid={testId}
          className="peer sr-only"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
        <span className="h-6 w-11 rounded-full bg-slate-200 transition peer-checked:bg-[#167d4f] peer-focus-visible:ring-2 peer-focus-visible:ring-[#167d4f]/40" />
        <span className="absolute left-0.5 top-0.5 h-5 w-5 rounded-full bg-white shadow transition peer-checked:translate-x-5" />
      </span>
    </label>
  );
}

/** Integer so'm input that keeps the raw digits while typing. */
export function MoneyInput({ value, onChange, placeholder, testId, disabled }: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  testId?: string;
  disabled?: boolean;
}) {
  const { locale } = useLanguage();
  return (
    <div className="relative">
      <input
        data-testid={testId}
        className={`${inputCls} pr-14`}
        inputMode="numeric"
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value.replace(/\D/g, "").slice(0, 10))}
      />
      <span className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-[11px] font-bold text-slate-400">{locale === "ru" ? "сум" : "so‘m"}</span>
    </div>
  );
}

export function Stat({ label, value, tone = "default", icon: Icon }: { label: React.ReactNode; value: React.ReactNode; tone?: "default" | "green" | "amber" | "rose"; icon?: LucideIcon }) {
  const tones = {
    default: "text-slate-900",
    green: "text-[#167d4f]",
    amber: "text-amber-700",
    rose: "text-rose-700",
  } as const;
  return (
    <div className="min-w-0 rounded-2xl border border-slate-200 bg-white p-3.5 transition-[border-color,box-shadow] duration-200 hover:border-slate-300 hover:shadow-sm">
      <p className="flex min-w-0 items-center gap-1.5 text-[11px] font-bold text-slate-500">
        {Icon && <Icon className="h-3.5 w-3.5 shrink-0 text-slate-400" aria-hidden />}
        <span className="truncate">{label}</span>
      </p>
      <p className={`mt-0.5 truncate text-lg font-black tabular-nums ${tones[tone]}`}>{value}</p>
    </div>
  );
}

/** Small modal used for reasons and references (renders above the admin layout). */
export function Dialog({ open, title, children, onClose }: { open: boolean; title: React.ReactNode; children: React.ReactNode; onClose: () => void }) {
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [open, onClose]);
  if (!open || typeof document === "undefined") return null;
  // Rendered into <body>: no parent margin, overflow or stacking context can clip or cover it.
  return createPortal(
    <div className="fixed inset-0 z-[120] m-0 flex items-end justify-center bg-slate-900/40 p-0 backdrop-blur-sm sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        onClick={(e) => e.stopPropagation()}
        className="max-h-[90vh] w-full overflow-y-auto rounded-t-3xl border border-slate-200 bg-white p-5 shadow-2xl sm:max-w-md sm:rounded-3xl"
      >
        <h3 className="mb-3 text-base font-black text-slate-900">{title}</h3>
        {children}
      </div>
    </div>,
    document.body
  );
}

/** Asks for a required text (reason / reference) before an admin action. */
export function usePrompt() {
  const { locale } = useLanguage();
  const [state, setState] = useState<null | {
    title: string;
    label: string;
    placeholder?: string;
    required: boolean;
    confirmText: string;
    cancelText?: string;
    danger?: boolean;
    resolve: (v: string | null) => void;
  }>(null);
  const [value, setValue] = useState("");
  const ask = useCallback(
    (opts: { title: string; label: string; placeholder?: string; required?: boolean; confirmText: string; cancelText?: string; danger?: boolean }) =>
      new Promise<string | null>((resolve) => {
        setValue("");
        setState({ required: true, ...opts, resolve });
      }),
    []
  );
  const close = (v: string | null) => {
    state?.resolve(v);
    setState(null);
  };
  const node = (
    <Dialog open={Boolean(state)} title={state?.title} onClose={() => close(null)}>
      <Field label={state?.label}>
        <textarea
          autoFocus
          rows={3}
          className={inputCls}
          value={value}
          placeholder={state?.placeholder}
          onChange={(e) => setValue(e.target.value)}
        />
      </Field>
      <div className="mt-4 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
        <button type="button" className={btnSecondary} onClick={() => close(null)}>
          {state?.cancelText || (locale === "ru" ? "Отмена" : "Bekor qilish")}
        </button>
        <button
          type="button"
          className={state?.danger ? `${btnDanger}` : btnPrimary}
          disabled={Boolean(state?.required) && !value.trim()}
          onClick={() => close(value.trim())}
        >
          {state?.confirmText}
        </button>
      </div>
    </Dialog>
  );
  return { ask, node };
}

export function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return "";
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
