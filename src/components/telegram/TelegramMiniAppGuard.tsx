"use client";

import React, { useEffect, useState, useCallback } from "react";
import { usePathname } from "next/navigation";
import { useTelegram } from "@/context/TelegramContext";
import { useLanguage } from "@/context/LanguageContext";
import { useAuth } from "@/context/AuthContext";
import { ShieldCheck, Lock, Phone, RefreshCw, Sparkles, Building2 } from "lucide-react";

interface TelegramMiniAppGuardProps {
  children: React.ReactNode;
}

export function TelegramMiniAppGuard({ children }: TelegramMiniAppGuardProps) {
  const pathname = usePathname();
  const { isTelegram, isReady, initData, closeApp, openTelegramLink } = useTelegram();
  const { locale } = useLanguage();
  const { handleTelegramWebSession } = useAuth();

  const [accessStatus, setAccessStatus] = useState<"checking" | "granted" | "denied">("checking");
  const [isBlocked, setIsBlocked] = useState<boolean>(false);
  const [denialReason, setDenialReason] = useState<string>("");
  const [isRetrying, setIsRetrying] = useState<boolean>(false);

  // Admin routes should never be blocked by Telegram Mini App user registration
  const isAdminRoute = pathname?.startsWith("/admin");

  /**
   * Public browsing needs no registration (same rule as the website). The Mini App only
   * signs a registered visitor in silently and stops a BLOCKED account (existing check).
   * Registration (contact shared with the bot) is requested later, when the visitor tries
   * to submit a listing; favorites and the profile use the verified Telegram identity.
   */
  const checkAccess = useCallback(async () => {
    if (!isTelegram || !initData || isAdminRoute) {
      setIsBlocked(false);
      setAccessStatus("granted");
      return;
    }

    try {
      setIsRetrying(true);
      const res = await fetch("/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ initData }),
      });

      const data = await res.json().catch(() => ({}));

      if (res.ok && data.success && data.access_granted && data.is_registered) {
        if (data.user) handleTelegramWebSession(data.user).catch(() => {});
        setIsBlocked(false);
        setDenialReason("");
        setAccessStatus("granted");
        return;
      }

      const notRegistered = data?.error === "NOT_REGISTERED" || data?.is_registered === false;
      if (res.status === 403 && !notRegistered) {
        // Blocked by the administration: the existing block screen stays.
        setIsBlocked(true);
        setDenialReason(data?.error || data?.message || "");
        setAccessStatus("denied");
        return;
      }
      // Not registered yet (or a temporary error): browse as a guest.
      setIsBlocked(false);
      setDenialReason("");
      setAccessStatus("granted");
    } catch (err) {
      console.warn("[TelegramMiniAppGuard] Access check skipped:", err);
      setIsBlocked(false);
      setAccessStatus("granted");
    } finally {
      setIsRetrying(false);
    }
  }, [isTelegram, initData, isAdminRoute, handleTelegramWebSession]);

  useEffect(() => {
    if (!isReady) return;

    if (!isTelegram || isAdminRoute) {
      setAccessStatus("granted");
      return;
    }

    checkAccess();
  }, [isReady, isTelegram, isAdminRoute, checkAccess]);

  // Outside Telegram, on admin routes, while checking and once granted: the normal app.
  // (Browsing never waits for the registration check; only a blocked account is stopped.)
  if (isAdminRoute || !isTelegram || accessStatus === "granted" || accessStatus === "checking") {
    return <>{children}</>;
  }

  // Access Denied State (User is in Telegram Mini App but has NOT completed contact registration)
  return (
    <div className="fixed inset-0 z-[9999] flex flex-col items-center justify-between bg-[#fbfcfb] p-6 text-center select-none overflow-y-auto">
      <div className="w-full max-w-sm mx-auto my-auto flex flex-col items-center py-6">
        {/* Brand Icon Badge */}
        <div className="relative mb-6">
          <div className="h-20 w-20 rounded-3xl bg-emerald-50 border-2 border-emerald-100 flex items-center justify-center text-[#167d4f] shadow-sm">
            <Lock className="h-10 w-10 text-[#167d4f]" />
          </div>
          <div className="absolute -top-2 -right-2 h-7 w-7 rounded-full bg-amber-500 text-white flex items-center justify-center shadow-md">
            <ShieldCheck className="h-4 w-4" />
          </div>
        </div>

        {/* Title & Subtitle */}
        <h2 className="text-xl font-black text-slate-900 tracking-tight mb-2">
          {isBlocked
            ? locale === "uz"
              ? "Hisob bloklangan"
              : "Аккаунт заблокирован"
            : locale === "uz"
            ? "Ro‘yxatdan o‘tish talab qilinadi"
            : "Требуется регистрация"}
        </h2>
        <p className="text-xs text-slate-600 font-medium leading-relaxed mb-6">
          {isBlocked
            ? denialReason ||
              (locale === "uz"
                ? "Ushbu hisob ma’muriyat tomonidan bloklangan."
                : "Этот аккаунт заблокирован администрацией.")
            : denialReason ||
              (locale === "uz"
                ? "ANGREN ESTATE Mini App'dan foydalanish uchun avval rasmiy botimizda telefon raqamingizni yuborib ro‘yxatdan o‘ting."
                : "Для доступа к Mini App ANGREN ESTATE сначала пройдите быструю регистрацию в Telegram-боте, поделившись номером телефона.")}
        </p>

        {!isBlocked && (
          <>
            {/* Informative Step Box */}
            <div className="w-full p-4 rounded-2xl bg-white border border-slate-200/80 shadow-xs mb-6 text-left space-y-2.5">
              <div className="flex items-start gap-2.5">
                <span className="h-5 w-5 rounded-full bg-[#eaf5f0] text-[#167d4f] text-xs font-black flex items-center justify-center shrink-0 mt-0.5">
                  1
                </span>
                <span className="text-xs text-slate-700 font-medium">
                  {locale === "uz" ? "Pastdagi tugma orqali botga o‘ting" : "Перейдите в бота по кнопке ниже"}
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="h-5 w-5 rounded-full bg-[#eaf5f0] text-[#167d4f] text-xs font-black flex items-center justify-center shrink-0 mt-0.5">
                  2
                </span>
                <span className="text-xs text-slate-700 font-medium">
                  {locale === "uz" ? "«📱 Telefon raqamimni yuborish» tugmasini bosing" : "Нажмите «📱 Отправить номер телефона»"}
                </span>
              </div>
              <div className="flex items-start gap-2.5">
                <span className="h-5 w-5 rounded-full bg-[#eaf5f0] text-[#167d4f] text-xs font-black flex items-center justify-center shrink-0 mt-0.5">
                  3
                </span>
                <span className="text-xs text-slate-700 font-medium">
                  {locale === "uz" ? "Mini App'ga to‘liq kirish huquqiga ega bo‘ling" : "Получите полный доступ ко всем объектам"}
                </span>
              </div>
            </div>
          </>
        )}

        {/* Action Buttons */}
        <div className="w-full space-y-2.5">
          {!isBlocked && (
            <button
              type="button"
              onClick={() => {
                if (typeof closeApp === "function") {
                  closeApp();
                } else if (typeof openTelegramLink === "function") {
                  openTelegramLink("https://t.me/angrenestate_bot?start=register");
                } else {
                  window.location.href = "https://t.me/angrenestate_bot?start=register";
                }
              }}
              className="w-full py-3.5 px-4 rounded-xl bg-[#167d4f] hover:bg-[#145d3c] active:scale-98 text-white font-black text-xs sm:text-sm shadow-md flex items-center justify-center gap-2 transition-all"
            >
              <Phone className="h-4 w-4 stroke-[2.5]" />
              <span>{locale === "uz" ? "Botda ro‘yxatdan o‘tish" : "Пройти регистрацию в боте"}</span>
            </button>
          )}

          {/* Secondary Action: Recheck */}
          <button
            type="button"
            disabled={isRetrying}
            onClick={checkAccess}
            className="w-full py-3 px-4 rounded-xl bg-white border border-slate-200 hover:bg-slate-50 active:scale-98 text-slate-700 font-bold text-xs flex items-center justify-center gap-2 transition-all disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 text-slate-500 ${isRetrying ? "animate-spin" : ""}`} />
            <span>
              {isRetrying
                ? (locale === "uz" ? "Tekshirilmoqda..." : "Проверка...")
                : isBlocked
                ? (locale === "uz" ? "Holatni qayta tekshirish" : "Проверить статус")
                : (locale === "uz" ? "Ro‘yxatdan o‘tdim (Qayta tekshirish)" : "Я зарегистрировался (Проверить)")}
            </span>
          </button>
        </div>
      </div>

      {/* Security Brand Footer */}
      <div className="pt-4 text-center">
        <p className="text-[10px] text-slate-400 font-medium">
          ANGREN ESTATE • {locale === "uz" ? "Xavfsiz va tekshirilgan ko‘chmas mulk" : "Безопасная недвижимость"}
        </p>
      </div>
    </div>
  );
}
