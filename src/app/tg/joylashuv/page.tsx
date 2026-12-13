import type { Metadata } from "next";
import { PickerClient } from "./PickerClient";

/** «🗺 Xaritadan tanlash» — the bot's map point picker (Telegram Mini App). */
export const metadata: Metadata = {
  title: "Joylashuvni tanlash — Angren Estate",
  robots: { index: false, follow: false },
};

export default function LocationPickerPage({ searchParams }: { searchParams: { lang?: string } }) {
  return <PickerClient lang={searchParams?.lang === "ru" ? "ru" : "uz"} />;
}
