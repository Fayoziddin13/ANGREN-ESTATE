"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { CheckCircle2, ImagePlus, Loader2, Tag, X, Gift, CreditCard, AlertCircle } from "lucide-react";
import { useAuth } from "@/context/AuthContext";
import { TelegramRequiredPrompt } from "@/components/auth/TelegramRequiredPrompt";
import { formatSum, monApi, newIdempotencyKey, PROPERTY_TYPE_LABELS, type Locale } from "@/lib/monetization/client";

/**
 * Listing application with the monetization step (used when monetization is ON), the same
 * component on the website, mobile web and the Telegram Mini App. The server decides free /
 * paid and the price (base + stickers − promo code); this form only shows what the server
 * says. Stickers come from the admin catalog (API), never from the code. A paid application
 * continues to the payment page. Submitting requires a Telegram-verified phone.
 */

export interface MonetizedFormInitial {
  id?: string;
  payload?: any;
  photos?: string[];
  contact_name?: string;
  contact_phone?: string;
  preferred_channel?: "phone" | "telegram";
  admin_note?: string | null;
}

interface Props {
  locale: Locale;
  devTools?: boolean;
  /** Edit mode: send a corrected application back after a revision request. */
  initial?: MonetizedFormInitial;
  onDone?: () => void;
}

type Photo = { path: string; preview: string | null };

