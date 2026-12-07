"use client";

import React, { useState, useEffect, useRef } from "react";
import Image from "next/image";
import { Modal } from "@/components/ui/Modal";
import { useAuth } from "@/context/AuthContext";
import { useLanguage } from "@/context/LanguageContext";
import { useTelegram } from "@/context/TelegramContext";
import { getApiAuthHeaders } from "@/lib/authHeaders";
import type { UserProfile } from "@/lib/types";

export function AuthModal() {
  const {
    user,
    isAuthModalOpen,
    closeAuthModal,
    handleGoogleLogin,
    handleTelegramLogin,
    handleTelegramWebSession,
    refreshProfile,
    loading,
  } = useAuth();
  const { isTelegram, initData, openTelegramLink } = useTelegram();
  // Mini App visitor who has not shared the phone with the bot yet.
  const [needsBotRegistration, setNeedsBotRegistration] = useState(false);
  const { t, locale: lang } = useLanguage();

  const [challengeUrl, setChallengeUrl] = useState<string | null>(null);
  const [challengeError, setChallengeError] = useState<string | null>(null);
  const [creatingChallenge, setCreatingChallenge] = useState(false);
  // Server downgraded a Google -> Telegram link request to a plain Telegram login
  // (account linking is not deployed yet): tell the user what will happen.
  const [linkUnavailable, setLinkUnavailable] = useState(false);
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = () => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (!isAuthModalOpen) {
      stopPolling();
      setChallengeUrl(null);
      setChallengeError(null);
      setCreatingChallenge(false);
      setLinkUnavailable(false);
      setNeedsBotRegistration(false);
    }
    return () => stopPolling();
  }, [isAuthModalOpen]);

  const startWebTelegramChallenge = async () => {
    stopPolling();
    setChallengeError(null);
    setCreatingChallenge(true);
    try {
      const purpose = user && !user.telegram_verified ? "link_telegram_to_google" : "telegram_login";
      const headers = await getApiAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/auth/telegram/challenge", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ purpose }),
      });
      const data = await res.json();
      if (!res.ok || !data?.challengeId || !data?.pollSecret || !data?.deepLink) {
        setChallengeError(
          data?.message ||
            (lang === "ru"
              ? "Не удалось создать ссылку для Telegram. Попробуйте позже."
              : "Telegram havolasini yaratib bo‘lmadi. Keyinroq urinib ko‘ring.")
        );
        return;
      }

      setChallengeUrl(data.deepLink);
      setLinkUnavailable(Boolean(data.link_unavailable));
      if (typeof window !== "undefined") {
        window.open(data.deepLink, "_blank", "noopener,noreferrer");
      }

      pollTimerRef.current = setInterval(async () => {
        try {
          const pollRes = await fetch(
            `/api/auth/telegram/challenge?id=${encodeURIComponent(data.challengeId)}`,
            {
              method: "GET",
              headers: { "x-challenge-secret": data.pollSecret },
              credentials: "include",
            }
          );
          const pollData = await pollRes.json().catch(() => ({}));
          if (pollRes.ok && pollData?.status === "completed" && pollData?.user) {
            stopPolling();
            await handleTelegramWebSession(pollData.user as UserProfile);
            if (pollData.purpose === "link_telegram_to_google") {
              await refreshProfile();
            }
          } else if (pollRes.status === 403) {
            stopPolling();
            setChallengeError(
              lang === "ru" ? "Ваш аккаунт заблокирован." : "Hisobingiz bloklangan."
            );
          } else if (pollRes.status === 410 || pollRes.status === 404) {
            stopPolling();
            setChallengeUrl(null);
          }
        } catch {}
      }, 2000);
    } catch {
      setChallengeError(
        lang === "ru" ? "Ошибка сети." : "Tarmoq xatoligi yuz berdi."
      );
    } finally {
      setCreatingChallenge(false);
    }
  };

  /** Mini App sign-in: a registered Telegram user gets a session; otherwise explain the bot step. */
  const miniAppTelegramLogin = async () => {
    if (!initData) return;
    setChallengeError(null);
    setCreatingChallenge(true);
    try {
      const res = await fetch("/api/auth/telegram", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ initData }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success && data?.user) {
        setNeedsBotRegistration(false);
        await handleTelegramWebSession(data.user as UserProfile);
        return;
      }
      if (data?.error === "NOT_REGISTERED" || data?.is_registered === false) {
        setNeedsBotRegistration(true);
        return;
      }
      setChallengeError(
        res.status === 403
          ? lang === "ru" ? "Ваш аккаунт заблокирован." : "Hisobingiz bloklangan."
          : lang === "ru" ? "Не удалось войти. Попробуйте ещё раз." : "Kirib bo‘lmadi. Qayta urinib ko‘ring."
      );
    } catch {
      setChallengeError(lang === "ru" ? "Ошибка сети." : "Tarmoq xatoligi yuz berdi.");
    } finally {
      setCreatingChallenge(false);
    }
  };

  const openBotRegistration = () => {
    const url = "https://t.me/angrenestate_bot?start=register";
    try {
      openTelegramLink(url);
    } catch {
      window.location.href = url;
    }
  };

  // A Telegram identity that is not registered yet registers in the bot (never "links").
  const unregisteredTelegramUser = Boolean(user && !user.telegram_verified && user.telegram_user_id);

  const linkTelegramInMiniApp = async () => {
    if (!initData) return;
    setChallengeError(null);
    setCreatingChallenge(true);
    try {
      const headers = await getApiAuthHeaders({ "Content-Type": "application/json" });
      const res = await fetch("/api/auth/link", {
        method: "POST",
        headers,
        credentials: "include",
        body: JSON.stringify({ initData }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data?.success) {
        await refreshProfile();
        closeAuthModal();
      } else {
        setChallengeError(
          data?.message ||
            data?.error ||
            (lang === "ru"
              ? "Не удалось привязать Telegram-аккаунт."
              : "Telegram hisobini bog‘lab bo‘lmadi.")
        );
      }
    } catch {
      setChallengeError(lang === "ru" ? "Ошибка сети." : "Tarmoq xatoligi yuz berdi.");
    } finally {
      setCreatingChallenge(false);
    }
  };

  return (
    // Above every other window (listing form z-50, filters z-[90]): sign-in is opened from them.
    <Modal isOpen={isAuthModalOpen} onClose={closeAuthModal} layerClassName="z-[200]">
      <div className="flex flex-col items-center text-center space-y-4">
        <div className="flex h-14 w-[70px] items-center justify-center rounded-2xl shadow-sm bg-[#167d4f] p-2 shrink-0">
          <Image
            src="/logo-white.png"
            alt="ANGREN ESTATE"
            width={60}
            height={48}
            className="h-full w-full object-contain"
            priority
          />
        </div>

        <div className="space-y-1.5">
          <h2 className="text-xl font-bold tracking-tight text-brand-dark">
            {t.auth.modalTitle}
          </h2>
          <p className="text-sm text-brand-muted leading-relaxed max-w-xs mx-auto">
            {t.auth.modalSubtitle}
          </p>
        </div>

        <div className="w-full pt-3 pb-1 space-y-2.5">
          {/* Primary Telegram Sign-in (Mini App instant OR Desktop/Mobile Web deep link challenge) */}
          {isTelegram && initData ? (
            <button
              onClick={() =>
                user && !user.telegram_verified && !unregisteredTelegramUser
                  ? linkTelegramInMiniApp()
                  : miniAppTelegramLogin()
              }
              disabled={loading || creatingChallenge}
              className="group relative flex w-full items-center justify-center gap-3 rounded-2xl bg-[#167d4f] text-white px-5 py-3.5 text-sm font-semibold shadow-sm hover:bg-[#1b8d5a] active:scale-[0.99] transition-all disabled:opacity-60"
            >
              <svg className="h-5 w-5 fill-white shrink-0" viewBox="0 0 24 24">
                <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 00-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.74-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z" />
              </svg>
              <span>
                {user && !user.telegram_verified && !unregisteredTelegramUser
                  ? lang === "ru"
                    ? "Привязать Telegram"
                    : "Telegram hisobini bog‘lash"
                  : t.auth.telegramSignIn}
              </span>
            </button>
          ) : (
            <>
              <button
                onClick={startWebTelegramChallenge}
                disabled={loading || creatingChallenge}
                className="group relative flex w-full items-center justify-center gap-3 rounded-2xl bg-[#167d4f] text-white px-5 py-3.5 text-sm font-semibold shadow-sm hover:bg-[#1b8d5a] active:scale-[0.99] transition-all disabled:opacity-60"
              >
                <svg className="h-5 w-5 fill-white shrink-0" viewBox="0 0 24 24">
                  <path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm4.64 6.8c-.15 1.58-.8 5.42-1.13 7.19-.14.75-.42 1-.68 1.03-.58.05-1.02-.38-1.58-.75-.88-.58-1.38-.94-2.23-1.5-.99-.65-.35-1.01.22-1.59.15-.15 2.71-2.48 2.76-2.69a.2.2 0 00-.05-.18c-.06-.05-.14-.03-.21-.02-.09.02-1.49.95-4.22 2.79-.4.27-.76.41-1.08.4-.36-.01-1.04-.2-1.55-.37-.63-.2-1.12-.31-1.08-.66.02-.18.27-.36.74-.55 2.92-1.27 4.86-2.11 5.83-2.51 2.78-1.16 3.35-1.36 3.73-1.36.08 0 .27.02.39.12.1.08.13.19.14.27-.01.06.01.24 0 .38z" />
                </svg>
                <span>
                  {user && !user.telegram_verified
                    ? lang === "ru"
                      ? "Привязать Telegram"
                      : "Telegram hisobini bog‘lash"
                    : t.auth.telegramSignIn}
                </span>
              </button>

              {challengeUrl && (
                <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-left text-xs text-emerald-900 space-y-1.5">
                  <p className="font-medium">
                    {lang === "ru"
                      ? "Откройте Telegram-бот, нажмите Start и при необходимости поделитесь номером телефона:"
                      : "Telegram botni oching, Start bosing va kerak bo‘lsa telefon raqamingizni yuboring:"}
                  </p>
                  <a
                    href={challengeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center font-semibold text-emerald-700 underline hover:text-emerald-800"
                  >
                    {lang === "ru" ? "Открыть @angrenestate_bot ↗" : "@angrenestate_bot ni ochish ↗"}
                  </a>
                  {linkUnavailable && (
                    <p className="text-emerald-800/90">
                      {lang === "ru"
                        ? "Привязка Google и Telegram пока недоступна: вы войдёте через Telegram-аккаунт (он нужен для подачи объявлений)."
                        : "Google va Telegram hisoblarini bog‘lash hozircha mavjud emas: siz Telegram hisobingiz orqali kirasiz (e’lon joylash uchun shu kerak)."}
                    </p>
                  )}
                </div>
              )}
            </>
          )}

          {needsBotRegistration && isTelegram && (
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-left text-xs text-emerald-900 space-y-2" data-testid="mini-app-bot-registration">
              <p className="font-medium">
                {lang === "ru"
                  ? "Вы ещё не зарегистрированы. Откройте бота, нажмите «📱 Отправить номер телефона», затем вернитесь сюда и нажмите «Войти» ещё раз."
                  : "Siz hali ro‘yxatdan o‘tmagansiz. Botni oching, «📱 Telefon raqamimni yuborish» tugmasini bosing, so‘ng shu yerga qaytib, «Kirish»ni yana bosing."}
              </p>
              <button type="button" onClick={openBotRegistration} className="inline-flex items-center rounded-lg bg-[#167d4f] px-3 py-1.5 font-bold text-white">
                {lang === "ru" ? "Открыть @angrenestate_bot" : "@angrenestate_bot ni ochish"}
              </button>
            </div>
          )}

          {challengeError && (
            <p className="text-xs font-medium text-red-600">{challengeError}</p>
          )}

          {/* Optional Google OAuth Sign-In OR Link Google to Telegram account */}
          {(!user || (!user.google_linked && !isTelegram)) && (
            <button
              onClick={() => {
                if (user && typeof window !== "undefined") {
                  const target = new URL(window.location.href);
                  target.searchParams.set("link_google", "1");
                  handleGoogleLogin(`${target.pathname}${target.search}`);
                  return;
                }
                handleGoogleLogin();
              }}
              disabled={loading}
              className="group relative flex w-full items-center justify-center gap-3 rounded-2xl border border-brand-border bg-white px-5 py-3.5 text-sm font-semibold text-brand-text shadow-subtle hover:border-brand-primary/40 hover:bg-brand-canvas active:scale-[0.99] transition-all disabled:opacity-60"
            >
              <svg className="h-5 w-5" viewBox="0 0 24 24">
                <path
                  fill="#4285F4"
                  d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
                />
                <path
                  fill="#34A853"
                  d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                />
                <path
                  fill="#FBBC05"
                  d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.06H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.94l2.85-2.22.81-.63z"
                />
                <path
                  fill="#EA4335"
                  d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.06l3.66 2.84c.87-2.6 3.3-4.52 6.16-4.52z"
                />
              </svg>
              <span>
                {user
                  ? lang === "ru"
                    ? "Привязать Google-аккаунт"
                    : "Google hisobini bog‘lash"
                  : t.auth.googleSignIn}
              </span>
            </button>
          )}
        </div>

        <p className="text-xs text-brand-subtle">{t.auth.guestNotice}</p>
        <p className="text-[11px] leading-snug text-brand-subtle" data-testid="auth-telegram-rule">
          {lang === "ru"
            ? "Подать объявление можно только через Telegram (номер подтверждается в боте). Google — для избранного и профиля."
            : "E’lon berish faqat Telegram orqali (raqam botda tasdiqlanadi). Google — saqlanganlar va profil uchun."}
        </p>
      </div>
    </Modal>
  );
}
