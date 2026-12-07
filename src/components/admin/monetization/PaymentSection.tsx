"use client";

import React, { useEffect, useState } from "react";
import { Calculator, Gift, Power, Save, Settings2, Tag } from "lucide-react";
import { formatSum, type Locale } from "@/lib/monetization/client";
import { Field, Loading, MoneyInput, Notice, Panel, Toggle, adminApi, btnPrimary, inputCls, useAdminData, useNotice, useT } from "./shared";

/**
 * «Тўлов»: global monetization switch, how many listings are free per user, the price
 * of a paid listing and the payment rules. One source of truth: mon_settings() and the
 * listing_tariffs table; the listing form on every platform reads them through the API.
 * (The Standard / Premium tiers were removed.)
 */

interface Settings {
  enabled: boolean;
  listing_payment_enabled: boolean;
  sticker_payment_enabled: boolean;
  free_first_listing_enabled: boolean;
  free_listing_limit: number;
  order_ttl_minutes: number;
  revision_attempts: number;
  promo_codes_enabled?: boolean;
}

interface Tariff {
  code: string;
  label_uz: string;
  label_ru: string;
  price_uzs: number;
  is_active: boolean;
  sort_order: number;
}

export function PaymentSection({ locale }: { locale: Locale }) {
  const t = useT(locale);
  const settings = useAdminData<Settings>("settings", locale);
  const tariffs = useAdminData<Tariff[]>("listing-tariffs", locale);
  const { notice, show, clear } = useNotice();
  const [form, setForm] = useState<Settings | null>(null);
  const [nextPrice, setNextPrice] = useState("");
  const [firstPrice, setFirstPrice] = useState("");
  const [busy, setBusy] = useState(false);

  const first = tariffs.data?.find((x) => x.code === "first_listing");
  const next = tariffs.data?.find((x) => x.code === "next_listing");

  useEffect(() => {
    if (settings.data) setForm(settings.data);
  }, [settings.data]);
  useEffect(() => {
    if (next) setNextPrice(String(next.price_uzs));
    if (first) setFirstPrice(String(first.price_uzs));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tariffs.data]);

  if (!form || !tariffs.data) {
    const err = settings.error || tariffs.error;
    return err ? <Notice notice={{ ok: false, text: err }} /> : <Loading />;
  }

  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => setForm({ ...form, [k]: v });

  async function save() {
    if (!form) return;
    setBusy(true);
    clear();
    const patch = {
      enabled: form.enabled,
      listing_payment_enabled: form.listing_payment_enabled,
      sticker_payment_enabled: form.sticker_payment_enabled,
      free_first_listing_enabled: form.free_first_listing_enabled,
      free_listing_limit: Number(form.free_listing_limit),
      order_ttl_minutes: Number(form.order_ttl_minutes),
      revision_attempts: Number(form.revision_attempts),
      ...(form.promo_codes_enabled === undefined ? {} : { promo_codes_enabled: Boolean(form.promo_codes_enabled) }),
    };
    const r = await adminApi("settings", { method: "PATCH", body: JSON.stringify(patch) }, locale);
    if (!r.ok) {
      setBusy(false);
      return show(false, r.message || "error");
    }
    const saveTariff = async (tariff: Tariff | undefined, price: string) => {
      if (!tariff || price === "" || Number(price) === Number(tariff.price_uzs)) return { ok: true } as any;
      return adminApi(
        "listing-tariffs",
        { method: "POST", body: JSON.stringify({ ...tariff, price_uzs: Number(price) }) },
        locale
      );
    };
    const a = await saveTariff(next, nextPrice);
    const b = a.ok ? await saveTariff(first, firstPrice) : a;
    setBusy(false);
    show(b.ok, b.ok ? t("Saqlandi. Yangi qiymatlar faqat yangi arizalarga ta’sir qiladi.", "Сохранено. Новые значения действуют только на новые заявки.") : b.message || "error");
    settings.reload();
    tariffs.reload();
  }

  const freeCount = form.free_first_listing_enabled ? Number(form.free_listing_limit) : 0;

  return (
    <div className="space-y-4" data-testid="mon-payment-settings">
      <Notice notice={notice} onClose={clear} />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_minmax(280px,340px)] items-start">
        <div className="space-y-4">
          <Panel icon={Power} title={t("Asosiy kalit", "Главный выключатель")}>
            <Toggle
              testId="setting-enabled"
              checked={form.enabled}
              onChange={(v) => set("enabled", v)}
              label={t("Monetizatsiya yoqilgan", "Монетизация включена")}
              description={t(
                "O‘chirilsa, yangi pullik buyurtmalar yaratilmaydi. To‘langan buyurtmalar, faol stikerlar va e’lonlar saqlanadi.",
                "Если выключить, новые платные заказы не создаются. Оплаченные заказы, активные стикеры и объявления сохраняются."
              )}
            />
          </Panel>

          <Panel icon={Gift} title={t("Bepul e’lonlar", "Бесплатные объявления")} subtitle={t("Har bir foydalanuvchiga (Telegram raqami bo‘yicha ham tekshiriladi).", "На каждого пользователя (проверяется и по номеру Telegram).")}>
            <div className="space-y-3">
              <Toggle
                testId="setting-free_first_listing_enabled"
                checked={form.free_first_listing_enabled}
                onChange={(v) => set("free_first_listing_enabled", v)}
                label={t("Bepul e’lon berish imkoniyati", "Бесплатные размещения")}
              />
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("Bepul e’lonlar soni (1 foydalanuvchiga)", "Бесплатных объявлений на пользователя")} hint={t("0–10. Rad etilgan yoki bekor qilingan ariza bepul huquqni qaytaradi.", "0–10. Отклонённая или отменённая заявка возвращает право.")}>
                  <input
                    data-testid="setting-free_listing_limit"
                    type="number"
                    min={0}
                    max={10}
                    className={inputCls}
                    disabled={!form.free_first_listing_enabled}
                    value={form.free_listing_limit}
                    onChange={(e) => set("free_listing_limit", Math.max(0, Math.min(10, Number(e.target.value) || 0)))}
                  />
                </Field>
                <Field label={t("Bepul e’lon narxi", "Цена бесплатного объявления")} hint={t("Odatda 0 so‘m.", "Обычно 0 сум.")}>
                  <MoneyInput testId="tariff-first-price" value={firstPrice} onChange={setFirstPrice} disabled={!form.free_first_listing_enabled} />
                </Field>
              </div>
            </div>
          </Panel>

          <Panel icon={Tag} title={t("Pullik e’lon (ariza) narxi", "Цена платного объявления (заявки)")}>
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label={t("Bepul limitdan keyingi har bir e’lon", "Каждое объявление после бесплатного лимита")}>
                <MoneyInput testId="tariff-next-price" value={nextPrice} onChange={setNextPrice} />
              </Field>
              <div className="flex items-end">
                <Toggle
                  testId="setting-listing_payment_enabled"
                  checked={form.listing_payment_enabled}
                  onChange={(v) => set("listing_payment_enabled", v)}
                  label={t("E’lon pullik", "Объявление платное")}
                  description={t("O‘chirilsa, e’lon bepul (stikerlar alohida).", "Если выключить, объявление бесплатно (стикеры отдельно).")}
                />
              </div>
            </div>
          </Panel>

          <Panel icon={Settings2} title={t("To‘lov sozlamalari", "Настройки оплаты")}>
            <div className="space-y-3">
              <Toggle
                testId="setting-sticker_payment_enabled"
                checked={form.sticker_payment_enabled}
                onChange={(v) => set("sticker_payment_enabled", v)}
                label={t("Stikerlar pullik", "Стикеры платные")}
                description={t("O‘chirilsa, pullik stikerli ariza qabul qilinmaydi.", "Если выключить, заявки с платными стикерами не принимаются.")}
              />
              {form.promo_codes_enabled !== undefined && (
                <Toggle
                  testId="setting-promo_codes_enabled"
                  checked={Boolean(form.promo_codes_enabled)}
                  onChange={(v) => set("promo_codes_enabled", v)}
                  label={t("Promokodlar qabul qilinadi", "Промокоды принимаются")}
                />
              )}
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label={t("To‘lov muddati (daqiqa)", "Срок оплаты (минут)")} hint={t("30–10080. Muddati o‘tgan to‘lovni mijoz qayta ochadi (narx o‘zgarmaydi).", "30–10080. Истёкшую оплату клиент открывает заново (цена та же).")}>
                  <input type="number" min={30} max={10080} className={inputCls} value={form.order_ttl_minutes} onChange={(e) => set("order_ttl_minutes", Number(e.target.value) || 30)} />
                </Field>
                <Field label={t("Tuzatish urinishlari", "Попыток исправления")} hint="0–10">
                  <input type="number" min={0} max={10} className={inputCls} value={form.revision_attempts} onChange={(e) => set("revision_attempts", Number(e.target.value) || 0)} />
                </Field>
              </div>
            </div>
          </Panel>

          <div className="sticky bottom-3 z-10 flex justify-end">
            <button data-testid="settings-save" type="button" className={`${btnPrimary} px-5 py-2.5 text-sm shadow-lg`} disabled={busy} onClick={save}>
              <Save className="h-4 w-4" /> {t("Saqlash", "Сохранить")}
            </button>
          </div>
        </div>

        <Panel icon={Calculator} title={t("Natija (yangi arizalar uchun)", "Итог (для новых заявок)")}>
          <ul className="space-y-2.5 text-sm text-slate-700">
            <li className="flex items-start justify-between gap-3">
              <span>{t("Monetizatsiya", "Монетизация")}</span>
              <b className={form.enabled ? "text-[#167d4f]" : "text-slate-400"}>{form.enabled ? t("Yoqilgan", "Включена") : t("O‘chiq", "Выключена")}</b>
            </li>
            <li className="flex items-start justify-between gap-3">
              <span>{t("Bepul e’lonlar", "Бесплатных объявлений")}</span>
              <b>{freeCount}</b>
            </li>
            <li className="flex items-start justify-between gap-3">
              <span>{t("Keyingi e’lon", "Следующее объявление")}</span>
              <b>{form.listing_payment_enabled ? formatSum(Number(nextPrice || 0), locale) : t("bepul", "бесплатно")}</b>
            </li>
            <li className="flex items-start justify-between gap-3">
              <span>{t("Stikerlar", "Стикеры")}</span>
              <b>{form.sticker_payment_enabled ? t("katalog narxida", "по цене каталога") : t("qabul qilinmaydi", "не принимаются")}</b>
            </li>
          </ul>
          <p className="mt-4 rounded-2xl bg-slate-50 p-3 text-[11px] leading-relaxed text-slate-500">
            {t(
              "Jami = e’lon narxi + tanlangan stikerlar − promokod. Narxni faqat server hisoblaydi; har bir buyurtma narx, chegirma, stikerlar va karta nusxasini o‘zgarmas saqlaydi.",
              "Итого = цена объявления + выбранные стикеры − промокод. Цену считает только сервер; каждый заказ хранит неизменные цену, скидку, стикеры и копию карты."
            )}
          </p>
        </Panel>
      </div>
    </div>
  );
}
