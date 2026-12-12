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

  // --- 1. the Instagram link -------------------------------------------------------------
  askLink: (lang: Lang) => ({
    text: L(
      lang,
      "📎 Instagram’dagi e’loningiz (Reels yoki post) havolasini yuboring.\n\nHavola bo‘lmasa, «⏭ Havolasiz davom etish» tugmasini bosing.",
      "📎 Пришлите ссылку на ваше объявление в Instagram (Reels или пост).\n\nЕсли ссылки нет, нажмите «⏭ Продолжить без ссылки»."
    ),
    markup: {
      inline_keyboard: [[{ text: L(lang, "⏭ Havolasiz davom etish", "⏭ Продолжить без ссылки"), callback_data: cb("link", "skip") }], cancelRow(lang)],
    } as Markup,
  }),
  linkAccepted: (lang: Lang) => L(lang, "✅ Havola qabul qilindi.", "✅ Ссылка принята."),

  // --- 2. what the seller says (voice or text) -------------------------------------------
  askInfo: (lang: Lang) => ({
    text: L(
      lang,
      "🗣 Endi obyekt haqida ma’lumot bering — ovozli xabar yoki matn, o‘zingizga qanday qulay bo‘lsa.\n\nAyting: sotasizmi yoki ijaraga berasizmi, obyekt turi, narxi, xonalar soni, maydoni, qavati, ta’miri, manzili (mavze, mo‘ljal).\n\nMasalan: «Sotiladi, 5-mavzeda 3 xonali kvartira, 4-qavat, 9 qavatli uy, 75 kvadrat, yevro ta’mir, narxi 55 ming dollar».",
      "🗣 Теперь расскажите об объекте — голосовым сообщением или текстом, как удобно.\n\nСкажите: продаёте или сдаёте, тип объекта, цену, количество комнат, площадь, этаж, ремонт, адрес (микрорайон, ориентир).\n\nНапример: «Продаётся 3-комнатная квартира в 5-м микрорайоне, 4 этаж из 9, 75 квадратов, евроремонт, цена 55 тысяч долларов»."
    ),
    markup: { inline_keyboard: [cancelRow(lang)] } as Markup,
  }),
  understood: (lang: Lang, summary: string) => ({
    text: L(
      lang,
      `🤖 Men shunday tushundim:\n\n${summary}\n\nTo‘g‘rimi? Xato bo‘lsa, tuzatishni yozing (masalan: «narxi 52 000 $»).`,
      `🤖 Я понял так:\n\n${summary}\n\nВерно? Если есть ошибка, напишите исправление (например: «цена 52 000 $»).`
    ),
    markup: {
      inline_keyboard: [
        [{ text: L(lang, "✅ To‘g‘ri, davom etish", "✅ Верно, дальше"), callback_data: cb("info", "ok") }],
        [{ text: L(lang, "✏️ Tuzatish", "✏️ Исправить"), callback_data: cb("info", "fix") }],
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askFix: (lang: Lang) =>
    L(
      lang,
      "✏️ Nimani tuzatamiz? Yozing. Masalan: «narxi 52 000 $» yoki «4-qavat».",
      "✏️ Что исправить? Напишите. Например: «цена 52 000 $» или «4 этаж»."
    ),
  notUnderstood: (lang: Lang) =>
    L(
      lang,
      "🤔 Obyekt haqidagi ma’lumotni topa olmadim. Yana bir bor yozing yoki ayting: turi, narxi, xonalar, manzil.",
      "🤔 Не нашёл данных об объекте. Напишите или скажите ещё раз: тип, цену, комнаты, адрес."
    ),
  voiceAccepted: (lang: Lang, n: number) =>
    L(
      lang,
      `🎙 Ovozli xabar qabul qilindi${n > 1 ? ` (${n} ta)` : ""}. Ariza yuborilgach, AI uni matnga o‘girib, obyekt ma’lumotlarini to‘ldiradi va nima tushunganini shu yerga yozadi.`,
      `🎙 Голосовое сообщение принято${n > 1 ? ` (${n})` : ""}. После отправки заявки ИИ переведёт его в текст, заполнит данные объекта и напишет сюда, что понял.`
    ),
  voiceLimit: (lang: Lang) => L(lang, "⚠️ Ko‘pi bilan 5 ta ovozli xabar yuborish mumkin.", "⚠️ Можно отправить не больше 5 голосовых сообщений."),
  voiceTooLong: (lang: Lang) =>
    L(lang, "⚠️ Ovozli xabar 5 daqiqadan uzun. Qisqaroq yuboring yoki yozing.", "⚠️ Голосовое длиннее 5 минут. Отправьте покороче или напишите."),
  missingIntro: (lang: Lang) => L(lang, "❓ Bitta narsani aniqlab olay:", "❓ Уточню одну вещь:"),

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
  askLocation: (lang: Lang) => ({
    text: L(
      lang,
      "🗺 Oxirgi qadam: obyektning joylashuvini yuboring — pastdagi «📍 Joylashuvni yuborish» tugmasi yoki 📎 → «Joylashuv» (obyekt turgan joyni xaritada belgilang).",
      "🗺 Последний шаг: отправьте местоположение объекта — кнопка «📍 Отправить геопозицию» ниже или 📎 → «Геопозиция» (отметьте место объекта на карте)."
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
  askMedia: (lang: Lang) => ({
    text: L(
      lang,
      `📸 Endi obyektning rasmlarini yoki videosini yuboring (${MAX_INTAKE_MEDIA} tagacha). Video yuborsangiz, undan obyekt ko‘ringan 3–4 ta rasm (odamsiz) avtomatik olinadi; video 20 MB va 3 daqiqagacha bo‘lsin. Tugatgach «✅ Tayyor» tugmasini bosing.`,
      `📸 Теперь отправьте фото или видео объекта (до ${MAX_INTAKE_MEDIA} файлов). Из видео автоматически возьмутся 3–4 фото объекта (без людей); видео — до 20 МБ и 3 минут. Когда закончите, нажмите «✅ Готово».`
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
      `⚠️ Video juda katta (${mb} MB): Telegram botga 20 MB gacha faylni beradi. Qisqaroq (3 daqiqagacha) videoni yoki rasmlarni yuboring.`,
      `⚠️ Видео слишком большое (${mb} МБ): Telegram отдаёт боту файлы до 20 МБ. Отправьте видео покороче (до 3 минут) или фото.`
    ),
  videoTooLong: (lang: Lang) => L(lang, "⚠️ Video 3 daqiqadan uzun. Qisqaroq videoni yoki rasmlarni yuboring.", "⚠️ Видео длиннее 3 минут. Отправьте видео покороче или фото."),
  videoReceived: (lang: Lang) => L(lang, "🎬 Video qabul qilindi. Rahmat!", "🎬 Видео получено. Спасибо!"),
  locationSaved: (lang: Lang) => L(lang, "📍 Joylashuv saqlandi.", "📍 Геопозиция сохранена."),
  videoBadFormat: (lang: Lang) => L(lang, "⚠️ Bu fayl video emas. MP4 yoki MOV formatidagi videoni yuboring.", "⚠️ Этот файл не видео. Отправьте видео в формате MP4 или MOV."),
  invalidPrice: (lang: Lang) => L(lang, "⚠️ Narxni tushunmadim. Masalan: 55000$ yoki 650 mln so‘m.", "⚠️ Не понял цену. Например: 55000$ или 650 млн сум."),
  useButtons: (lang: Lang) => L(lang, "👆 Iltimos, yuqoridagi tugmalardan birini tanlang.", "👆 Пожалуйста, выберите один из вариантов выше."),
  submitted: (lang: Lang, analysing = false) =>
    L(
      lang,
      `✅ Arizangiz qabul qilindi! Administrator tekshirib chiqadi va siz bilan bog‘lanadi.${analysing ? "\n\n⏳ AI ovozli xabar va videoni tahlil qilyapti — natijani bir necha daqiqada shu yerga yozaman." : ""}`,
      `✅ Ваша заявка принята! Администратор проверит её и свяжется с вами.${analysing ? "\n\n⏳ ИИ разбирает голосовые и видео — результат пришлю сюда через несколько минут." : ""}`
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
};

function chunk<X>(items: X[], size: number): X[][] {
  const out: X[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}
