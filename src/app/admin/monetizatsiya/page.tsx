"use client";

import { useLanguage } from "@/context/LanguageContext";
import { MonetizationOverview } from "@/components/admin/monetization/Overview";

export default function MonetizationAdminPage() {
  const { locale } = useLanguage();
  return <MonetizationOverview locale={locale === "ru" ? "ru" : "uz"} />;
}
