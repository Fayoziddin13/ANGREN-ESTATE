/**
 * Texts and keyboards of the «📲 Telegram orqali ariza qoldirish» flow (Uzbek Latin, as the
 * rest of the bot, and Russian). Pure: no imports besides the shared core.
 */
import { MAX_INTAKE_MEDIA, type ImportPropertyType } from "./core";

export type Lang = "uz" | "ru";

/** callback_data of the new main-menu button (must stay ≤ 64 bytes). */
export const INTAKE_START_CALLBACK = "tg_ariza";
export const INTAKE_CALLBACK_PREFIX = "tgi:";

export function intakeButtonText(lang: Lang): string {
  return lang === "ru" ? "📲 Оставить заявку через Telegram" : "📲 Telegram orqali ariza qoldirish";
}

const L = (lang: Lang, uz: string, ru: string) => (lang === "ru" ? ru : uz);

export const TYPE_BUTTONS: Array<{ type: ImportPropertyType; uz: string; ru: string }> = [
  { type: "house_yard", uz: "🏡 Hovli uy", ru: "🏡 Дом" },
  { type: "apartment", uz: "🏢 Kvartira", ru: "🏢 Квартира" },
  { type: "land", uz: "🌱 Yer uchastkasi", ru: "🌱 Земельный участок" },
  { type: "commercial", uz: "🏪 Tijorat obyekti", ru: "🏪 Коммерческий объект" },
  { type: "new_build", uz: "🏗 Yangi qurilish", ru: "🏗 Новостройка" },
  { type: "other", uz: "🏬 Noturar obyekt", ru: "🏬 Нежилой объект" },
];

export const RENOVATION_BUTTONS = [
  { value: "none", uz: "Ta’mirsiz", ru: "Без ремонта" },
  { value: "cosmetic", uz: "O‘rta ta’mir", ru: "Средний ремонт" },
  { value: "euro", uz: "Yangi (yevro) ta’mir", ru: "Евроремонт" },
  { value: "designer", uz: "Dizaynerlik ta’miri", ru: "Дизайнерский ремонт" },
] as const;

type InlineButton = { text: string; callback_data: string };
type Markup = { inline_keyboard: InlineButton[][] } | Record<string, unknown>;

const cb = (action: string, value?: string) => `${INTAKE_CALLBACK_PREFIX}${action}${value !== undefined ? `:${value}` : ""}`;
const skipRow = (lang: Lang): InlineButton[] => [{ text: L(lang, "⏭ O‘tkazib yuborish", "⏭ Пропустить"), callback_data: cb("skip") }];
const cancelRow = (lang: Lang): InlineButton[] => [{ text: L(lang, "❌ Bekor qilish", "❌ Отмена"), callback_data: cb("cancel") }];

export const SKIP_TEXTS = ["⏭ O‘tkazib yuborish", "⏭ Пропустить", "o‘tkazib yuborish", "o'tkazib yuborish", "пропустить", "skip", "-"];

export function isSkipText(text: string): boolean {
  const t = text.trim().toLowerCase();
  return SKIP_TEXTS.some((s) => s.toLowerCase() === t);
}

