"use client";

import React, { useState } from "react";
import { Loader2, Phone, RefreshCw, Send, ShieldCheck } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { useTelegram } from "@/context/TelegramContext";

const BOT = (process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME || "angrenestate_bot").replace(/^@/, "");

/**
 * Shown instead of the listing form until the visitor has a Telegram account with a phone
 * verified by Telegram (contact shared with the bot). The same rule applies on the website,
 * mobile web and inside the Telegram Mini App; a Google sign-in alone never unlocks it
 * (the server enforces this too: requireTelegramVerified on every submission).
 */
export function TelegramRequiredPrompt({ locale }: { locale: "uz" | "ru" }) {
  const t = (uz: string, ru: string) => (locale === "uz" ? uz : ru);
  const { user, openAuthModal, refreshProfile } = useAuth();
  const { isTelegram, initData, openTelegramLink, closeApp } = useTelegram();
  const [checking, setChecking] = useState(false);
  const [stillMissing, setStillMissing] = useState(false);

  const inMiniApp = isTelegram && Boolean(initData);
  const googleOnly = Boolean(user && !user.telegram_verified && user.google_linked && !user.telegram_user_id);

  const openBot = () => {
    const url = `https://t.me/${BOT}?start=register`;
    if (inMiniApp) {
      // Inside Telegram: open the bot chat (the Mini App can stay open in the background).
      try {
        openTelegramLink(url);
        return;
      } catch {}
      closeApp();
      return;
    }
    window.open(url, "_blank", "noopener,noreferrer");
  };

  const recheck = async () => {
    setChecking(true);
    setStillMissing(false);
    try {
      if (inMiniApp) {
        // Registered now? The server checks the bot registry and issues the session.
        await fetch("/api/auth/telegram", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({ initData }),
        }).catch(() => null);
      }
      await refreshProfile();
    } finally {
      setChecking(false);
      setStillMissing(true);
    }
  };

  return (
    <div className="py-5 text-center space-y-4" data-testid="telegram-required">
      <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[#eaf5f0] text-[#167d4f]">
        <ShieldCheck className="h-6 w-6" />
      </div>
      <div className="space-y-1.5">
        <h3 className="text-base font-black text-slate-900">
          {!user
            ? t("E’lon berish uchun Telegram orqali ro‘yxatdan o‘ting", "Чтобы подать объявление, зарегистрируйтесь через Telegram")
            : t("Telegram raqamingizni tasdiqlang", "Подтвердите номер в Telegram")}
        </h3>
        <p className="mx-auto max-w-sm text-xs leading-relaxed text-slate-500">
          {googleOnly
            ? t(
                "Google hisobingiz saqlanganlar va profil uchun ishlaydi. E’lon berish uchun esa Telegram hisobingizni ulab, telefon raqamini bot orqali tasdiqlash shart.",
                "Аккаунт Google работает для избранного и профиля. Для подачи объявления нужно привязать Telegram и подтвердить номер через бота."
              )
            : t(
                "E’lonlar faqat Telegram orqali tasdiqlangan telefon raqami bilan qabul qilinadi. Botda «📱 Telefon raqamimni yuborish» tugmasini bosing — bu bir marta qilinadi.",
                "Объявления принимаются только с номером, подтверждённым через Telegram. Нажмите в боте «📱 Отправить номер телефона» — это нужно один раз."
              )}
        </p>
      </div>
      <div className="mx-auto flex max-w-xs flex-col gap-2">
        {inMiniApp ? (
          <>
            <button type="button" onClick={openBot} className="inline-flex items-center justify-center gap-2 rounded-2xl bg-[#167d4f] px-4 py-3 text-sm font-bold text-white shadow-sm active:scale-[0.99]">
              <Phone className="h-4 w-4" /> {t("Botda raqamni yuborish", "Отправить номер в боте")}
            </button>
            <button type="button" onClick={recheck} disabled={checking} className="inline-flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 disabled:opacity-60">
              {checking ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
              {t("Raqamni yubordim — tekshirish", "Я отправил номер — проверить")}
            </button>
          </>
        ) : (
          <button type="button" onClick={openAuthModal} data-testid="telegram-required-login" className="inline-flex items-center justify-center gap-2 rounded-2xl bg-[#229ED9] px-4 py-3 text-sm font-bold text-white shadow-sm active:scale-[0.99]">
            <Send className="h-4 w-4" />
            {!user ? t("Telegram orqali kirish", "Войти через Telegram") : t("Telegram hisobini ulash", "Привязать Telegram")}
          </button>
        )}
        {stillMissing && !checking && (
          <p className="text-[11px] text-amber-700">
            {t("Raqam hali tasdiqlanmagan. Botda raqamni yuborib, qayta tekshiring.", "Номер ещё не подтверждён. Отправьте номер в боте и проверьте снова.")}
          </p>
        )}
      </div>
    </div>
  );
}