export function MonetizedListingForm({ locale, devTools, initial, onDone }: Props) {
  const t = (uz: string, ru: string) => (locale === "uz" ? uz : ru);
  const { user, loading: authLoading } = useAuth();
  const isEdit = Boolean(initial?.id);
  const p = initial?.payload || {};

  const [dealType, setDealType] = useState<"sale" | "rent">(p.deal_type || "sale");
  const [propertyType, setPropertyType] = useState<string>(p.property_type || "apartment");
  const [location, setLocation] = useState<string>(p.location || "");
  const [rooms, setRooms] = useState<string>(p.rooms ? String(p.rooms) : "3");
  const [area, setArea] = useState<string>(p.area ? String(p.area) : "");
  const [price, setPrice] = useState<string>(p.price ? String(p.price) : "");
  const [currency, setCurrency] = useState<"USD" | "UZS">(p.currency || "USD");
  const [description, setDescription] = useState<string>(p.description || "");
  const [name, setName] = useState<string>(initial?.contact_name || "");
  const [phone, setPhone] = useState<string>(initial?.contact_phone || "+998 ");
  const [channel, setChannel] = useState<"phone" | "telegram">(initial?.preferred_channel || "phone");
  const [photos, setPhotos] = useState<Photo[]>((initial?.photos || []).map((path) => ({ path, preview: null })));
  const [promo, setPromo] = useState("");
  const [promoInput, setPromoInput] = useState("");
  const [promoEnabled, setPromoEnabled] = useState(false);
  const [termsError, setTermsError] = useState<string | null>(null);
  // Simple pricing: catalog (stickers, tariffs) from the API, price confirmed by the server.
  const [pricingModel, setPricingModel] = useState<"simple" | "unavailable" | null>(null);
  const [catalog, setCatalog] = useState<{
    stickers: Array<{ code: string; label_uz: string; label_ru: string; description_uz?: string | null; description_ru?: string | null; price_uzs: number }>;
    first_listing?: { price_uzs: number; active: boolean } | null;
    next_listing?: { price_uzs: number; active: boolean } | null;
  } | null>(null);
  const [paymentsAvailable, setPaymentsAvailable] = useState(true);
  const [stickers, setStickers] = useState<string[]>([]);
  const [serverPrice, setServerPrice] = useState<any>(null);
  const [uploading, setUploading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<null | { billing: string; status: string }>(null);
  const keyRef = useRef(newIdempotencyKey());
  const fileRef = useRef<HTMLInputElement>(null);

  // Telegram registration (phone verified by the bot) is required on every platform;
  // a Google session or an unregistered Mini App visitor sees the registration prompt.
  const canUse = Boolean(user);
  const telegramReady = Boolean(user?.telegram_verified);
  // A visitor who is not signed in can fill the form; «submit» then asks to sign in
  // (Telegram or Google + Telegram phone) and the typed data waits in this tab.
  const [needAuth, setNeedAuth] = useState(false);
  const DRAFT_KEY = "angren_listing_draft_v2";

  useEffect(() => {
    if (isEdit || typeof window === "undefined") return;
    try {
      const raw = sessionStorage.getItem(DRAFT_KEY);
      if (!raw) return;
      const d = JSON.parse(raw);
      if (d.dealType) setDealType(d.dealType);
      if (d.propertyType) setPropertyType(d.propertyType);
      if (d.location) setLocation(d.location);
      if (d.rooms) setRooms(d.rooms);
      if (d.area) setArea(d.area);
      if (d.price) setPrice(d.price);
      if (d.currency) setCurrency(d.currency);
      if (d.description) setDescription(d.description);
      if (d.name) setName(d.name);
      if (d.phone) setPhone(d.phone);
      if (d.channel) setChannel(d.channel);
      if (Array.isArray(d.stickers)) setStickers(d.stickers);
    } catch {}
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Signed in (and the phone confirmed) while the prompt was open: back to the filled form.
  useEffect(() => {
    if (needAuth && canUse && telegramReady) setNeedAuth(false);
  }, [needAuth, canUse, telegramReady]);

  function saveDraft() {
    try {
      sessionStorage.setItem(DRAFT_KEY, JSON.stringify({ dealType, propertyType, location, rooms, area, price, currency, description, name, phone, channel, stickers }));
    } catch {}
  }

  useEffect(() => {
    if (user?.full_name && !name) setName(user.full_name);
    if (user?.phone && phone.trim() === "+998") setPhone(user.phone);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user]);

  // Sticker catalog and switches (set by the admin, one API for every platform).
  useEffect(() => {
    if (isEdit) return;
    fetch("/api/monetization/config", { cache: "no-store" })
      .then((r) => r.json())
      .then((c) => {
        const simple = c?.pricing_model === "simple" && c?.catalog;
        setPricingModel(simple ? "simple" : "unavailable");
        if (simple) setCatalog(c.catalog);
        setPaymentsAvailable(Boolean(c?.payments_available));
        setPromoEnabled(Boolean(c?.promo_codes_enabled));
      })
      .catch(() => setPricingModel("unavailable"));
  }, [isEdit]);

  // The server prices the selection (free listing, base, stickers, promo code, total).
  useEffect(() => {
    if (!canUse || !telegramReady || isEdit || pricingModel !== "simple") return;
    const handle = setTimeout(async () => {
      const r = await monApi("/api/monetization/terms", {
        method: "POST",
        body: JSON.stringify({ contact_phone: phone, sticker_codes: stickers, promo_code: promo || undefined }),
      }, locale);
      if (r.ok && r.data?.price) {
        setServerPrice(r.data.price);
        setTermsError(null);
      } else {
        setServerPrice(null);
        setTermsError(r.message || null);
      }
    }, 300);
    return () => clearTimeout(handle);
  }, [phone, stickers, promo, canUse, telegramReady, isEdit, locale, pricingModel]);

  const isSimple = pricingModel === "simple";
  // Instant display while the server confirms: server base price + catalog sticker prices.
  const subtotal = useMemo(() => {
    if (!isSimple || !serverPrice || !catalog) return null;
    return stickers.reduce((sum, code) => sum + (catalog.stickers.find((s) => s.code === code)?.price_uzs ?? 0), Number(serverPrice.base_uzs) || 0);
  }, [isSimple, serverPrice, catalog, stickers]);
  const promoApplied = Boolean(serverPrice?.promo && !serverPrice?.promo_error);
  const discount = promoApplied ? Number(serverPrice?.discount_uzs) || 0 : 0;
  const simpleTotal = subtotal === null ? null : Math.max(0, subtotal - discount);
  const serverSubtotal = serverPrice ? Number(serverPrice.subtotal_uzs ?? serverPrice.total_uzs) : null;
  const simpleConfirmed = isSimple && serverPrice && subtotal !== null && serverSubtotal === subtotal && Number(serverPrice.total_uzs) === simpleTotal;
  const simpleNeedsPayment = isSimple && simpleTotal !== null && simpleTotal > 0;

  const promoErrorText = useMemo(() => {
    const code = serverPrice?.promo_error;
    if (!code || !promo) return null;
    const map: Record<string, [string, string]> = {
      invalid: ["Promokod topilmadi yoki faol emas", "Промокод не найден или неактивен"],
      expired: ["Promokod muddati tugagan", "Срок промокода истёк"],
      not_started: ["Promokod hali amal qilmaydi", "Промокод ещё не действует"],
      not_applicable: ["Promokod tanlangan xizmatlarga amal qilmaydi", "Промокод не подходит к выбранным услугам"],
      min_order: ["Buyurtma summasi promokod uchun yetarli emas", "Сумма заказа недостаточна для промокода"],
      limit_reached: ["Promokod limiti tugagan", "Лимит промокода исчерпан"],
      already_used: ["Siz bu promokodni ishlatgansiz", "Вы уже использовали этот промокод"],
    };
    const m = map[code];
    return m ? t(m[0], m[1]) : code;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [serverPrice, promo, locale]);

  async function onFiles(files: FileList | null) {
    if (!files || !files.length) return;
    setError(null);
    setUploading(true);
    try {
      for (const file of Array.from(files).slice(0, 10 - photos.length)) {
        const fd = new FormData();
        fd.append("file", file);
        const r = await monApi("/api/listings/uploads", { method: "POST", body: fd }, locale);
        if (!r.ok) {
          setError(r.message || t("Rasmni yuklab bo‘lmadi", "Не удалось загрузить фото"));
          break;
        }
        setPhotos((prev) => [...prev, { path: r.data.path, preview: r.data.preview_url }]);
      }
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    if (location.trim().length < 2) return setError(t("Manzilni kiriting", "Укажите адрес"));
    if (description.trim().length < 3) return setError(t("Obyekt haqida yozing", "Опишите объект"));
    if (name.trim().length < 2) return setError(t("Ismingizni kiriting", "Укажите имя"));
    if (!isEdit && (!canUse || !telegramReady)) {
      saveDraft();
      setNeedAuth(true);
      return;
    }
    setSubmitting(true);
    const body = {
      deal_type: dealType,
      property_type: propertyType,
      location,
      rooms: propertyType === "land" ? undefined : rooms,
      area: area || undefined,
      price: price || undefined,
      currency,
      description,
      contact_name: name,
      contact_phone: phone,
      preferred_channel: channel,
      photos: photos.map((ph) => ph.path),
      idempotency_key: keyRef.current,
      // Only sticker CODES and the promo code are sent; the server computes every amount.
      sticker_codes: stickers,
      promo_code: promoApplied ? promo : undefined,
    };
    const r = isEdit
      ? await monApi(`/api/listings/submissions/${initial!.id}`, { method: "PATCH", body: JSON.stringify(body) }, locale)
      : await monApi("/api/listings/submissions", { method: "POST", body: JSON.stringify(body) }, locale);
    setSubmitting(false);
    if (!r.ok) return setError(r.message || null);
    try {
      sessionStorage.removeItem(DRAFT_KEY);
    } catch {}
    if (!isEdit && r.data.checkout?.redirect_url) {
      window.location.href = r.data.checkout.redirect_url;
      return;
    }
    setDone({ billing: isEdit ? "edit" : r.data.submission?.billing, status: isEdit ? r.data.status : r.data.submission?.moderation_status });
  }

  if (done) {
    return (
      <div className="py-8 text-center space-y-3">
        <CheckCircle2 className="h-12 w-12 text-[#167d4f] mx-auto" />
        <h3 className="text-lg font-black text-slate-900">
          {done.billing === "edit"
            ? t("Tuzatilgan ariza qayta yuborildi", "Исправленная заявка отправлена")
            : done.status === "AWAITING_PAYMENT"
              ? t("Ariza saqlandi — to‘lovni “Mening e’lonlarim”da qiling", "Заявка сохранена — оплатите в «Мои объявления»")
              : t("Arizangiz moderatsiyaga yuborildi", "Заявка отправлена на модерацию")}
        </h3>
        <p className="text-xs text-slate-500 max-w-sm mx-auto">
          {t(
            "E’lon darhol saytga chiqmaydi: admin ma’lumotlarni tekshirib, tasdiqlagandan keyin chop etiladi.",
            "Объявление не публикуется сразу: администратор проверит данные и опубликует после одобрения."
          )}
        </p>
        <Link href="/kabinet" onClick={onDone} className="inline-flex px-4 py-2.5 rounded-2xl bg-[#167d4f] text-white text-xs font-bold">
          {t("Mening e’lonlarim", "Мои объявления")}
        </Link>
      </div>
    );
  }

  if (authLoading && !user) {
    return (
      <div className="flex justify-center py-10">
        <Loader2 className="h-6 w-6 animate-spin text-[#167d4f]" />
      </div>
    );
  }

  if (needAuth || (isEdit && (!canUse || !telegramReady))) {
    return (
      <div className="space-y-2">
        <TelegramRequiredPrompt locale={locale} />
        {!isEdit && (
          <button type="button" onClick={() => setNeedAuth(false)} className="mx-auto block text-xs font-bold text-[#167d4f]">
            ← {t("Formaga qaytish (kiritilganlar saqlangan)", "Вернуться к форме (данные сохранены)")}
          </button>
        )}
      </div>
    );
  }

  if (!isEdit && pricingModel === "unavailable") {
    return (
      <div className="py-8 text-center space-y-2">
        <AlertCircle className="h-8 w-8 text-amber-500 mx-auto" />
        <p className="text-sm font-bold text-slate-800">{t("E’lon qabul qilish vaqtincha to‘xtatilgan", "Приём объявлений временно приостановлен")}</p>
        <p className="text-xs text-slate-500">{t("Birozdan keyin qayta urinib ko‘ring.", "Попробуйте немного позже.")}</p>
      </div>
    );
  }

  const input = "w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#167d4f]/30";
  const label = "block text-[11px] font-bold text-slate-600 mb-1";

  return (
    <form onSubmit={submit} className="space-y-3.5" data-testid="monetized-listing-form">
      {isEdit && initial?.admin_note && (
        <div className="rounded-2xl border border-orange-200 bg-orange-50 p-3 text-xs text-orange-800">
          <b>{t("Admin izohi:", "Комментарий администратора:")}</b> {initial.admin_note}
        </div>
      )}
      <div className="grid grid-cols-2 gap-2">
        {(["sale", "rent"] as const).map((d) => (
          <button key={d} type="button" onClick={() => setDealType(d)}
            className={`rounded-xl py-2 text-xs font-bold border ${dealType === d ? "bg-[#167d4f] text-white border-[#167d4f]" : "bg-white text-slate-600 border-slate-200"}`}>
            {d === "sale" ? t("Sotuv", "Продажа") : t("Ijara", "Аренда")}
          </button>
        ))}
      </div>
      <div>
        <span className={label}>{t("Obyekt turi", "Тип объекта")}</span>
        <div className="grid grid-cols-5 gap-1.5">
          {Object.entries(PROPERTY_TYPE_LABELS).map(([k, v]) => (
            <button key={k} type="button" onClick={() => setPropertyType(k)}
              className={`rounded-xl py-2 text-[11px] font-bold border ${propertyType === k ? "bg-[#eaf5f0] text-[#167d4f] border-[#167d4f]" : "bg-white text-slate-600 border-slate-200"}`}>
              {v[locale]}
            </button>
          ))}
        </div>
      </div>
      <div>
        <label className={label}>{t("Manzil *", "Адрес *")}</label>
        <input className={input} value={location} onChange={(e) => setLocation(e.target.value)} placeholder={t("Masalan: 5/2 dahasi, 14-uy", "Например: 5/2 мкр, дом 14")} />
      </div>
      <div className="grid grid-cols-3 gap-2">
        {propertyType !== "land" && (
          <div>
            <label className={label}>{t("Xonalar", "Комнат")}</label>
            <input className={input} type="number" min={0} value={rooms} onChange={(e) => setRooms(e.target.value)} />
          </div>
        )}
        <div>
          <label className={label}>{t("Maydon (m²)", "Площадь (м²)")}</label>
          <input className={input} type="number" min={1} value={area} onChange={(e) => setArea(e.target.value)} />
        </div>
        <div>
          <label className={label}>{t("Narx", "Цена")} ({currency})</label>
          <div className="flex gap-1">
            <input className={input} type="number" min={1} value={price} onChange={(e) => setPrice(e.target.value)} />
            <button type="button" onClick={() => setCurrency(currency === "USD" ? "UZS" : "USD")} className="px-2 rounded-xl border border-slate-200 text-[11px] font-bold">
              {currency}
            </button>
          </div>
        </div>
      </div>
      <div>
        <label className={label}>{t("Obyekt haqida *", "Описание *")}</label>
        <textarea className={input} rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
      </div>

      <div>
        <span className={label}>{t("Rasmlar (10 tagacha)", "Фото (до 10)")}</span>
        <div className="flex flex-wrap gap-2">
          {photos.map((ph) => (
            <div key={ph.path} className="relative h-16 w-16 rounded-xl overflow-hidden border border-slate-200 bg-slate-100">
              {ph.preview ? <img src={ph.preview} alt="" className="h-full w-full object-cover" /> : <div className="h-full w-full flex items-center justify-center text-[10px] text-slate-400">✓</div>}
              <button type="button" onClick={() => setPhotos((prev) => prev.filter((x) => x.path !== ph.path))}
                className="absolute top-0.5 right-0.5 h-5 w-5 rounded-full bg-black/60 text-white flex items-center justify-center" aria-label="remove">
                <X className="h-3 w-3" />
              </button>
            </div>
          ))}
          {photos.length < 10 && (
            <button type="button" onClick={() => fileRef.current?.click()} disabled={uploading || !telegramReady}
              title={telegramReady ? undefined : t("Rasm qo‘shish uchun avval kiring", "Чтобы добавить фото, сначала войдите")}
              className="h-16 w-16 rounded-xl border-2 border-dashed border-slate-300 text-slate-400 flex items-center justify-center">
              {uploading ? <Loader2 className="h-5 w-5 animate-spin" /> : <ImagePlus className="h-5 w-5" />}
            </button>
          )}
          <input ref={fileRef} type="file" accept="image/jpeg,image/png,image/webp" multiple hidden onChange={(e) => onFiles(e.target.files)} />
        </div>
        <p className="text-[10px] text-slate-400 mt-1">
          {telegramReady
            ? t("Rasmlar faqat admin tekshirgandan keyin saytga chiqadi.", "Фото попадут на сайт только после проверки администратором.")
            : t("Rasmlarni kirgandan keyin qo‘shasiz.", "Фото можно добавить после входа.")}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className={label}>{t("Ismingiz *", "Ваше имя *")}</label>
          <input className={input} value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div>
          <label className={label}>{t("Telefon *", "Телефон *")}</label>
          <input className={input} value={phone} onChange={(e) => setPhone(e.target.value)} disabled={isEdit} />
        </div>
      </div>
      <div className="grid grid-cols-2 gap-2">
        {(["phone", "telegram"] as const).map((c) => (
          <button key={c} type="button" onClick={() => setChannel(c)}
            className={`rounded-xl py-2 text-xs font-bold border ${channel === c ? "bg-[#eaf5f0] text-[#167d4f] border-[#167d4f]" : "bg-white text-slate-600 border-slate-200"}`}>
            {c === "phone" ? t("Qo‘ng‘iroq", "Звонок") : "Telegram"}
          </button>
        ))}
      </div>

      {!isEdit && isSimple && catalog && (
        <div className="rounded-2xl border border-slate-200 bg-slate-50 p-3.5 space-y-3" data-testid="simple-pricing">
          {termsError && <p className="text-xs text-rose-600">{termsError}</p>}
          <div className="rounded-2xl bg-gradient-to-br from-[#1b8d5a] to-[#0f5a39] p-4 text-white shadow-md" data-testid="listing-price-hero">
            <p className="text-[11px] font-bold uppercase tracking-wide text-white/70">{t("E’lon joylashtirish narxi", "Стоимость размещения объявления")}</p>
            {serverPrice ? (
              <>
                <p className="mt-1 text-3xl font-black tabular-nums" data-testid="base-price">
                  {serverPrice.free_first ? t("Bepul", "Бесплатно") : formatSum(Number(serverPrice.base_uzs) || 0, locale)}
                </p>
                {serverPrice.free_first && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs font-bold text-white/90" data-testid="free-first-banner">
                    <Gift className="h-4 w-4 shrink-0" />
                    {t("Sizning 1 martalik bepul e’loningiz", "Ваше единственное бесплатное объявление")}
                  </p>
                )}
              </>
            ) : telegramReady ? (
              <p className="mt-2 flex items-center gap-2 text-sm font-bold text-white/90"><Loader2 className="h-4 w-4 animate-spin" />{t("Hisoblanmoqda…", "Считаем…")}</p>
            ) : (
              <>
                <p className="mt-1 text-3xl font-black tabular-nums">{formatSum(Number(catalog.next_listing?.price_uzs) || 0, locale)}</p>
                {catalog.first_listing?.active && (
                  <p className="mt-1 flex items-center gap-1.5 text-xs font-bold text-white/90">
                    <Gift className="h-4 w-4 shrink-0" />
                    {t("Birinchi e’lon — bepul (har bir profil uchun 1 marta)", "Первое объявление — бесплатно (1 раз на профиль)")}
                  </p>
                )}
              </>
            )}
          </div>
          {catalog.stickers.length > 0 && (
            <div className="space-y-1.5">
              <span className={label}>{t("Stikerlar (ixtiyoriy, bir nechtasini tanlash mumkin)", "Стикеры (необязательно, можно несколько)")}</span>
              <div className="grid grid-cols-2 gap-2" data-testid="sticker-options">
                {catalog.stickers.map((s) => {
                  const on = stickers.includes(s.code);
                  return (
                    <button key={s.code} type="button" aria-pressed={on} data-testid={`sticker-${s.code}`}
                      onClick={() => setStickers((prev) => (on ? prev.filter((c) => c !== s.code) : [...prev, s.code]))}
                      className={`rounded-2xl border-2 p-2.5 text-left transition ${on ? "border-[#167d4f] bg-[#eaf5f0]" : "border-slate-200 bg-white"}`}>
                      <span className="flex items-center gap-2">
                        <span className={`h-4 w-4 rounded border flex items-center justify-center ${on ? "bg-[#167d4f] border-[#167d4f] text-white" : "border-slate-300"}`}>
                          {on && <CheckCircle2 className="h-3 w-3" />}
                        </span>
                        <span className="text-xs font-black text-slate-900">{locale === "uz" ? s.label_uz : s.label_ru}</span>
                      </span>
                      <span className="block text-xs font-bold text-[#167d4f] mt-1">{formatSum(s.price_uzs, locale)}</span>
                      {(locale === "uz" ? s.description_uz : s.description_ru) && (
                        <span className="block text-[10px] text-slate-500">{locale === "uz" ? s.description_uz : s.description_ru}</span>
                      )}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
          {promoEnabled && subtotal !== null && subtotal > 0 && (
            <div className="space-y-1.5" data-testid="promo-block">
              <span className={label}>{t("Promokod (ixtiyoriy)", "Промокод (необязательно)")}</span>
              <div className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <Tag className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                  <input
                    data-testid="promo-input"
                    className={`${input} pl-9 font-mono uppercase`}
                    value={promoInput}
                    maxLength={32}
                    autoComplete="off"
                    onChange={(e) => setPromoInput(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") {
                        e.preventDefault();
                        setPromo(promoInput.trim());
                      }
                    }}
                    placeholder="PROMO2026"
                  />
                </div>
                {promo && promo === promoInput.trim() ? (
                  <button type="button" onClick={() => { setPromo(""); setPromoInput(""); }} className="shrink-0 rounded-xl border border-slate-200 bg-white px-3 text-xs font-bold text-slate-600">
                    {t("Olib tashlash", "Убрать")}
                  </button>
                ) : (
                  <button type="button" disabled={promoInput.trim().length < 3} onClick={() => setPromo(promoInput.trim())} className="shrink-0 rounded-xl bg-slate-900 px-3 text-xs font-bold text-white disabled:opacity-40" data-testid="promo-apply">
                    {t("Qo‘llash", "Применить")}
                  </button>
                )}
              </div>
              {promoErrorText && <p className="text-[11px] font-semibold text-rose-600" data-testid="promo-error">{promoErrorText}</p>}
            </div>
          )}
          {promoApplied && discount > 0 && subtotal !== null && (
            <div className="space-y-1 border-t border-slate-200 pt-2 text-xs">
              <div className="flex items-center justify-between text-slate-600">
                <span>{t("Oraliq summa", "Сумма")}</span>
                <span>{formatSum(subtotal, locale)}</span>
              </div>
              <div className="flex items-center justify-between font-bold text-emerald-700" data-testid="promo-discount">
                <span>{t("Promokod", "Промокод")} {serverPrice?.promo?.code}</span>
                <span>−{formatSum(discount, locale)}</span>
              </div>
            </div>
          )}
          {simpleTotal !== null && (
            <div className="flex items-center justify-between border-t border-slate-200 pt-2.5">
              <span className="text-sm font-black text-slate-900">{t("Jami", "Итого")}</span>
              <b className="text-xl font-black tabular-nums text-[#167d4f]" data-testid="total-amount">{formatSum(simpleTotal, locale)}</b>
            </div>
          )}
          {simpleNeedsPayment ? (
            <p className="text-[11px] text-slate-500 flex items-start gap-1.5">
              <CreditCard className="h-3.5 w-3.5 shrink-0" />
              {paymentsAvailable
                ? t("Kartadan kartaga to‘lov: chekni yuklaysiz, admin tekshiradi. To‘lovdan keyin ham e’lon admin tekshiruvidan o‘tadi.",
                    "Оплата переводом на карту: загружаете чек, администратор проверяет. После оплаты объявление тоже проходит проверку.")
                : t("To‘lov rekvizitlari hozircha mavjud emas — pullik e’lon yoki stiker qabul qilinmaydi.",
                    "Реквизиты для оплаты сейчас недоступны — платное объявление или стикеры не принимаются.")}
            </p>
          ) : (
            simpleTotal === 0 && (
              <p className="text-[11px] text-slate-500">{t("To‘lov talab qilinmaydi. Ariza moderatsiyaga yuboriladi.", "Оплата не нужна. Заявка уйдёт на модерацию.")}</p>
            )
          )}
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-xl bg-rose-50 border border-rose-200 p-2.5 text-xs text-rose-700">
          <AlertCircle className="h-4 w-4 shrink-0" />
          {error}
        </div>
      )}
      <button type="submit"
        disabled={
          submitting || uploading ||
          (!isEdit && telegramReady && isSimple && (!simpleConfirmed || (simpleNeedsPayment && !paymentsAvailable))) ||
          (!isEdit && pricingModel !== "simple")
        }
        data-testid="listing-submit"
        className="w-full rounded-2xl bg-[#167d4f] py-3 text-sm font-black text-white disabled:opacity-50 flex items-center justify-center gap-2">
        {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
        {isEdit
          ? t("Tuzatilgan arizani yuborish", "Отправить исправленную заявку")
          : `${t("E’lon qoldirish", "Оставить объявление")}${simpleNeedsPayment && simpleTotal ? ` · ${formatSum(simpleTotal, locale)}` : ""}`}
      </button>
    </form>
  );
}