export const T = {
  registrationNeeded: (lang: Lang) =>
    L(
      lang,
      "📲 Telegram orqali ariza qoldirish uchun avval ro‘yxatdan o‘ting.\n\nPastdagi «📱 Telefon raqamimni yuborish» tugmasini bosing — raqamingiz Telegram orqali tasdiqlanadi.",
      "📲 Чтобы оставить заявку через Telegram, сначала пройдите регистрацию.\n\nНажмите кнопку «📱 Отправить номер телефона» ниже — номер подтвердится через Telegram."
    ),
  contactKeyboard: (lang: Lang) => ({
    keyboard: [[{ text: L(lang, "📱 Telefon raqamimni yuborish", "📱 Отправить номер телефона"), request_contact: true }]],
    resize_keyboard: true,
    one_time_keyboard: true,
  }),
  blocked: (lang: Lang) =>
    L(lang, "🚫 Hisobingiz administrator tomonidan bloklangan. Ariza qoldirib bo‘lmaydi.", "🚫 Ваш аккаунт заблокирован администратором. Оставить заявку нельзя."),
  unavailable: (lang: Lang) =>
    L(
      lang,
      "⚠️ Bu xizmat vaqtincha ishlamayapti. Iltimos, «📝 Ariza qoldirish» tugmasidan foydalaning.",
      "⚠️ Сервис временно недоступен. Пожалуйста, воспользуйтесь кнопкой «📝 Оставить заявку»."
    ),
  rateLimited: (lang: Lang) =>
    L(lang, "⚠️ Bugun juda ko‘p ariza yuborildi. Ertaga qayta urinib ko‘ring.", "⚠️ Сегодня отправлено слишком много заявок. Попробуйте завтра."),
  expired: (lang: Lang) =>
    L(lang, "⌛ Ariza muddati tugagan. «📲 Telegram orqali ariza qoldirish» tugmasini qayta bosing.", "⌛ Срок заявки истёк. Нажмите «📲 Оставить заявку через Telegram» ещё раз."),
  cancelled: (lang: Lang) => L(lang, "❌ Ariza bekor qilindi.", "❌ Заявка отменена."),

  askType: (lang: Lang) => ({
    text: L(lang, "🏠 Nima sotmoqchisiz yoki ijaraga bermoqchisiz?", "🏠 Что вы хотите продать или сдать в аренду?"),
    markup: {
      inline_keyboard: [
        ...chunk(TYPE_BUTTONS.map((b) => ({ text: lang === "ru" ? b.ru : b.uz, callback_data: cb("type", b.type) })), 2),
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askDeal: (lang: Lang) => ({
    text: L(lang, "🏷 Sotasizmi yoki ijaraga berasizmi?", "🏷 Продаёте или сдаёте в аренду?"),
    markup: {
      inline_keyboard: [
        [
          { text: L(lang, "💰 Sotish", "💰 Продажа"), callback_data: cb("deal", "sale") },
          { text: L(lang, "🔑 Ijaraga berish", "🔑 Аренда"), callback_data: cb("deal", "rent") },
        ],
        cancelRow(lang),
      ],
    } as Markup,
  }),
  instagramHint: (lang: Lang) =>
    L(
      lang,
      "💡 E’loningiz Instagram’da bo‘lsa, Reels yoki post havolasini istalgan paytda shu yerga yuboring — ma’lumotlarni o‘zimiz tahlil qilamiz va savollarga javob berish shart bo‘lmaydi.\n\nYoki quyidagi savollarga javob bering.",
      "💡 Если объявление есть в Instagram, в любой момент пришлите сюда ссылку на Reels или пост — мы сами разберём данные, отвечать на вопросы не потребуется.\n\nИли ответьте на вопросы ниже."
    ),
  askPrice: (lang: Lang, rent: boolean) => ({
    text: rent
      ? L(lang, "💵 Oylik ijara narxini yozing (masalan: 300$ yoki 3 mln so‘m).", "💵 Укажите цену аренды в месяц (например: 300$ или 3 млн сум).")
      : L(lang, "💵 Narxini yozing (masalan: 55000$ yoki 650 mln so‘m).", "💵 Укажите цену (например: 55000$ или 650 млн сум)."),
    markup: { inline_keyboard: [skipRow(lang), cancelRow(lang)] } as Markup,
  }),
  askCurrency: (lang: Lang) => ({
    text: L(lang, "💱 Valyutani tanlang:", "💱 Выберите валюту:"),
    markup: {
      inline_keyboard: [
        [
          { text: "USD $", callback_data: cb("cur", "USD") },
          { text: L(lang, "UZS so‘m", "UZS сум"), callback_data: cb("cur", "UZS") },
        ],
      ],
    } as Markup,
  }),
  askRooms: (lang: Lang) => ({
    text: L(lang, "🚪 Xonalar soni nechta? (6 va undan ko‘p bo‘lsa, raqam bilan yozing)", "🚪 Сколько комнат? (если 6 и больше — напишите числом)"),
    markup: {
      inline_keyboard: [
        ["1", "2", "3", "4", "5"].map((n) => ({ text: n, callback_data: cb("rooms", n) })),
        skipRow(lang),
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askArea: (lang: Lang, type?: ImportPropertyType) => ({
    text:
      type === "land"
        ? L(lang, "📐 Yer maydoni necha sotix? (masalan: 6)", "📐 Площадь участка в сотках? (например: 6)")
        : type === "house_yard"
          ? L(lang, "📐 Uy maydoni (m²) va yer maydoni (sotix)? Masalan: 120 m², 6 sotix", "📐 Площадь дома (м²) и участка (сотки)? Например: 120 м², 6 соток")
          : L(lang, "📐 Umumiy maydoni necha m²? (masalan: 75)", "📐 Общая площадь в м²? (например: 75)"),
    markup: { inline_keyboard: [skipRow(lang), cancelRow(lang)] } as Markup,
  }),
  askFloor: (lang: Lang, type?: ImportPropertyType) => ({
    text:
      type === "house_yard"
        ? L(lang, "🏠 Uy necha qavatli? (masalan: 2)", "🏠 Сколько этажей в доме? (например: 2)")
        : L(lang, "🏢 Qavati va binoning qavatlar soni? Masalan: 4/9", "🏢 Этаж и этажность дома? Например: 4/9"),
    markup: { inline_keyboard: [skipRow(lang), cancelRow(lang)] } as Markup,
  }),
  askRenovation: (lang: Lang) => ({
    text: L(lang, "🛠 Ta’mir holati qanday?", "🛠 Какое состояние ремонта?"),
    markup: {
      inline_keyboard: [
        ...chunk(RENOVATION_BUTTONS.map((b) => ({ text: lang === "ru" ? b.ru : b.uz, callback_data: cb("ren", b.value) })), 2),
        skipRow(lang),
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askAddress: (lang: Lang) => ({
    text: L(lang, "📍 Manzilini yozing (mahalla / mavze, ko‘cha, mo‘ljal).", "📍 Напишите адрес (махалля / микрорайон, улица, ориентир)."),
    markup: { inline_keyboard: [cancelRow(lang)] } as Markup,
  }),
  askLocation: (lang: Lang) => ({
    text: L(
      lang,
      "🗺 Obyektning xaritadagi joylashuvini yuboring (📎 → «Joylashuv») yoki pastdagi tugmani bosing. Bu ixtiyoriy.",
      "🗺 Отправьте точку объекта на карте (📎 → «Геопозиция») или нажмите кнопку ниже. Это необязательно."
    ),
    markup: {
      keyboard: [
        [{ text: L(lang, "📍 Joylashuvni yuborish", "📍 Отправить геопозицию"), request_location: true }],
        [{ text: L(lang, "⏭ O‘tkazib yuborish", "⏭ Пропустить") }],
      ],
      resize_keyboard: true,
      one_time_keyboard: true,
    } as Markup,
  }),
  askPhone: (lang: Lang, verifiedPhone?: string | null) => ({
    text: verifiedPhone
      ? L(lang, "📞 Aloqa telefoni: tasdiqlangan raqamingizni tanlang yoki boshqa raqam yozing.", "📞 Телефон для связи: выберите подтверждённый номер или напишите другой.")
      : L(lang, "📞 Aloqa telefonini yozing (masalan: +998901234567).", "📞 Напишите телефон для связи (например: +998901234567)."),
    markup: {
      inline_keyboard: [
        ...(verifiedPhone ? [[{ text: `✅ ${verifiedPhone}`, callback_data: cb("phone", "own") }]] : []),
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askDescription: (lang: Lang) => ({
    text: L(
      lang,
      "📝 Qo‘shimcha ma’lumot yozing (holati, jihozlar, hujjatlar, kommunikatsiyalar va h.k.).",
      "📝 Напишите дополнительную информацию (состояние, мебель, документы, коммуникации и т.д.)."
    ),
    markup: { inline_keyboard: [skipRow(lang), cancelRow(lang)] } as Markup,
  }),
  askMedia: (lang: Lang) => ({
    text: L(
      lang,
      `📸 Obyekt rasmlari va videolarini yuboring (${MAX_INTAKE_MEDIA} tagacha, video 20 MB gacha). Tugatgach «✅ Tayyor» tugmasini bosing.`,
      `📸 Отправьте фото и видео объекта (до ${MAX_INTAKE_MEDIA} файлов, видео до 20 МБ). Когда закончите, нажмите «✅ Готово».`
    ),
    markup: {
      inline_keyboard: [
        [{ text: L(lang, "✅ Tayyor", "✅ Готово"), callback_data: cb("media", "done") }],
        [{ text: L(lang, "⏭ Rasmsiz davom etish", "⏭ Продолжить без фото"), callback_data: cb("media", "done") }],
        cancelRow(lang),
      ],
    } as Markup,
  }),
  mediaAck: (lang: Lang, n: number) => L(lang, `📎 Qabul qilindi: ${n} ta fayl. Yana yuborishingiz yoki «✅ Tayyor» ni bosishingiz mumkin.`, `📎 Принято файлов: ${n}. Можете отправить ещё или нажать «✅ Готово».`),
  mediaDoneButton: (lang: Lang) => ({ inline_keyboard: [[{ text: L(lang, "✅ Tayyor", "✅ Готово"), callback_data: cb("media", "done") }]] }),
  mediaLimit: (lang: Lang) => L(lang, `⚠️ Ko‘pi bilan ${MAX_INTAKE_MEDIA} ta fayl yuborish mumkin.`, `⚠️ Можно отправить не больше ${MAX_INTAKE_MEDIA} файлов.`),
  videoTooBig: (lang: Lang, mb: number) =>
    L(
      lang,
      `⚠️ Video juda katta (${mb} MB). Telegram bot 20 MB gacha faylni qabul qiladi — qisqaroq yoki siqilgan videoni yuboring.`,
      `⚠️ Видео слишком большое (${mb} МБ). Бот принимает файлы до 20 МБ — отправьте более короткое или сжатое видео.`
    ),
  videoTooLong: (lang: Lang) => L(lang, "⚠️ Video 3 daqiqadan uzun. Qisqaroq videoni yuboring.", "⚠️ Видео длиннее 3 минут. Отправьте более короткое видео."),
  videoBadFormat: (lang: Lang) => L(lang, "⚠️ Bu fayl video emas. MP4 yoki MOV formatidagi videoni yuboring.", "⚠️ Этот файл не видео. Отправьте видео в формате MP4 или MOV."),
  invalidPrice: (lang: Lang) => L(lang, "⚠️ Narxni tushunmadim. Masalan: 55000$ yoki 650 mln so‘m.", "⚠️ Не понял цену. Например: 55000$ или 650 млн сум."),
  invalidNumber: (lang: Lang) => L(lang, "⚠️ Iltimos, raqam bilan yozing.", "⚠️ Пожалуйста, напишите числом."),
  invalidFloor: (lang: Lang) => L(lang, "⚠️ Masalan: 4/9 (4-qavat, 9 qavatli bino).", "⚠️ Например: 4/9 (4 этаж, 9-этажный дом)."),
  invalidPhone: (lang: Lang) => L(lang, "⚠️ Telefon raqami noto‘g‘ri. Masalan: +998901234567", "⚠️ Неверный номер телефона. Например: +998901234567"),
  invalidAddress: (lang: Lang) => L(lang, "⚠️ Manzilni to‘liqroq yozing (kamida 2 ta belgi).", "⚠️ Напишите адрес подробнее (минимум 2 символа)."),
  useButtons: (lang: Lang) => L(lang, "👆 Iltimos, yuqoridagi tugmalardan birini tanlang.", "👆 Пожалуйста, выберите один из вариантов выше."),
  confirm: (lang: Lang, summary: string) => ({
    text: L(lang, `📋 Arizangizni tekshiring:\n\n${summary}\n\nHammasi to‘g‘rimi?`, `📋 Проверьте заявку:\n\n${summary}\n\nВсё верно?`),
    markup: {
      inline_keyboard: [
        [{ text: L(lang, "✅ Yuborish", "✅ Отправить"), callback_data: cb("confirm") }],
        cancelRow(lang),
      ],
    } as Markup,
  }),
  submitted: (lang: Lang) =>
    L(lang, "✅ Arizangiz qabul qilindi! Administrator tekshirib chiqadi va siz bilan bog‘lanadi.", "✅ Ваша заявка принята! Администратор проверит её и свяжется с вами."),
  /** Exact wording requested for the Instagram scenario. */
  instagramAccepted: (lang: Lang) =>
    L(
      lang,
      "✅ Ma’lumot qabul qilindi! Obyekt ma’lumotlari tahlil uchun qabul qilindi. Administrator tekshirib chiqadi.",
      "✅ Данные приняты! Информация об объекте принята на анализ. Администратор проверит её."
    ),
  askVideo: (lang: Lang) => ({
    text: L(
      lang,
      "🎬 Obyekt ma’lumotlari avtomatik to‘ldirilishi uchun shu Reels videosini shu yerga fayl sifatida yuboring (20 MB gacha). Instagram havolasidan videoni olib bo‘lmaydi. Videosiz administrator havolani o‘zi ko‘rib chiqadi.",
      "🎬 Чтобы данные объекта заполнились автоматически, пришлите сюда это видео Reels файлом (до 20 МБ). По ссылке Instagram видео получить нельзя. Без видео администратор посмотрит ссылку сам."
    ),
    markup: { inline_keyboard: [[{ text: L(lang, "⏭ Videosiz yakunlash", "⏭ Завершить без видео"), callback_data: cb("vid", "skip") }]] } as Markup,
  }),
  /** Sent when an admin asks for the video of an application that came without one. */
  videoRequested: (lang: Lang, url?: string | null) => ({
    text: L(
      lang,
      `📩 Administrator e’loningiz videosini so‘rayapti${url ? `:\n${url}` : "."}\n\nObyekt ma’lumotlari avtomatik to‘ldirilishi uchun shu videoni shu yerga fayl sifatida yuboring (20 MB gacha, 3 daqiqagacha).`,
      `📩 Администратор просит видео вашего объявления${url ? `:\n${url}` : "."}\n\nЧтобы данные объекта заполнились автоматически, пришлите сюда это видео файлом (до 20 МБ, до 3 минут).`
    ),
    markup: { inline_keyboard: [[{ text: L(lang, "⏭ Videosiz yakunlash", "⏭ Завершить без видео"), callback_data: cb("vid", "skip") }]] } as Markup,
  }),
  videoQueued: (lang: Lang) => L(lang, "🎬 Video qabul qilindi va tahlilga yuborildi. Rahmat!", "🎬 Видео получено и отправлено на анализ. Спасибо!"),
  finished: (lang: Lang) => L(lang, "👍 Rahmat! Administrator tez orada ko‘rib chiqadi.", "👍 Спасибо! Администратор скоро всё проверит."),
  instagramDuplicate: (lang: Lang) =>
    L(lang, "ℹ️ Bu havola avval qabul qilingan va ko‘rib chiqilmoqda. Qayta yuborish shart emas.", "ℹ️ Эта ссылка уже получена и рассматривается. Повторно отправлять не нужно."),
  instagramNotPost: (lang: Lang) =>
    L(lang, "⚠️ Bu Instagram profil yoki story havolasi. Iltimos, aniq Reels yoki post havolasini yuboring.", "⚠️ Это ссылка на профиль или сторис. Пришлите, пожалуйста, ссылку на конкретный Reels или пост."),
  removeKeyboard: (lang: Lang) => L(lang, "👌", "👌"),
};

function chunk<X>(items: X[], size: number): X[][] {
  const out: X[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
