"use client";

import React, { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import { usePathname, useRouter } from "next/navigation";
import {
  LayoutDashboard,
  LineChart,
  Building2,
  PlusCircle,
  UserCheck,
  Users,
  Inbox,
  ClipboardList,
  FileEdit,
  Compass,
  Settings,
  LogOut,
  Menu,
  X,
  Globe,
  ExternalLink,
  Shield,
  ChevronRight,
  Share2,
  ShieldCheck,
  Coins,
  Bot,
} from "lucide-react";
import { useLanguage } from "@/context/LanguageContext";
import { MONETIZATION_SECTIONS } from "@/components/admin/monetization/shared";

type NavChild = { href: string; label: string; active: boolean };
type NavItem = { href: string; label: string; icon: React.ComponentType<{ className?: string }>; active: boolean; children?: NavChild[] };

export default function AdminLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const { locale, setLocale } = useLanguage();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Bypass layout completely on /admin/login
  if (pathname === "/admin/login") {
    return <>{children}</>;
  }

  const navItems: NavItem[] = [
    {
      href: "/admin",
      label: locale === "uz" ? "Dashboard" : "Обзор",
      icon: LayoutDashboard,
      active: pathname === "/admin",
    },
    {
      href: "/admin/analytics",
      label: locale === "uz" ? "Analitika" : "Аналитика",
      icon: LineChart,
      active: pathname.startsWith("/admin/analytics"),
    },
    {
      href: "/admin/properties",
      label: locale === "uz" ? "Obyektlar" : "Объекты",
      icon: Building2,
      active: pathname === "/admin/properties" || (pathname.startsWith("/admin/properties") && pathname !== "/admin/properties/new"),
    },
    {
      href: "/admin/properties/new",
      label: locale === "uz" ? "Obyekt qo‘shish" : "Добавить объект",
      icon: PlusCircle,
      active: pathname === "/admin/properties/new",
    },
    {
      href: "/admin/arizalar",
      label: locale === "uz" ? "Arizalar" : "Заявки",
      icon: ClipboardList,
      active: pathname.startsWith("/admin/arizalar"),
    },
    {
      href: "/admin/moderatsiya",
      label: locale === "uz" ? "Moderatsiya" : "Модерация",
      icon: ShieldCheck,
      active: pathname.startsWith("/admin/moderatsiya"),
    },
    {
      // Telegram bot applications and AI drafts from Instagram links (never auto-published).
      href: "/admin/ai-import",
      label: locale === "uz" ? "Avtomatik obyekt qo‘shish" : "Автодобавление объектов",
      icon: Bot,
      active: pathname.startsWith("/admin/ai-import"),
    },
    {
      // One menu for the whole monetization module (the old «To‘lovlar» page is «Чек» now).
      href: "/admin/monetizatsiya",
      label: locale === "uz" ? "Monetizatsiya" : "Монетизация",
      icon: Coins,
      active: pathname.startsWith("/admin/monetizatsiya") || pathname.startsWith("/admin/tolovlar"),
      children: MONETIZATION_SECTIONS.map((sec) => ({
        href: `/admin/monetizatsiya/${sec.slug}`,
        label: sec.label[locale === "ru" ? "ru" : "uz"],
        active: pathname.startsWith(`/admin/monetizatsiya/${sec.slug}`) || (sec.slug === "chek" && pathname.startsWith("/admin/tolovlar")),
      })),
    },
    {
      href: "/admin/realtors",
      label: locale === "uz" ? "Rieltorlar" : "Риелторы",
      icon: UserCheck,
      active: pathname.startsWith("/admin/realtors"),
    },
    {
      href: "/admin/users",
      label: locale === "uz" ? "Foydalanuvchilar" : "Пользователи",
      icon: Users,
      active: pathname.startsWith("/admin/users"),
    },
    {
      href: "/admin/leads",
      label: locale === "uz" ? "Lidlar / Kontaktlar" : "Лиды / Заявки",
      icon: Inbox,
      active: pathname.startsWith("/admin/leads"),
    },
    {
      href: "/admin/content",
      label: locale === "uz" ? "Kontent (CMS)" : "Контент (CMS)",
      icon: FileEdit,
      active: pathname.startsWith("/admin/content"),
    },
    {
      href: "/admin/map",
      label: locale === "uz" ? "Xarita boshqaruvi" : "Управление картой",
      icon: Compass,
      active: pathname.startsWith("/admin/map"),
    },
    {
      href: "/admin/social",
      label: locale === "uz" ? "Ijtimoiy tarmoqlar" : "Соцсети",
      icon: Share2,
      active: pathname.startsWith("/admin/social"),
    },
    {
      href: "/admin/settings",
      label: locale === "uz" ? "Sozlamalar" : "Настройки",
      icon: Settings,
      active: pathname.startsWith("/admin/settings"),
    },
  ];

  const handleLogout = async () => {
    setIsLoggingOut(true);
    try {
      await fetch("/api/admin/auth/logout", { method: "POST" });
    } catch (e) {
      console.error("Logout error", e);
    }
    router.push("/admin/login");
    router.refresh();
  };

  // Find active item label for breadcrumb
  const activeNav = navItems.find((n) => n.active) || navItems[0];
  const activeChild = activeNav.children?.find((c) => c.active);

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row text-slate-800 antialiased font-sans">
      {/* Mobile & Tablet Top Navigation */}
      <div className="lg:hidden sticky top-0 z-40 lg-glass-brand border-x-0 border-t-0 text-white px-4 py-3 flex items-center justify-between">
        <Link href="/admin" className="flex items-center gap-2.5 group">
          <div className="relative h-8 w-[40px] shrink-0">
            <Image src="/logo-white.png" alt="ANGREN ESTATE" fill className="object-contain" priority />
          </div>
          <div className="flex flex-col justify-center">
            <span className="font-extrabold tracking-wider text-xs text-white leading-none whitespace-nowrap">
              ANGREN ESTATE
            </span>
            <span className="silver-metallic-text text-[8px] font-bold tracking-[0.18em] uppercase leading-none mt-1 whitespace-nowrap">
              Admin Panel
            </span>
          </div>
        </Link>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setLocale(locale === "uz" ? "ru" : "uz")}
            className="flex items-center gap-1 bg-white/10 text-white rounded-lg px-2.5 py-1 text-xs font-bold border border-white/20"
          >
            <Globe className="h-3 w-3 text-[#2db477]" />
            <span>{locale.toUpperCase()}</span>
          </button>
          <button
            onClick={() => setMobileMenuOpen(!mobileMenuOpen)}
            className="p-1.5 rounded-lg bg-white/10 text-white"
            aria-label="Toggle menu"
          >
            {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>

      {/* Mobile & Tablet Drawer Menu */}
      {mobileMenuOpen && (
        <div className="lg:hidden bg-[#0b3824] text-white px-3 py-4 space-y-1 border-b border-white/10 shadow-2xl z-30">
          <div className="px-3 py-1 text-[10px] uppercase tracking-wider font-extrabold text-[#2db477]/60">
            {locale === "uz" ? "Menyu" : "Меню"}
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.href}>
                <Link
                  href={item.href}
                  onClick={() => setMobileMenuOpen(false)}
                  aria-current={item.active && !item.children?.some((c) => c.active) ? "page" : undefined}
                  className={`flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-colors ${
                    item.active
                      ? "bg-[#167d4f] text-white font-bold"
                      : "text-white/75 hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Icon className="h-4 w-4 text-[#2db477] shrink-0" />
                  <span>{item.label}</span>
                </Link>
                {item.children && (
                  <div className="ml-6 mt-1 grid grid-cols-3 gap-1 border-l border-white/10 pl-3">
                    {item.children.map((c) => (
                      <Link
                        key={c.href}
                        href={c.href}
                        onClick={() => setMobileMenuOpen(false)}
                        aria-current={c.active ? "page" : undefined}
                        className={`rounded-lg px-2 py-2 text-center text-[11px] font-bold transition-colors ${
                          c.active ? "bg-white/20 text-white" : "text-white/70 hover:bg-white/10 hover:text-white"
                        }`}
                      >
                        {c.label}
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
          <div className="pt-3 mt-2 border-t border-white/10 flex items-center justify-between px-3">
            <Link
              href="/"
              target="_blank"
              className="text-xs text-white/80 flex items-center gap-1 hover:text-white"
            >
              <span>{locale === "uz" ? "Saytni ko‘rish" : "Открыть сайт"}</span>
              <ExternalLink className="h-3 w-3" />
            </Link>
            <button
              onClick={handleLogout}
              className="text-xs text-red-300 hover:text-red-200 font-bold flex items-center gap-1"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span>{locale === "uz" ? "Chiqish" : "Выйти"}</span>
            </button>
          </div>
        </div>
      )}

      {/* Desktop Persistent Sidebar */}
      <aside className="hidden lg:flex flex-col w-64 bg-gradient-to-b from-[#1b8d5a] via-[#167d4f] to-[#11683f] text-white shrink-0 border-r border-white/10 shadow-[inset_-1px_0_0_rgba(255,255,255,0.08),8px_0_32px_-16px_rgba(11,56,36,0.45)] min-h-screen sticky top-0 h-screen select-none">
        {/* Brand Header */}
        <div className="p-4 border-b border-white/10 flex items-center justify-between">
          <Link href="/admin" className="flex items-center gap-2.5 group">
            <div className="relative h-9 w-[46px] shrink-0 group-hover:scale-105 transition-transform">
              <Image src="/logo-white.png" alt="ANGREN ESTATE" fill className="object-contain" priority />
            </div>
            <div className="flex flex-col justify-center">
              <span className="font-extrabold tracking-wider text-xs text-white leading-none whitespace-nowrap">
                ANGREN ESTATE
              </span>
              <span className="silver-metallic-text text-[8px] font-bold tracking-[0.18em] uppercase leading-none mt-1 whitespace-nowrap">
                {locale === "uz" ? "Boshqaruv markazi" : "Центр управления"}
              </span>
            </div>
          </Link>
        </div>

        {/* Navigation items */}
        <div className="flex-1 px-3 py-4 space-y-1 overflow-y-auto custom-scrollbar">
          <div className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-wider text-white/50">
            {locale === "uz" ? "Boshqaruv bo‘limlari" : "Разделы управления"}
          </div>
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <div key={item.href}>
                <Link
                  href={item.href}
                  aria-current={item.active && !item.children?.some((c) => c.active) ? "page" : undefined}
                  className={`lg-press flex items-center gap-3 px-3.5 py-2.5 rounded-2xl text-xs font-semibold transition-all ${
                    item.active
                      ? "bg-white/[0.16] text-white border border-white/20 shadow-[inset_0_1px_0_rgba(255,255,255,0.28),0_8px_18px_-12px_rgba(0,0,0,0.55)] font-bold"
                      : "text-white/80 border border-transparent hover:bg-white/10 hover:text-white"
                  }`}
                >
                  <Icon
                    className={`h-4 w-4 shrink-0 ${
                      item.active ? "text-white" : "text-white/60"
                    }`}
                  />
                  <span className="truncate">{item.label}</span>
                </Link>
                {item.children && item.active && (
                  <ul className="ml-5 mt-1 mb-1 space-y-0.5 border-l border-white/15 pl-3">
                    {item.children.map((c) => (
                      <li key={c.href}>
                        <Link
                          href={c.href}
                          aria-current={c.active ? "page" : undefined}
                          className={`block rounded-xl px-3 py-1.5 text-[11px] font-semibold transition-colors ${
                            c.active ? "bg-white/15 text-white font-bold" : "text-white/70 hover:bg-white/10 hover:text-white"
                          }`}
                        >
                          {c.label}
                        </Link>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            );
          })}
        </div>

        {/* Bottom Section: Language Switcher, Admin Profile, Logout */}
        <div className="p-3 border-t border-white/10 space-y-2 bg-[#0b3824]/90">
          {/* Language Switch */}
          <div className="flex items-center justify-between px-3 py-1.5 rounded-xl bg-white/5 border border-white/10 text-xs">
            <span className="text-[11px] text-white/90 font-medium flex items-center gap-1.5">
              <Globe className="h-3 w-3" />
              {locale === "uz" ? "Til" : "Язык"}
            </span>
            <div className="flex items-center gap-1">
              <button
                onClick={() => setLocale("uz")}
                className={`px-2 py-0.5 rounded text-[11px] font-bold transition-colors ${
                  locale === "uz" ? "bg-white/20 text-white" : "text-white/80 hover:text-white"
                }`}
              >
                UZ
              </button>
              <span className="text-white/20">|</span>
              <button
                onClick={() => setLocale("ru")}
                className={`px-2 py-0.5 rounded text-[11px] font-bold transition-colors ${
                  locale === "ru" ? "bg-white/20 text-white" : "text-white/80 hover:text-white"
                }`}
              >
                RU
              </button>
            </div>
          </div>

          {/* Admin User Profile & Logout */}
          <div className="p-2.5 rounded-xl bg-white/5 border border-white/10 flex items-center justify-between">
            <div className="flex items-center gap-2.5 overflow-hidden">
              <div className="h-8 w-8 rounded-lg bg-[#167d4f] text-white flex items-center justify-center font-black text-xs shrink-0 shadow-inner">
                AD
              </div>
              <div className="overflow-hidden">
                <div className="text-xs font-bold text-white truncate">Administrator</div>
                <div className="text-[10px] text-white/80 truncate">admin@angrenestate.uz</div>
              </div>
            </div>

            <button
              onClick={handleLogout}
              disabled={isLoggingOut}
              title={locale === "uz" ? "Tizimdan chiqish" : "Выйти из системы"}
              className="p-1.5 rounded-lg text-white/80 hover:text-red-400 hover:bg-white/10 transition-colors shrink-0"
            >
              <LogOut className="h-4 w-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="flex-1 flex flex-col min-w-0 overflow-y-auto">
        {/* Desktop Top Header Bar */}
        <div className="hidden lg:flex items-center justify-between px-8 py-3.5 bg-white/80 backdrop-blur-xl backdrop-saturate-150 border-b border-[#dee8e3]/80 sticky top-0 z-20 shadow-xs">
          <div className="flex items-center gap-2 text-xs text-slate-600 font-medium">
            <span>Admin</span>
            <ChevronRight className="h-3 w-3 text-slate-400" />
            <span className={activeChild ? "text-slate-600" : "font-bold text-slate-900"}>{activeNav.label}</span>
            {activeChild && (
              <>
                <ChevronRight className="h-3 w-3 text-slate-400" />
                <span className="font-bold text-slate-900">{activeChild.label}</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-3">
            {/* Quick Language Switcher */}
            <div className="flex items-center gap-1 bg-slate-100 p-1 rounded-xl border border-slate-200 text-xs">
              <Globe className="h-3.5 w-3.5 text-slate-500 ml-1 mr-0.5" />
              <button
                onClick={() => setLocale("uz")}
                className={`px-2 py-0.5 rounded-lg font-bold transition-colors ${
                  locale === "uz" ? "bg-white text-[#167d4f] shadow-xs" : "text-slate-500 hover:text-slate-800"
                }`}
              >
                UZ
              </button>
              <span className="text-slate-300">|</span>
              <button
                onClick={() => setLocale("ru")}
                className={`px-2 py-0.5 rounded-lg font-bold transition-colors ${
                  locale === "ru" ? "bg-white text-[#167d4f] shadow-xs" : "text-slate-500 hover:text-slate-800"
                }`}
              >
                RU
              </button>
            </div>

            <Link
              href="/"
              target="_blank"
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-bold transition-colors"
            >
              <span>{locale === "uz" ? "Saytni ochish" : "Открыть сайт"}</span>
              <ExternalLink className="h-3 w-3 text-slate-500" />
            </Link>
          </div>
        </div>

        {/* Page Content */}
        <div className="flex-1">
          {children}
        </div>
      </main>
    </div>
  );
}
