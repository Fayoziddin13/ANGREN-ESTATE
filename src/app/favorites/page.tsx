"use client";

import React, { useState } from "react";
import Link from "next/link";
import { Header } from "@/components/layout/Header";
import { Footer } from "@/components/layout/Footer";
import { MobileBottomNav } from "@/components/layout/MobileBottomNav";
import { PropertyCard } from "@/components/property/PropertyCard";
import { PropertyDetailModal } from "@/components/property/PropertyDetailModal";
import { useFavorites } from "@/lib/favoriteStore";
import { useProperties } from "@/lib/propertyStore";
import { useLanguage } from "@/context/LanguageContext";
import { useAuth } from "@/context/AuthContext";
import { Property } from "@/lib/types";
import { Heart, ArrowRight, Building2, Lock, Sparkles } from "lucide-react";

export default function FavoritesPage() {
  const { locale, t } = useLanguage();
  const { user, loading: authLoading, openAuthModal, handleGoogleLogin } = useAuth();
  const { favoriteIds, isLoaded } = useFavorites();
  const { properties } = useProperties();

  const [selectedProperty, setSelectedProperty] = useState<Property | null>(null);
  const [isDetailOpen, setIsDetailOpen] = useState(false);

  // Filter properties that user favorited
  const favoriteProperties = properties.filter((p) => favoriteIds.includes(p.id));

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
      {/* 1. Main Header */}
      <Header />

      {/* 2. Top Banner */}
      <div className="bg-[#167d4f] text-white py-8 sm:py-12 border-b border-white/10">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-[#2db477] text-xs font-bold tracking-wider uppercase">
                <Heart className="h-4 w-4 fill-red-400 text-red-400" />
                <span>{locale === "uz" ? "Saqlanganlar" : "Избранное"}</span>
              </div>
              <h1 className="text-2xl sm:text-3xl font-black tracking-tight">
                {locale === "uz" ? "Sizga ma’qul kelgan obyektlar" : "Сохранённые объекты недвижимости"}
              </h1>
              <p className="text-xs sm:text-sm text-[#eaf5f0]/90">
                {locale === "uz"
                  ? "Angrendagi o‘zingizga yoqqan ko‘chmas mulklarni qulay tarzda solishtiring"
                  : "Сравнивайте понравившиеся объекты недвижимости в Ангрене"}
              </p>
            </div>

            <div className="flex items-center gap-3">
              <div className="px-4 py-2 rounded-2xl bg-white/10 backdrop-blur-md border border-white/20 text-xs font-bold text-white flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-[#2db477] animate-pulse" />
                <span>
                  {user ? favoriteProperties.length : favoriteIds.length} {locale === "uz" ? "ta e’lon" : "объектов"}
                </span>
              </div>
              <Link
                href="/"
                className="flex items-center gap-1.5 px-4 py-2 rounded-2xl bg-white text-[#167d4f] hover:bg-[#eaf5f0]/40 text-xs font-bold shadow-md transition-all active:scale-95"
              >
                <span>{locale === "uz" ? "Xaritaga qaytish" : "На карту"}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        </div>
      </div>

      {/* 3. Main Content */}
      <main className="flex-1 mx-auto max-w-7xl w-full px-4 sm:px-6 lg:px-8 py-8 sm:py-12 space-y-6">
        {!user ? (
          /* Saved listings are an account feature: sign-in is asked for here (Telegram or Google).
             Favourites saved on this device are kept and moved into the account after sign-in. */
          <div className="mx-auto max-w-md space-y-5 rounded-3xl border border-slate-100 bg-white px-6 py-10 text-center shadow-card" data-testid="favorites-auth-gate">
            <div className="mx-auto flex h-14 w-14 items-center justify-center rounded-3xl bg-[#eaf5f0] text-[#167d4f]">
              <Lock className="h-7 w-7" />
            </div>
            <div className="space-y-2">
              <h2 className="text-lg font-black text-slate-900 sm:text-xl">
                {locale === "uz" ? "Saqlanganlarni ko‘rish uchun kiring" : "Войдите, чтобы открыть избранное"}
              </h2>
              <p className="text-xs leading-relaxed text-slate-500 sm:text-sm">
                {authLoading
                  ? (locale === "uz" ? "Tekshirilmoqda…" : "Проверяем…")
                  : favoriteIds.length > 0
                    ? (locale === "uz"
                        ? `Shu qurilmada ${favoriteIds.length} ta e’lon saqlangan. Kirganingizdan keyin ular hisobingizga o‘tkaziladi va barcha qurilmalarda ko‘rinadi.`
                        : `На этом устройстве сохранено объектов: ${favoriteIds.length}. После входа они перенесутся в аккаунт и будут доступны на всех устройствах.`)
                    : (locale === "uz"
                        ? "Telegram yoki Google orqali kiring — saqlangan e’lonlar barcha qurilmalarda ko‘rinadi."
                        : "Войдите через Telegram или Google — избранное будет доступно на всех устройствах.")}
              </p>
            </div>
            <div className="mx-auto flex max-w-xs flex-col gap-2.5">
              <button
                type="button"
                onClick={openAuthModal}
                disabled={authLoading}
                className="rounded-2xl bg-[#167d4f] px-5 py-3 text-sm font-bold text-white shadow-sm transition hover:bg-[#145d3c] active:scale-[0.99] disabled:opacity-60"
              >
                {locale === "uz" ? "Telegram orqali kirish" : "Войти через Telegram"}
              </button>
              <button
                type="button"
                onClick={() => handleGoogleLogin("/favorites")}
                disabled={authLoading}
                className="rounded-2xl border border-slate-200 bg-white px-5 py-3 text-sm font-bold text-slate-800 transition hover:bg-slate-50 active:scale-[0.99] disabled:opacity-60"
              >
                {locale === "uz" ? "Google orqali kirish" : "Войти через Google"}
              </button>
            </div>
          </div>
        ) : null}
        {!user ? null : favoriteProperties.length === 0 ? (
          /* Authenticated Empty State */
          <div className="max-w-md mx-auto text-center py-16 px-6 rounded-3xl bg-white border border-slate-100 shadow-card space-y-4">
            <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-3xl bg-[#eaf5f0]/40 text-[#167d4f] shadow-inner">
              <Heart className="h-8 w-8 text-[#167d4f]" />
            </div>
            <div className="space-y-2">
              <h2 className="text-lg sm:text-xl font-black text-slate-900">
                {locale === "uz" ? "Hozircha saqlangan e’lonlar yo‘q" : "Пока нет сохранённых объектов"}
              </h2>
              <p className="text-xs sm:text-sm text-slate-500 leading-relaxed">
                {locale === "uz"
                  ? "Angren shahri xaritasidan o‘zingizga ma’qul kelgan kvartira, uy yoki yer maydonini tanlang va yurakcha tugmasini bosing."
                  : "Выберите подходящую квартиру, дом или участок на карте Ангрена и нажмите на сердечко."}
              </p>
            </div>
            <div className="pt-2">
              <Link
                href="/"
                className="inline-flex items-center gap-2 rounded-2xl bg-[#167d4f] px-6 py-3 text-xs font-extrabold text-white shadow-elevated hover:bg-[#167d4f] active:scale-95 transition-all"
              >
                <Building2 className="h-4 w-4" />
                <span>{locale === "uz" ? "Angren xaritasiga o‘tish" : "Перейти на карту Ангрена"}</span>
                <ArrowRight className="h-3.5 w-3.5" />
              </Link>
            </div>
          </div>
        ) : (
          /* Responsive Grid of Saved Properties */
          <div className="space-y-6">
            <div className="flex items-center justify-between">
              <span className="text-xs font-bold text-slate-500 uppercase tracking-wider">
                {locale === "uz" ? "Barcha saqlanganlar" : "Все сохранённые"} ({favoriteProperties.length})
              </span>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-6">
              {favoriteProperties.map((property) => (
                <div
                  key={property.id}
                  onClick={() => {
                    setSelectedProperty(property);
                    setIsDetailOpen(true);
                  }}
                  className="cursor-pointer"
                >
                  <PropertyCard property={property} />
                </div>
              ))}
            </div>
          </div>
        )}
      </main>

      {/* 4. Property Detail Modal */}
      <PropertyDetailModal
        property={selectedProperty}
        isOpen={isDetailOpen}
        onClose={() => setIsDetailOpen(false)}
      />

      {/* 5. Footer */}
      <Footer />

      {/* 6. Mobile Navigation */}
      <MobileBottomNav />
    </div>
  );
}
