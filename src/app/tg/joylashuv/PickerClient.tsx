"use client";

import dynamic from "next/dynamic";

/** MapLibre needs the browser: the picker is rendered on the client only. */
const TelegramLocationPicker = dynamic(() => import("@/components/telegram/TelegramLocationPicker").then((m) => m.TelegramLocationPicker), {
  ssr: false,
});

export function PickerClient({ lang }: { lang: "uz" | "ru" }) {
  return <TelegramLocationPicker lang={lang} />;
}
