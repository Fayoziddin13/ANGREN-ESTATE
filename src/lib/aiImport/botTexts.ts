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

  // --- 2. what the seller says (voice or text, as they like) -------------------------------
  askInfo: (lang: Lang, linkAccepted = false) => ({
    text: L(
      lang,
      `${linkAccepted ? "✅ Havola qabul qilindi.\n\n" : ""}🗣 Obyekt haqida o‘zingizga qulay tarzda yozing yoki ovozli xabar yuboring.\n\nAlbatta ayting: sotasizmi yoki ijaraga berasizmi, obyekt turi, narxi, manzili, xonalar soni, holati (ta’miri); kvartira bo‘lsa — necha qavatli binoning nechanchi qavati; hovli yoki yer bo‘lsa — necha sotix.\n\nMasalan: «Sotiladi, 5-mavzeda 3 xonali kvartira, 9 qavatli uyning 4-qavati, yevro ta’mir, gaz-suv bor, narxi 55 ming dollar».`,
      `${linkAccepted ? "✅ Ссылка принята.\n\n" : ""}🗣 Расскажите об объекте как удобно — текстом или голосовым сообщением.\n\nОбязательно укажите: продаёте или сдаёте, тип объекта, цену, адрес, количество комнат, состояние (ремонт); для квартиры — этаж и этажность дома; для дома или участка — сколько соток.\n\nНапример: «Продаётся 3-комнатная квартира в 5-м микрорайоне, 4 этаж 9-этажного дома, евроремонт, газ и вода есть, цена 55 тысяч долларов».`
    ),
    markup: { inline_keyboard: [cancelRow(lang)] } as Markup,
  }),
  infoAdded: (lang: Lang) => L(lang, "📝 Ma’lumot qo‘shildi.", "📝 Информация добавлена."),
  voiceAccepted: (lang: Lang) =>
    L(lang, "🎙 Ovozli xabar qabul qilindi — AI uni matnga o‘girib, ma’lumotlarni to‘ldiradi.", "🎙 Голосовое сообщение принято — ИИ переведёт его в текст и заполнит данные."),
  voiceLimit: (lang: Lang) => L(lang, "⚠️ Ko‘pi bilan 5 ta ovozli xabar yuborish mumkin.", "⚠️ Можно отправить не больше 5 голосовых сообщений."),
  voiceTooLong: (lang: Lang) =>
    L(lang, "⚠️ Ovozli xabar 5 daqiqadan uzun. Qisqaroq yuboring yoki yozing.", "⚠️ Голосовое длиннее 5 минут. Отправьте покороче или напишите."),
  voiceNotHere: (lang: Lang) =>
    L(lang, "✍️ Bu savolga yozib yoki tugma bilan javob bering.", "✍️ На этот вопрос ответьте текстом или кнопкой."),

  // --- 3. photos or video ------------------------------------------------------------------
  askMedia: (lang: Lang) => ({
    text: L(
      lang,
      `📸 Obyektning rasmlarini yoki videosini yuboring (${MAX_INTAKE_MEDIA} tagacha). Video yuborsangiz, undan obyekt ko‘ringan 3–4 ta rasm (odamsiz) avtomatik olinadi; video 20 MB va 3 daqiqagacha bo‘lsin. Tugatgach «✅ Tayyor» tugmasini bosing.`,
      `📸 Отправьте фото или видео объекта (до ${MAX_INTAKE_MEDIA} файлов). Из видео автоматически возьмутся 3–4 фото объекта (без людей); видео — до 20 МБ и 3 минут. Когда закончите, нажмите «✅ Готово».`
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
  videoBadFormat: (lang: Lang) => L(lang, "⚠️ Bu fayl video emas. MP4 yoki MOV formatidagi videoni yuboring.", "⚠️ Этот файл не видео. Отправьте видео в формате MP4 или MOV."),

  // --- 4. the map point --------------------------------------------------------------------
  askLocation: (lang: Lang, pickerUrl: string) => ({
    text: L(
      lang,
      "🗺 Obyekt joylashuvini xaritada belgilang: pastdagi «🗺 Xaritadan tanlash» tugmasini bosing, obyekt turgan joyni bosib, «✅ Shu joyni tanlash» ni bosing.\n\nYoki 📎 → «Joylashuv» orqali xaritadan nuqta yuboring.",
      "🗺 Отметьте местоположение объекта на карте: нажмите кнопку «🗺 Выбрать на карте» ниже, нажмите на место объекта и затем «✅ Выбрать это место».\n\nИли отправьте точку через 📎 → «Геопозиция»."
    ),
    markup: {
      keyboard: [
        [{ text: L(lang, "🗺 Xaritadan tanlash", "🗺 Выбрать на карте"), web_app: { url: pickerUrl } }],
        [{ text: L(lang, "⏭ O‘tkazib yuborish", "⏭ Пропустить") }],
      ],
      resize_keyboard: true,
      one_time_keyboard: true,
    } as Markup,
  }),
  locationSaved: (lang: Lang) => L(lang, "📍 Joylashuv saqlandi.", "📍 Геопозиция сохранена."),

  // --- 5. speech still being transcribed ---------------------------------------------------
  voiceWait: (lang: Lang) => ({
    text: L(
      lang,
      "⏳ Ovozli xabaringiz matnga o‘girilmoqda (odatda 2–5 daqiqa). Tayyor bo‘lishi bilan davom etamiz.",
      "⏳ Голосовое сообщение переводится в текст (обычно 2–5 минут). Как только будет готово, продолжим."
    ),
    markup: { inline_keyboard: [[{ text: L(lang, "✍️ Kutmasdan davom etish", "✍️ Продолжить без ожидания"), callback_data: cb("vw", "go") }], cancelRow(lang)] } as Markup,
  }),

  // --- 6. only what is still missing -------------------------------------------------------
  askType: (lang: Lang) => ({
    text: L(lang, "❓ Obyekt turi qanday?", "❓ Какой тип объекта?"),
    markup: {
      inline_keyboard: [
        ...chunk(TYPE_BUTTONS.map((b) => ({ text: lang === "ru" ? b.ru : b.uz, callback_data: cb("t", b.type) })), 2),
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askDeal: (lang: Lang) => ({
    text: L(lang, "❓ Sotasizmi yoki ijaraga berasizmi?", "❓ Продаёте или сдаёте в аренду?"),
    markup: {
      inline_keyboard: [
        [
          { text: L(lang, "💰 Sotish", "💰 Продажа"), callback_data: cb("d", "sale") },
          { text: L(lang, "🔑 Ijaraga berish", "🔑 Аренда"), callback_data: cb("d", "rent") },
        ],
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askPrice: (lang: Lang, rent: boolean) => ({
    text: rent
      ? L(lang, "❓ Oylik ijara narxi qancha? (masalan: 300$ yoki 3 mln so‘m)", "❓ Какая цена аренды в месяц? (например: 300$ или 3 млн сум)")
      : L(lang, "❓ Narxi qancha? (masalan: 55000$ yoki 650 mln so‘m)", "❓ Какая цена? (например: 55000$ или 650 млн сум)"),
    markup: { inline_keyboard: [cancelRow(lang)] } as Markup,
  }),
  askCurrency: (lang: Lang) => ({
    text: L(lang, "❓ Narx qaysi valyutada?", "❓ В какой валюте цена?"),
    markup: {
      inline_keyboard: [
        [
          { text: "USD $", callback_data: cb("c", "USD") },
          { text: L(lang, "UZS so‘m", "UZS сум"), callback_data: cb("c", "UZS") },
        ],
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askRooms: (lang: Lang) => ({ text: L(lang, "❓ Necha xonali?", "❓ Сколько комнат?"), markup: { inline_keyboard: [cancelRow(lang)] } as Markup }),
  askFloor: (lang: Lang) => ({ text: L(lang, "❓ Nechanchi qavatda? (masalan: 4 yoki 4/9)", "❓ На каком этаже? (например: 4 или 4/9)"), markup: { inline_keyboard: [cancelRow(lang)] } as Markup }),
  askTotalFloors: (lang: Lang) => ({ text: L(lang, "❓ Bino necha qavatli?", "❓ Сколько этажей в доме?"), markup: { inline_keyboard: [cancelRow(lang)] } as Markup }),
  askLand: (lang: Lang) => ({
    text: L(lang, "❓ Yer maydoni qancha? Sotixda yoki m² da yozing (masalan: 6 sotix yoki 600 m²).", "❓ Какая площадь участка? Напишите в сотках или м² (например: 6 соток или 600 м²)."),
    markup: { inline_keyboard: [cancelRow(lang)] } as Markup,
  }),
  askArea: (lang: Lang) => ({ text: L(lang, "❓ Maydoni necha m²?", "❓ Какая площадь, м²?"), markup: { inline_keyboard: [cancelRow(lang)] } as Markup }),
  askRenovation: (lang: Lang) => ({
    text: L(lang, "❓ Holati (ta’miri) qanday?", "❓ Какое состояние (ремонт)?"),
    markup: {
      inline_keyboard: [
        ...chunk(RENOVATION_BUTTONS.map((b) => ({ text: lang === "ru" ? b.ru : b.uz, callback_data: cb("r", b.value) })), 2),
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askAddress: (lang: Lang) => ({
    text: L(lang, "❓ Manzili qayer? Mavze, ko‘cha yoki mo‘ljalni yozing (masalan: 5-mavze, 12-uy, maktab yonida).", "❓ Какой адрес? Напишите микрорайон, улицу или ориентир (например: 5-мкр, дом 12, возле школы)."),
    markup: { inline_keyboard: [cancelRow(lang)] } as Markup,
  }),
  invalidAnswer: (lang: Lang) => L(lang, "⚠️ Tushunmadim, iltimos, yana bir bor yozing.", "⚠️ Не понял, напишите ещё раз, пожалуйста."),
  invalidPrice: (lang: Lang) => L(lang, "⚠️ Narxni raqam bilan yozing. Masalan: 55000$ yoki 650 mln so‘m.", "⚠️ Укажите цену числом. Например: 55000$ или 650 млн сум."),
  useButtons: (lang: Lang) => L(lang, "👆 Iltimos, yuqoridagi tugmalardan birini tanlang.", "👆 Пожалуйста, выберите один из вариантов выше."),

  // --- 7. what the bot understood ----------------------------------------------------------
  understood: (lang: Lang, summary: string) => ({
    text: L(
      lang,
      `🤖 Men shunday tushundim:\n\n${summary}\n\nTo‘g‘rimi?`,
      `🤖 Я понял так:\n\n${summary}\n\nВерно?`
    ),
    markup: {
      inline_keyboard: [
        [{ text: L(lang, "✅ To‘g‘ri", "✅ Верно"), callback_data: cb("ok") }],
        [{ text: L(lang, "✏️ Tuzatish", "✏️ Исправить"), callback_data: cb("fix") }],
        cancelRow(lang),
      ],
    } as Markup,
  }),
  askFix: (lang: Lang) =>
    L(lang, "✏️ Nimani tuzatamiz? Yozing. Masalan: «narxi 52 000 $» yoki «4-qavat».", "✏️ Что исправить? Напишите. Например: «цена 52 000 $» или «4 этаж»."),

  // --- 8. anything else (optional) ---------------------------------------------------------
  askExtra: (lang: Lang) => ({
    text: L(
      lang,
      "➕ Qo‘shimcha ma’lumot bormi? (ixtiyoriy)\n\nMasalan: gaz, suv, mebel, hujjatlar, mo‘ljal, yaqinidagi maktab yoki bozor. Yozing yoki ovozli xabar yuboring, so‘ng «📨 Arizani yuborish» ni bosing.",
      "➕ Есть дополнительная информация? (необязательно)\n\nНапример: газ, вода, мебель, документы, ориентир, школа или рынок рядом. Напишите или отправьте голосовое, затем нажмите «📨 Отправить заявку»."
    ),
    markup: { inline_keyboard: [[{ text: L(lang, "📨 Arizani yuborish", "📨 Отправить заявку"), callback_data: cb("x", "send") }], cancelRow(lang)] } as Markup,
  }),

  // --- 9. sent -----------------------------------------------------------------------------
  submitted: (lang: Lang, summary: string) => ({
    text: L(
      lang,
      `✅ Arizangiz qabul qilindi!\n\n${summary}\n\nAdministrator tekshirib, e’lonni saytga joylaydi. E’lon chiqqanda shu yerga xabar beramiz.`,
      `✅ Ваша заявка принята!\n\n${summary}\n\nАдминистратор проверит и разместит объявление на сайте. Когда оно появится, мы сообщим здесь.`
    ),
    markup: { inline_keyboard: [[{ text: L(lang, "🙏 Rahmat", "🙏 Спасибо"), callback_data: cb("thanks") }]] } as Markup,
  }),
  /** Sent once the admin publishes the listing made from the application. */
  published: (lang: Lang, url: string) => ({
    text: L(
      lang,
      "🎉 Obyektingiz saytga joylandi! E’lonni Mini App’da ko‘rishingiz mumkin.",
      "🎉 Ваш объект опубликован на сайте! Объявление можно посмотреть в Mini App."
    ),
    markup: { inline_keyboard: [[{ text: L(lang, "🏠 E’lonni ko‘rish", "🏠 Посмотреть объявление"), web_app: { url } }]] },
  }),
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
