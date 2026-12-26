"use client";

import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { AnimatePresence, motion } from "framer-motion";
import { Bell, Loader2, X } from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import type { NotificationFeed, StaleListing } from "@/lib/adminCenter/types";
import { MessagesTab } from "./MessagesTab";
import { ReportTab } from "./ReportTab";
import { StaleTab, type StaleAction } from "./StaleTab";

type Tab = "messages" | "stale" | "report";

const POLL_MS = 180_000;
/** Fired by useProperties (src/lib/propertyStore.ts) whenever a listing changes. */
const PROPERTY_CHANGE_EVENT = "angren_estate_property_change";

const Center = createContext<{ unread: number; isOpen: boolean; open: () => void } | null>(null);

/** Recount what the bell shows after a local change. */
function recount(feed: NotificationFeed): NotificationFeed {
  const messages = feed.items.filter((n) => !n.read).length;
  const stale = feed.stale.filter((n) => !n.read).length;
  return { ...feed, unread: { messages, stale, total: messages + stale } };
}

async function post(body: unknown): Promise<boolean> {
  try {
    const res = await fetch("/api/admin/notifications", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** The same endpoint the objects page uses to change a status. */
async function changeStatus(id: string, status: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/admin/properties/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    return res.ok && Boolean((await res.json()).success);
  } catch {
    return false;
  }
}

export function NotificationCenterProvider({ children }: { children: React.ReactNode }) {
  const { locale } = useLanguage();
  const t = (uz: string, ru: string) => (locale === "ru" ? ru : uz);
  const [feed, setFeed] = useState<NotificationFeed | null>(null);
  const [failed, setFailed] = useState(false);
  const [isOpen, setIsOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("messages");
  const [week, setWeek] = useState("latest");
  const [mounted, setMounted] = useState(false);
  const request = useRef(0);

  const [badge,setBadge]=useState<number|null>(null);
  const refreshed = useRef(0);
  const refresh = useCallback(async (counter=false) => {
    refreshed.current = Date.now();
    const id = ++request.current;
    try {
      const res = await fetch(counter?"/api/admin/notifications?count=1":"/api/admin/notifications", { cache: "no-store" });
      const json = await res.json();
      if (id !== request.current) return;
      if (!res.ok || !json.success) throw new Error(json.error);
      if(counter)setBadge(json.unread.total);
      else {setBadge(null);setFeed(json.feed);}
      setFailed(false);
    } catch {
      if (id === request.current) setFailed(true);
    }
  }, []);

  useEffect(() => {
    setMounted(true);
    if (!refreshed.current && document.visibilityState === "visible") refresh(true);
    const whenVisible = () => {
      if (document.visibilityState === "visible" && Date.now()-refreshed.current>15000) refresh(!isOpen);
    };
    const timer = setInterval(whenVisible, POLL_MS);
    document.addEventListener("visibilitychange", whenVisible);
    window.addEventListener(PROPERTY_CHANGE_EVENT, whenVisible);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", whenVisible);
      window.removeEventListener(PROPERTY_CHANGE_EVENT, whenVisible);
    };
  }, [refresh,isOpen]);

  const open = useCallback(() => {
    setIsOpen(true);
    refresh();
  }, [refresh]);
  const close = useCallback(() => setIsOpen(false), []);

  const read = useCallback(
    async (keys: string[]) => {
      const set = new Set(keys);
      const mark = <N extends { key: string; read: boolean }>(n: N): N => (set.has(n.key) ? { ...n, read: true } : n);
      request.current++; // an answer already on its way does not know about this change
      setFeed((f) => f && recount({ ...f, items: f.items.map(mark), stale: f.stale.map(mark) }));
      if (!(await post({ action: "read", keys }))) refresh();
    },
    [refresh]
  );

  const onAction = useCallback(
    async (listing: StaleListing, action: StaleAction): Promise<boolean> => {
      const ok = action === "still_on_sale" ? await post({ action, property_id: listing.id }) : await changeStatus(listing.id, action);
      if (!ok) return false;
      request.current++;
      setFeed((f) => f && recount({ ...f, stale: f.stale.filter((s) => s.id !== listing.id) }));
      // A changed status also reloads the lists on the page behind.
      if (action === "still_on_sale") refresh();
      else window.dispatchEvent(new Event(PROPERTY_CHANGE_EVENT));
      return true;
    },
    [refresh]
  );

  const unread = badge ?? feed?.unread.total ?? 0;
  const value = useMemo(() => ({ unread, isOpen, open }), [unread, isOpen, open]);
  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: "messages", label: t("Xabarlar", "Уведомления"), count: feed?.unread.messages ?? 0 },
    { id: "stale", label: t("Sotildimi?", "Продан?"), count: feed?.unread.stale ?? 0 },
    { id: "report", label: t("Haftalik tahlil", "Аналитика"), count: 0 },
  ];

  const body = () => {
    if (tab === "report") return <ReportTab locale={locale} week={week} onWeek={setWeek} onNavigate={close} />;
    if (!feed && failed) {
      return (
        <div className="rounded-2xl border border-slate-200 bg-white px-4 py-10 text-center">
          <p className="text-sm text-slate-700">{t("Bildirishnomalar yuklanmadi.", "Уведомления не загрузились.")}</p>
          <button type="button" onClick={()=>refresh()} className="lg-btn-primary lg-press mt-3 rounded-xl px-4 py-2 text-xs font-bold">
            {t("Qayta urinish", "Повторить")}
          </button>
        </div>
      );
    }
    if (!feed) {
      return (
        <div role="status" className="flex items-center justify-center gap-2 py-16 text-sm text-slate-600">
          <Loader2 className="h-4 w-4 animate-spin" /> {t("Yuklanmoqda", "Загрузка")}
        </div>
      );
    }
    return (
      <>
        {failed && (
          <p role="alert" className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-950">
            {t("Yangilab bo‘lmadi, oldingi ma’lumot ko‘rsatilmoqda.", "Не удалось обновить, показаны прежние данные.")}
          </p>
        )}
        {tab === "messages" ? (
          <MessagesTab
            feed={feed}
            locale={locale}
            onRead={read}
            onOpenStale={() => setTab("stale")}
            onOpenReport={(w) => {
              setWeek(w);
              setTab("report");
            }}
            onNavigate={close}
          />
        ) : (
          <StaleTab feed={feed} locale={locale} onRead={read} onAction={onAction} onNavigate={close} />
        )}
      </>
    );
  };

  return (
    <Center.Provider value={value}>
      {children}
      {mounted &&
        createPortal(
          <AnimatePresence>
            {isOpen && (
              <Panel
                title={t("Bildirishnomalar markazi", "Центр уведомлений")}
                closeLabel={t("Yopish", "Закрыть")}
                onClose={close}
                scrollKey={tab}
                tabs={
                  <div role="tablist" aria-label={t("Bo‘limlar", "Разделы")} className="flex gap-1 border-b border-slate-200 bg-white px-2 sm:px-4">
                    {tabs.map((x) => (
                      <button
                        key={x.id}
                        type="button"
                        role="tab"
                        id={`center-tab-${x.id}`}
                        aria-selected={tab === x.id}
                        aria-controls="center-panel"
                        onClick={() => setTab(x.id)}
                        className={`-mb-px flex min-h-[44px] items-center gap-1.5 whitespace-nowrap border-b-2 px-2 text-[13px] font-semibold transition-colors sm:text-sm ${
                          tab === x.id ? "border-[#167d4f] text-slate-900" : "border-transparent text-slate-600 hover:text-slate-900"
                        }`}
                      >
                        {x.label}
                        {x.count > 0 && (
                          <span className="rounded-full bg-[#167d4f] px-1.5 py-0.5 text-[11px] font-bold leading-none text-white">{x.count}</span>
                        )}
                      </button>
                    ))}
                  </div>
                }
              >
                <div id="center-panel" role="tabpanel" aria-labelledby={`center-tab-${tab}`} className="px-3 py-4 sm:px-6 sm:py-5">
                  {body()}
                </div>
              </Panel>
            )}
          </AnimatePresence>,
          document.body
        )}
    </Center.Provider>
  );
}

