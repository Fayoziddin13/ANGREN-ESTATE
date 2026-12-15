import { NextResponse } from "next/server";

/**
 * Business errors of the monetization module. SQL functions raise them as
 * "MON:<code>"; the server maps them to an HTTP status and a message in both
 * site languages, so the UI can show them as they are.
 */
const MESSAGES: Record<string, { uz: string; ru: string; status: number }> = {
  monetization_disabled: { status: 409, uz: "Pullik xizmatlar hozircha o‘chirilgan", ru: "Платные услуги сейчас отключены" },
  account_blocked: { status: 403, uz: "Hisobingiz bloklangan", ru: "Ваш аккаунт заблокирован" },
  account_not_found: { status: 404, uz: "Hisob topilmadi", ru: "Аккаунт не найден" },
  registration_required: {
    status: 401,
    uz: "Davom etish uchun Google yoki Telegram orqali kiring",
    ru: "Войдите через Google или Telegram, чтобы продолжить",
  },
  telegram_registration_required: {
    status: 403,
    uz: "E’lon joylashtirish va to‘lovlar uchun Telegram botda telefon raqamingizni tasdiqlang",
    ru: "Для подачи объявления и оплаты подтвердите номер телефона в Telegram-боте",
  },
  forbidden_submission: { status: 403, uz: "Bu ariza sizga tegishli emas", ru: "Эта заявка вам не принадлежит" },
  forbidden_property: { status: 403, uz: "Bu e’lon sizga tegishli emas", ru: "Это объявление вам не принадлежит" },
  free_standard_only_initial: {
    status: 400,
    uz: "Bepul imkoniyat faqat birinchi Standart e’lon uchun",
    ru: "Бесплатное размещение доступно только для первого стандартного объявления",
  },
  free_listing_already_used: {
    status: 409,
    uz: "1 martalik bepul Standart e’lon huquqi allaqachon ishlatilgan",
    ru: "Право на бесплатное стандартное объявление уже использовано",
  },
  free_claim_conflict: { status: 409, uz: "Bepul kvota band qilingan", ru: "Бесплатная квота уже зарезервирована" },
  promo_invalid: { status: 400, uz: "Promokod topilmadi yoki faol emas", ru: "Промокод не найден или неактивен" },
  promo_expired: { status: 400, uz: "Promokod muddati tugagan", ru: "Срок действия промокода истёк" },
  promo_min_order: { status: 400, uz: "Buyurtma summasi promokod minimal talabidan kam", ru: "Сумма заказа ниже минимума для промокода" },
  promo_limit_reached: { status: 409, uz: "Promokod limiti tugagan", ru: "Лимит промокода исчерпан" },
  promo_already_used: { status: 409, uz: "Bu promokodni avval ishlatgansiz", ru: "Вы уже использовали этот промокод" },
  promo_not_applicable: { status: 400, uz: "Promokod tanlangan xizmatlarga amal qilmaydi", ru: "Промокод не применяется к выбранным услугам" },
  promo_not_started: { status: 400, uz: "Promokod hali amal qilmaydi", ru: "Промокод ещё не действует" },
  promo_code_taken: { status: 409, uz: "Bunday promokod allaqachon mavjud", ru: "Такой промокод уже существует" },
  pricing_unavailable: {
    status: 503,
    uz: "E’lon berish narxlari hozircha sozlanmagan. Birozdan keyin urinib ko‘ring",
    ru: "Цены размещения сейчас не настроены. Попробуйте позже",
  },
  legacy_pricing_removed: {
    status: 410,
    uz: "Standart / Premium tariflari olib tashlangan: narxlar «Монетизация → Тўлов» bo‘limida",
    ru: "Тарифы Стандарт / Премиум удалены: цены — в разделе «Монетизация → Тўлов»",
  },
  sticker_in_use: {
    status: 409,
    uz: "Bu stiker buyurtmalarda ishlatilgan — tarix saqlanishi uchun uni o‘chirib bo‘lmaydi. Uni nofaol qiling.",
    ru: "Этот стикер уже использовался в заказах — чтобы сохранить историю, его нельзя удалить. Сделайте его неактивным.",
  },
  submission_published: {
    status: 409,
    uz: "Ariza tasdiqlangan va obyekt yaratilgan — «Obyektlar» bo‘limida obyektni o‘chiring.",
    ru: "Заявка одобрена и объект создан — удалите объект в разделе «Объекты».",
  },
  submission_has_payments: {
    status: 409,
    uz: "Arizada to‘lov, chek, promokod yoki stiker bor — to‘lov tarixi saqlanishi uchun uni o‘chirib bo‘lmaydi. Uni rad eting.",
    ru: "По заявке есть оплата, чек, промокод или стикер — чтобы сохранить историю платежей, её нельзя удалить. Отклоните её.",
  },
  check_undecided: {
    status: 409,
    uz: "Bu chek bo‘yicha hali qaror qilinmagan — avval tasdiqlang yoki rad eting.",
    ru: "По этому чеку ещё нет решения — сначала подтвердите или отклоните его.",
  },
  check_refund_open: {
    status: 409,
    uz: "Bu to‘lov bo‘yicha pul qaytarish yakunlanmagan — avval uni yakunlang.",
    ru: "По этой оплате не завершён возврат денег — сначала завершите его.",
  },
  delete_unavailable: {
    status: 503,
    uz: "O‘chirish uchun ma’lumotlar bazasi hali yangilanmagan",
    ru: "Для удаления база данных ещё не обновлена",
  },
  referral_link_in_use: {
    status: 409,
    uz: "Bu havola orqali ro‘yxatdan o‘tganlar bor — tarix va to‘lovlar saqlanishi uchun uni o‘chirib bo‘lmaydi. Havolani to‘xtatib qo‘ying.",
    ru: "По этой ссылке уже есть регистрации — чтобы сохранить историю и выплаты, её нельзя удалить. Остановите ссылку.",
  },
  referrals_unavailable: { status: 503, uz: "Taklif dasturi hozircha mavjud emas", ru: "Реферальная программа сейчас недоступна" },
  price_drop_requires_existing_property: {
    status: 400,
    uz: "«Narxi tushirildi» faqat chop etilgan e’lon narxini pasaytirganda ishlaydi",
    ru: "Статус «Цена снижена» доступен только при снижении цены опубликованного объявления",
  },
  CURRENCY_MATCH_ERR: {
    status: 400,
    uz: "Narx pasayishi e’lonning asl valyutasida bo‘lishi shart",
    ru: "Снижение цены должно быть в исходной валюте объявления",
  },
  PRICE_NOT_LOWER: {
    status: 400,
    uz: "Yangi narx avvalgi narxdan past bo‘lishi shart",
    ru: "Новая цена должна быть ниже предыдущей",
  },
  SUSPICIOUS_FAKE_PRICE_DROP: {
    status: 400,
    uz: "14 kun ichidagi eng past narxdan ham pastroq narx kiriting",
    ru: "Укажите цену ниже минимальной цены за последние 14 дней",
  },
  addons_required: { status: 400, uz: "Kamida bitta stiker tanlang", ru: "Выберите хотя бы один стикер" },
  invalid_order_kind: { status: 400, uz: "Noto‘g‘ri buyurtma turi", ru: "Неверный тип заказа" },
  invalid_sticker_type: { status: 400, uz: "Noto‘g‘ri stiker turi", ru: "Неверный тип стикера" },
  duplicate_sticker: { status: 400, uz: "Bir xil stiker buyurtmada takrorlanmasin", ru: "Один и тот же стикер не должен повторяться в заказе" },
  submission_required: { status: 400, uz: "Ariza identifikatori ko‘rsatilishi shart", ru: "Необходимо указать заявку" },
  invalid_duration_days: { status: 400, uz: "Faqat 3, 7 yoki 30 kun tanlash mumkin", ru: "Можно выбрать только 3, 7 или 30 дней" },
  missing_listing_plan: { status: 409, uz: "E’lon tarifi narxi topilmadi", ru: "Тариф объявления не найден" },
  missing_sticker_daily_plan: { status: 409, uz: "Stiker narxi topilmadi", ru: "Цена стикера не найдена" },
  no_price: { status: 409, uz: "Bu xizmat uchun narx hali belgilanmagan", ru: "Цена для этой услуги ещё не установлена" },
  not_found: { status: 404, uz: "Topilmadi", ru: "Не найдено" },
  not_awaiting_payment: { status: 409, uz: "Bu ariza to‘lov kutmayapti", ru: "Эта заявка не ожидает оплаты" },
  invalid_state: { status: 409, uz: "Bu amal hozirgi holatda mumkin emas", ru: "Это действие недоступно в текущем статусе" },
  reason_required: { status: 400, uz: "Sababini yozing", ru: "Укажите причину" },
  revision_limit: {
    status: 409,
    uz: "Tuzatish urinishlari tugadi: arizani tasdiqlang yoki rad eting",
    ru: "Лимит исправлений исчерпан: одобрите или отклоните заявку",
  },
  property_required: { status: 400, uz: "Obyekt yaratilmadi", ru: "Объект не создан" },
  order_not_paid: { status: 409, uz: "Buyurtma to‘lanmagan", ru: "Заказ не оплачен" },
  invalid_transition: { status: 409, uz: "Qaytarish holatini bunday o‘zgartirib bo‘lmaydi", ru: "Недопустимое изменение статуса возврата" },
  reference_required: { status: 400, uz: "To‘lov tizimidagi qaytarish raqamini kiriting", ru: "Укажите номер возврата в платёжной системе" },
  invalid_status: { status: 400, uz: "Noto‘g‘ri holat", ru: "Неверный статус" },
  invalid_action: { status: 400, uz: "Noto‘g‘ri amal", ru: "Неверное действие" },
  not_owner: { status: 403, uz: "Bu e'lon sizga tegishli emas", ru: "Это объявление вам не принадлежит" },
  not_published: { status: 409, uz: "Stiker faqat chop etilgan e'longa olinadi", ru: "Стикер можно купить только для опубликованного объявления" },
  already_pending: {
    status: 409,
    uz: "Bu stiker uchun ko‘rib chiqilayotgan so‘rov bor",
    ru: "Для этого стикера уже есть запрос на рассмотрении",
  },
  property_missing: { status: 409, uz: "Obyekt o‘chirilgan", ru: "Объект удалён" },
  validation: { status: 400, uz: "Ma’lumotlar noto‘g‘ri to‘ldirilgan", ru: "Данные заполнены неверно" },
  upload_failed: { status: 400, uz: "Rasmni yuklab bo‘lmadi", ru: "Не удалось загрузить фото" },
  payment_unavailable: {
    status: 503,
    uz: "To‘lov tizimi hali ulanmagan",
    ru: "Платёжная система ещё не подключена",
  },
  payments_closed: { status: 409, uz: "Kartaga to‘lov qabul qilish hozircha o‘chirilgan", ru: "Приём оплаты на карту сейчас отключён" },
  receipt_reused: { status: 409, uz: "Bu chek avval ishlatilgan — boshqa chek yuboring", ru: "Этот чек уже использован — отправьте другой" },
  receipt_under_review: { status: 409, uz: "Chek yuborilgan, admin tekshirmoqda", ru: "Чек отправлен, администратор проверяет" },
  payment_under_review: {
    status: 409,
    uz: "Chekingiz tekshirilmoqda — admin qaror qilgach bekor qilish mumkin",
    ru: "Ваш чек проверяется — отменить можно после решения администратора",
  },
  order_expired: { status: 409, uz: "Buyurtma muddati tugagan — qaytadan to‘lovni boshlang", ru: "Срок заказа истёк — начните оплату заново" },
  order_closed: { status: 409, uz: "Buyurtma yopilgan", ru: "Заказ закрыт" },
  already_paid: { status: 409, uz: "Bu buyurtma allaqachon to‘langan", ru: "Этот заказ уже оплачен" },
  nothing_to_review: { status: 409, uz: "Tekshirish uchun chek yo‘q", ru: "Нет чека для проверки" },
  invalid_receipt: { status: 400, uz: "Chek fayli noto‘g‘ri", ru: "Неверный файл чека" },
  invalid_card: { status: 400, uz: "Karta raqami 16 ta raqam bo‘lsin", ru: "Номер карты должен содержать 16 цифр" },
  invalid_holder: { status: 400, uz: "Karta egasining ismini yozing", ru: "Укажите имя владельца карты" },
  invalid_tier: { status: 400, uz: "Tarif noto‘g‘ri", ru: "Неверный тариф" },
  snapshot_immutable: {
    status: 409,
    uz: "Buyurtma narxi va rekvizitlarini o‘zgartirib bo‘lmaydi",
    ru: "Цену и реквизиты заказа изменить нельзя",
  },
  pricing_model_changed: {
    status: 410,
    uz: "Stikerlar endi e’lon berish formasida tanlanadi",
    ru: "Стикеры теперь выбираются в форме подачи объявления",
  },
  phase2_required: {
    status: 503,
    uz: "Bu yangi funksiya uchun ma’lumotlar bazasi migratsiyasi hali qo‘llanmagan",
    ru: "Для этой новой функции ещё не применена миграция базы данных",
  },
  actor_required: { status: 401, uz: "Admin sifatida kiring", ru: "Войдите как администратор" },
  rate_limited: { status: 429, uz: "Juda ko‘p urinish. Birozdan keyin qayta urinib ko‘ring", ru: "Слишком много попыток. Попробуйте позже" },
  internal: { status: 500, uz: "Server xatosi. Qayta urinib ko‘ring", ru: "Ошибка сервера. Попробуйте ещё раз" },
};

