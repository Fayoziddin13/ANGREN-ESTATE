"use client";

import { notFound } from "next/navigation";
import { useLanguage } from "@/context/LanguageContext";
import { CardSection } from "@/components/admin/monetization/CardSection";
import { StickerSection } from "@/components/admin/monetization/StickerSection";
import { PaymentSection } from "@/components/admin/monetization/PaymentSection";
import { PromoSection } from "@/components/admin/monetization/PromoSection";
import { ReferralSection } from "@/components/admin/monetization/ReferralSection";
import { CheckSection } from "@/components/admin/monetization/CheckSection";

const SECTIONS = {
  karta: CardSection,
  stiker: StickerSection,
  tolov: PaymentSection,
  promokod: PromoSection,
  referal: ReferralSection,
  chek: CheckSection,
} as const;

export default function MonetizationSectionPage({ params }: { params: { section: string } }) {
  const { locale } = useLanguage();
  const Section = SECTIONS[params.section as keyof typeof SECTIONS];
  if (!Section) notFound();
  return <Section locale={locale === "ru" ? "ru" : "uz"} />;
}