const FOCUSABLE = 'a[href], button:not([disabled]), select, input, [tabindex="0"]';

function Panel({
  title,
  closeLabel,
  onClose,
  scrollKey,
  tabs,
  children,
}: {
  title: string;
  closeLabel: string;
  onClose: () => void;
  scrollKey: string;
  tabs: React.ReactNode;
  children: React.ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [scrollKey]);

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    box.current?.focus({ preventScroll: true });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") return onClose();
      if (e.key !== "Tab" || !box.current) return;
      const list = [...box.current.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null);
      const first = list[0];
      const last = list[list.length - 1];
      if (!first) return;
      if (e.shiftKey && (document.activeElement === first || document.activeElement === box.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = overflow;
      window.removeEventListener("keydown", onKey);
      opener?.focus?.({ preventScroll: true });
    };
  }, [onClose]);

  return (
    <div className="fixed inset-0 z-50 overflow-hidden">
      <motion.div
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.2 }}
        onClick={onClose}
        className="absolute inset-0 bg-[#0b3824]/40"
      />
      <motion.div
        ref={box}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
        data-testid="notification-center"
        initial={{ x: "100%" }}
        animate={{ x: 0 }}
        exit={{ x: "100%" }}
        transition={{ type: "spring", damping: 34, stiffness: 340 }}
        className="absolute inset-y-0 right-0 flex w-full flex-col bg-slate-50 text-slate-800 shadow-2xl outline-none sm:w-[92vw] sm:max-w-[760px]"
      >
        <div className="flex items-center justify-between gap-3 bg-white px-4 pb-1 pt-[max(0.75rem,env(safe-area-inset-top))] sm:px-6">
          <h2 className="text-lg font-bold text-slate-900">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label={closeLabel}
            className="-mr-2 inline-flex h-10 w-10 items-center justify-center rounded-xl text-slate-600 hover:bg-slate-100 hover:text-slate-900"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
        {tabs}
        <div ref={scroller} className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[env(safe-area-inset-bottom)]">
          {children}
        </div>
      </motion.div>
    </div>
  );
}