export class MonetizationError extends Error {
  readonly code: string;
  readonly status: number;
  readonly detail?: string;

  constructor(code: string, detail?: string) {
    const known = MESSAGES[code] || MESSAGES.internal;
    super(detail ? `${code}: ${detail}` : code);
    this.name = "MonetizationError";
    this.code = MESSAGES[code] ? code : "internal";
    this.status = known.status;
    this.detail = detail;
  }
}

/** Convert a Supabase/PostgREST error into a MonetizationError. */
export function fromDbError(error: { message?: string; code?: string } | null | undefined): MonetizationError {
  const message = error?.message || "";
  const match = message.match(/MON:([A-Za-z0-9_]+)/);
  if (match) return new MonetizationError(match[1]);
  console.error("[monetization] database error:", error?.code, message);
  return new MonetizationError("internal");
}

/** JSON error response for API routes. Unknown errors are logged and hidden. */
export function errorResponse(err: unknown): NextResponse {
  const e = err instanceof MonetizationError ? err : null;
  if (!e) console.error("[monetization] unexpected error:", err);
  const code = e?.code || "internal";
  const m = MESSAGES[code] || MESSAGES.internal;
  return NextResponse.json(
    { success: false, error: code, message: { uz: m.uz, ru: m.ru }, detail: e?.detail },
    { status: m.status }
  );
}