/** The bell. `brand` = on the green mobile bar, `light` = in the white desktop header. */
export function NotificationBell({ variant }: { variant: "brand" | "light" }) {
  const { locale } = useLanguage();
  const center = useContext(Center);
  if (!center) return null;
  const { unread, isOpen, open } = center;
  const label = locale === "ru" ? "Уведомления" : "Bildirishnomalar";
  const count = locale === "ru" ? `непрочитанных: ${unread}` : `${unread} ta o‘qilmagan`;
  return (
    <button
      type="button"
      onClick={open}
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-label={unread > 0 ? `${label}, ${count}` : label}
      title={label}
      data-testid={`admin-bell-${variant}`}
      className={
        variant === "brand"
          ? "relative inline-flex h-8 w-8 items-center justify-center rounded-lg bg-white/10 text-white"
          : "lg-press relative inline-flex h-9 w-9 items-center justify-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 hover:text-slate-900"
      }
    >
      <Bell className={variant === "brand" ? "h-5 w-5" : "h-[18px] w-[18px]"} />
      {unread > 0 && (
        <span className="absolute -right-1.5 -top-1.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-red-600 px-1 text-[11px] font-bold leading-none text-white ring-2 ring-white">
          {unread > 99 ? "99+" : unread}
        </span>
      )}
    </button>
  );
}
