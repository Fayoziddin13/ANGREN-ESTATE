import crypto from "crypto";
import fs from "fs";
import path from "path";
import { supabaseAdmin } from "./supabaseServer";
import { isSupabaseConfigured } from "./supabase";
import { getTelegramWebhookSecret } from "./telegramWebhookSecret";
import { mutateAppSetting } from "./appSettingsCas";
import { INTAKE_START_CALLBACK, intakeButtonText } from "./aiImport/botTexts";
import { isTelegramIntakeEnabled } from "./aiImport/schema";
import {
  TelegramSubscriber,
  TelegramPropertyNotificationRecord,
  TelegramPropertyNotificationStats,
} from "./types";

export {
  type TelegramSubscriber,
  type TelegramPropertyNotificationRecord,
  type TelegramPropertyNotificationStats,
};

/** app_settings key of the Telegram users registry (phone registration, language, block status). */
export const TELEGRAM_USERS_REGISTRY_KEY = "telegram_users_registry";

export interface TelegramUser {
  id: number;
  first_name: string;
  last_name?: string;
  username?: string;
  language_code?: string;
  is_premium?: boolean;
  photo_url?: string;
}

export interface ValidatedTelegramData {
  valid: boolean;
  user?: TelegramUser;
  authDate?: number;
  queryId?: string;
  error?: string;
}

/**
 * Validates Telegram WebApp initData according to official specification:
 * https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app
 */
export function validateTelegramInitData(
  initData: string,
  botToken?: string
): ValidatedTelegramData {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;

  if (!token) {
    return {
      valid: false,
      error: "TELEGRAM_BOT_TOKEN is not configured on the server",
    };
  }

  if (!initData || typeof initData !== "string") {
    return {
      valid: false,
      error: "initData is required and must be a string",
    };
  }

  try {
    const urlParams = new URLSearchParams(initData);
    const hash = urlParams.get("hash");

    if (!hash) {
      return {
        valid: false,
        error: "Missing hash parameter in initData",
      };
    }

    const pairs: string[] = [];
    urlParams.forEach((val, key) => {
      if (key !== "hash") {
        pairs.push(`${key}=${val}`);
      }
    });
    pairs.sort();

    const dataCheckString = pairs.join("\n");

    const secretKey = crypto
      .createHmac("sha256", "WebAppData")
      .update(token)
      .digest();

    const calculatedHash = crypto
      .createHmac("sha256", secretKey)
      .update(dataCheckString)
      .digest("hex");

    const calculatedBuffer = Buffer.from(calculatedHash, "hex");
    const receivedBuffer = Buffer.from(hash, "hex");

    if (
      calculatedBuffer.length !== receivedBuffer.length ||
      !crypto.timingSafeEqual(calculatedBuffer, receivedBuffer)
    ) {
      return {
        valid: false,
        error: "Invalid cryptographic signature (hash mismatch)",
      };
    }

    const authDateStr = urlParams.get("auth_date");
    const authDate = authDateStr ? parseInt(authDateStr, 10) : 0;
    const now = Math.floor(Date.now() / 1000);

    if (!Number.isFinite(authDate) || authDate <= 0 || now - authDate > 86400 || authDate - now > 300) {
      return {
        valid: false,
        error: "initData session has expired",
      };
    }

    const userStr = urlParams.get("user");
    let user: TelegramUser | undefined = undefined;
    if (userStr) {
      try {
        user = JSON.parse(userStr);
      } catch (e) {
        console.warn("[TelegramServer] Failed to parse user JSON:", e);
      }
    }

    return {
      valid: true,
      user,
      authDate,
      queryId: urlParams.get("query_id") || undefined,
    };
  } catch (err: any) {
    return {
      valid: false,
      error: `Validation exception: ${err.message}`,
    };
  }
}

/**
 * Configure Telegram Bot Webhook
 */
export async function setTelegramWebhook(
  botToken?: string,
  webhookUrl: string = "https://angrenestate.uz/api/telegram/webhook"
) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const secretToken = getTelegramWebhookSecret(token);
  if (!secretToken) throw new Error("Telegram webhook secret could not be derived");

  const response = await fetch(
    `https://api.telegram.org/bot${token}/setWebhook`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        url: webhookUrl,
        allowed_updates: ["message", "callback_query"],
        drop_pending_updates: false,
        secret_token: secretToken,
      }),
    }
  );

  const data = await response.json();
  if (!data.ok) {
    throw new Error(`setWebhook failed: ${data.description}`);
  }
  return data;
}

/**
 * Configure Telegram Bot Menu Button to open ANGREN ESTATE Web App
 */
export async function setTelegramMenuButton(
  botToken?: string,
  webAppUrl: string = "https://angrenestate.uz"
) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const response = await fetch(
    `https://api.telegram.org/bot${token}/setChatMenuButton`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        menu_button: {
          type: "web_app",
          text: "🏠 ANGREN ESTATE",
          web_app: {
            url: webAppUrl,
          },
        },
      }),
    }
  );

  const data = await response.json();
  if (!data.ok) {
    throw new Error(`setChatMenuButton failed: ${data.description}`);
  }
  return data;
}

/**
 * Register default bot commands
 */
export async function setTelegramBotCommands(botToken?: string) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const response = await fetch(
    `https://api.telegram.org/bot${token}/setMyCommands`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        commands: [
          {
            command: "start",
            description: "Boshlash / Запустить бота",
          },
          {
            command: "app",
            description: "ANGREN ESTATE Mini App",
          },
          {
            command: "ariza",
            description: "Ariza qoldirish / Оставить заявку",
          },
        ],
      }),
    }
  );

  const data = await response.json();
  if (!data.ok) {
    throw new Error(`setMyCommands failed: ${data.description}`);
  }
  return data;
}

/**
 * Inspection methods
 */
export async function getTelegramBotInfo(botToken?: string) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const res = await fetch(`https://api.telegram.org/bot${token}/getMe`);
  return await res.json();
}

export async function getTelegramWebhookInfo(botToken?: string) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const res = await fetch(`https://api.telegram.org/bot${token}/getWebhookInfo`);
  return await res.json();
}

export async function getTelegramBotCommands(botToken?: string) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const res = await fetch(`https://api.telegram.org/bot${token}/getMyCommands`);
  return await res.json();
}

export async function getTelegramMenuButton(botToken?: string) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");
  const res = await fetch(`https://api.telegram.org/bot${token}/getChatMenuButton`);
  return await res.json();
}

/**
 * Generate standard welcome message payload
/**
 * Normalize phone numbers to standard format (+998XXXXXXXXX)
 */
export function normalizePhoneNumber(rawPhone: string): string {
  if (!rawPhone || typeof rawPhone !== "string") return "";
  const trimmed = rawPhone.trim();
  const hasPlus = trimmed.startsWith("+");
  const digitsOnly = trimmed.replace(/\D/g, "");

  if (!digitsOnly) return "";

  // If 9 digits (e.g. 901234567), assume Uzbekistan (+998...)
  if (digitsOnly.length === 9) {
    return `+998${digitsOnly}`;
  }

  // If 12 digits starting with 998 (e.g. 998901234567)
  if (digitsOnly.length === 12 && digitsOnly.startsWith("998")) {
    return `+${digitsOnly}`;
  }

  // If already had a + or other international format
  if (hasPlus) {
    return `+${digitsOnly}`;
  }

  return `+${digitsOnly}`;
}

/** Options of the main-menu payloads. */
export interface TelegramMenuOptions {
  /** Adds «📲 Telegram orqali ariza qoldirish» under «📝 Ariza qoldirish» (AI import flow). */
  telegramIntake?: boolean;
}

/** The new menu row goes right after the existing «Ariza qoldirish» row; the language row stays last. */
function withTelegramIntakeRow(inline_keyboard: any[][], lang: "uz" | "ru", opts?: TelegramMenuOptions): any[][] {
  if (!opts?.telegramIntake) return inline_keyboard;
  const rows = [...inline_keyboard];
  rows.splice(rows.length - 1, 0, [{ text: intakeButtonText(lang), callback_data: INTAKE_START_CALLBACK }]);
  return rows;
}

/** Whether the main menu shows the Telegram application button (never throws). */
export async function resolveTelegramMenuOptions(): Promise<TelegramMenuOptions> {
  try {
    return { telegramIntake: await isTelegramIntakeEnabled() };
  } catch {
    return { telegramIntake: false };
  }
}

/**
 * Generate standard welcome message payload (shown for registered users on /start)
 */
export function getTelegramWelcomePayload(
  lang: "uz" | "ru" = "uz",
  webAppUrl: string = "https://angrenestate.uz",
  opts?: TelegramMenuOptions
) {
  const isUz = lang === "uz";

  const text = isUz
    ? "🏠 ANGREN ESTATE\n\n" +
      "Angrendagi ko‘chmas mulklarni yagona xaritada qidiring.\n\n" +
      "Sotuv va ijara e’lonlarini ko‘ring, filtrlang va batafsil ma’lumot bilan tanishing."
    : "🏠 ANGREN ESTATE\n\n" +
      "Ищите недвижимость Ангрена на единой карте.\n\n" +
      "Смотрите объявления о продаже и аренде, фильтруйте и знакомьтесь с подробной информацией.";

  const appUrl = isUz ? `${webAppUrl}?lang=uz` : `${webAppUrl}?lang=ru`;
  const siteUrl = isUz ? `${webAppUrl}/uz` : `${webAppUrl}/ru`;
  const arizaUrl = isUz ? `${webAppUrl}?action=ariza&lang=uz` : `${webAppUrl}?action=ariza&lang=ru`;

  const inline_keyboard = [
    [
      {
        text: isUz ? "🏠 Mini App'ni ochish" : "🏠 Открыть Mini App",
        web_app: {
          url: appUrl,
        },
      },
    ],
    [
      {
        text: isUz ? "🌐 Saytga o‘tish" : "🌐 Перейти на сайт",
        url: siteUrl,
      },
    ],
    [
      {
        text: isUz ? "📝 Ariza qoldirish" : "📝 Оставить заявку",
        web_app: {
          url: arizaUrl,
        },
      },
    ],
    [
      {
        text: "🇷🇺 Русский | 🇺🇿 O‘zbekcha",
        callback_data: isUz ? "lang_ru" : "lang_uz",
      },
    ],
  ];

  const reply_markup = { inline_keyboard: withTelegramIntakeRow(inline_keyboard, lang, opts) };

  return { text, reply_markup };
}

/**
 * Send welcome message with Telegram Web App button
 */
export async function sendTelegramWelcomeMessage(
  chatId: number | string,
  userLanguageCode: string = "uz",
  botToken?: string,
  webAppUrl: string = "https://angrenestate.uz"
) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const lang = userLanguageCode.startsWith("ru") ? "ru" : "uz";
  const { text, reply_markup } = getTelegramWelcomePayload(lang, webAppUrl, await resolveTelegramMenuOptions());

  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        reply_markup,
      }),
    }
  );

  return await response.json();
}

/**
 * Generate registration prompt payload (shown on first /start for unregistered users)
 * STRICTLY NO Mini App button!
 */
export function getTelegramRegistrationPromptPayload(lang: "uz" | "ru" = "uz") {
  const isUz = lang === "uz";

  const text = isUz
    ? "🏠 ANGREN ESTATE\n\n" +
      "Angren ko‘chmas mulklarini yagona xaritada toping.\n\n" +
      "Mini App'dan foydalanish uchun avval ro‘yxatdan o‘ting.\n\n" +
      "Ro‘yxatdan o‘tish uchun telefon raqamingizni yuboring."
    : "🏠 ANGREN ESTATE\n\n" +
      "Найдите недвижимость Ангрена на единой карте.\n\n" +
      "Для использования Mini App сначала пройдите регистрацию.\n\n" +
      "Для регистрации отправьте ваш номер телефона.";

  const reply_markup = {
    keyboard: [
      [
        {
          text: isUz ? "📱 Telefon raqamimni yuborish" : "📱 Отправить номер телефона",
          request_contact: true,
        },
      ],
    ],
    resize_keyboard: true,
    one_time_keyboard: true,
  };

  return { text, reply_markup };
}

/**
 * Generate registration success message payload with Mini App & language buttons
 */
export function getTelegramRegistrationSuccessPayload(
  lang: "uz" | "ru" = "uz",
  webAppUrl: string = "https://angrenestate.uz",
  opts?: TelegramMenuOptions
) {
  const isUz = lang === "uz";

  const text = isUz
    ? "Ro‘yxatdan o‘tish muvaffaqiyatli yakunlandi.\n\n" +
      "ANGREN ESTATE — Angren ko‘chmas mulklarini yagona xaritada topish uchun qulay platforma.\n\n" +
      "Bu yerda:\n" +
      "• Uylar\n" +
      "• Kvartiralar\n" +
      "• Yer uchastkalari\n" +
      "• Noturar joylar\n" +
      "• Biznes obyektlari\n" +
      "• Sotuv va ijara\n\n" +
      "uchun e'lonlarni ko‘rishingiz mumkin."
    : "Регистрация успешно завершена.\n\n" +
      "ANGREN ESTATE — удобная платформа для поиска недвижимости в Ангрене на единой карте.\n\n" +
      "Здесь вы можете посмотреть объявления:\n" +
      "• Дома\n" +
      "• Квартиры\n" +
      "• Земельные участки\n" +
      "• Нежилые помещения\n" +
      "• Бизнес-объекты\n" +
      "• Продажа и аренда\n\n" +
      "на единой платформе.";

  const appUrl = isUz ? `${webAppUrl}?lang=uz` : `${webAppUrl}?lang=ru`;
  const siteUrl = isUz ? `${webAppUrl}/uz` : `${webAppUrl}/ru`;
  const arizaUrl = isUz ? `${webAppUrl}?action=ariza&lang=uz` : `${webAppUrl}?action=ariza&lang=ru`;

  const inline_keyboard = [
    [
      {
        text: isUz ? "🏠 Mini App'ni ochish" : "🏠 Открыть Mini App",
        web_app: {
          url: appUrl,
        },
      },
    ],
    [
      {
        text: isUz ? "🌐 Saytga o‘tish" : "🌐 Перейти на сайт",
        url: siteUrl,
      },
    ],
    [
      {
        text: isUz ? "📝 Ariza qoldirish" : "📝 Оставить заявку",
        web_app: {
          url: arizaUrl,
        },
      },
    ],
    [
      {
        text: "🇷🇺 Русский | 🇺🇿 O‘zbekcha",
        callback_data: isUz ? "lang_ru" : "lang_uz",
      },
    ],
  ];

  const reply_markup = { inline_keyboard: withTelegramIntakeRow(inline_keyboard, lang, opts) };

  return { text, reply_markup };
}

/**
 * Generate ariza prompt message payload with Mini App deep link
 */
export function getTelegramArizaPromptPayload(
  lang: "uz" | "ru" = "uz",
  webAppUrl: string = "https://angrenestate.uz"
) {
  const isUz = lang === "uz";
  const text = isUz
    ? "📝 ANGREN ESTATE orqali e’lon berish yoki ariza qoldirish uchun quyidagi tugmani bosing:"
    : "📝 Чтобы подать объявление или оставить заявку через ANGREN ESTATE, нажмите кнопку ниже:";
  const arizaUrl = isUz ? `${webAppUrl}?action=ariza&lang=uz` : `${webAppUrl}?action=ariza&lang=ru`;
  const inline_keyboard = [
    [
      {
        text: isUz ? "📝 Ariza qoldirish" : "📝 Оставить заявку",
        web_app: {
          url: arizaUrl,
        },
      },
    ],
  ];
  return { text, reply_markup: { inline_keyboard } };
}

/**
 * Send Ariza prompt message with Mini App button
 */
export async function sendTelegramArizaPromptMessage(
  chatId: number | string,
  userLanguageCode: string = "uz",
  botToken?: string,
  webAppUrl: string = "https://angrenestate.uz"
) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const lang = userLanguageCode.startsWith("ru") ? "ru" : "uz";
  const { text, reply_markup } = getTelegramArizaPromptPayload(lang, webAppUrl);

  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        reply_markup,
      }),
    }
  );

  return await response.json();
}

/**
 * Edit existing welcome or registration message in-place when language toggled
 */
export async function editTelegramWelcomeMessage(
  chatId: number | string,
  messageId: number,
  targetLang: "uz" | "ru",
  botToken?: string,
  webAppUrl: string = "https://angrenestate.uz",
  isSuccessVariant: boolean = false
) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const menuOptions = await resolveTelegramMenuOptions();
  const { text, reply_markup } = isSuccessVariant
    ? getTelegramRegistrationSuccessPayload(targetLang, webAppUrl, menuOptions)
    : getTelegramWelcomePayload(targetLang, webAppUrl, menuOptions);

  const response = await fetch(
    `https://api.telegram.org/bot${token}/editMessageText`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
        text,
        reply_markup,
      }),
    }
  );

  return await response.json();
}

/**
 * Prompt user to share their contact for registration
 */
export async function sendContactRequestMessage(
  chatId: number | string,
  lang: "uz" | "ru" = "uz",
  botToken?: string
) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const { text, reply_markup } = getTelegramRegistrationPromptPayload(lang);

  const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text,
      reply_markup,
    }),
  });

  return await response.json();
}

/**
 * Safely delete a Telegram message by ID
 */
export async function deleteTelegramMessage(
  chatId: number | string,
  messageId?: number | null,
  botToken?: string
): Promise<boolean> {
  if (!messageId) return false;
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return false;

  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/deleteMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        message_id: messageId,
      }),
    });
    const data = await res.json();
    return Boolean(data.ok);
  } catch {
    return false;
  }
}

/**
 * Send registration success message, removing contact keyboard and immediately displaying Welcome message with Mini App & lang buttons.
 * Single flow: no extra /start required!
 */
export async function sendRegistrationSuccessMessage(
  chatId: number | string,
  lang: "uz" | "ru" = "uz",
  botToken?: string,
  webAppUrl: string = "https://angrenestate.uz"
): Promise<{ ok: boolean; welcomeMessageId?: number; successMessageId?: number }> {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const isUz = lang === "uz";
  const removeKeyboardText = isUz
    ? "✅ Kontakt qabul qilindi."
    : "✅ Контакт принят.";

  // 1. Send confirmation with ReplyKeyboardRemove to immediately remove the contact button from the chat bar
  let successMessageId: number | undefined;
  try {
    const removeRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: removeKeyboardText,
        reply_markup: {
          remove_keyboard: true,
        },
      }),
    });
    const removeJson = await removeRes.json();
    if (removeJson.ok && removeJson.result?.message_id) {
      successMessageId = removeJson.result.message_id;
    }
  } catch (e) {
    console.warn("[TelegramServer] remove_keyboard sendMessage notice:", e);
  }

  // 2. Immediately send the Registration Success message with the 2 inline buttons
  const { text: successText, reply_markup } = getTelegramRegistrationSuccessPayload(lang, webAppUrl, await resolveTelegramMenuOptions());

  const welcomeRes = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      chat_id: chatId,
      text: successText,
      reply_markup,
    }),
  });

  const welcomeJson = await welcomeRes.json();
  const welcomeMessageId = welcomeJson.result?.message_id;

  return {
    ok: Boolean(welcomeJson.ok),
    welcomeMessageId,
    successMessageId,
  };
}

/**
 * Acknowledge Telegram callback query
 */
export async function answerTelegramCallback(
  callbackQueryId: string,
  botToken?: string,
  text?: string,
  showAlert?: boolean
) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return;

  await fetch(`https://api.telegram.org/bot${token}/answerCallbackQuery`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      callback_query_id: callbackQueryId,
      text: text,
      show_alert: Boolean(showAlert),
    }),
  }).catch(() => {});
}

/**
 * Send /app direct Mini App button
 */
export async function sendTelegramAppMessage(
  chatId: number | string,
  userLanguageCode: string = "uz",
  botToken?: string,
  webAppUrl: string = "https://angrenestate.uz"
) {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  const isUz = userLanguageCode.startsWith("uz");
  const text = isUz
    ? "🏠 ANGREN ESTATE Mini App:"
    : "🏠 Приложение ANGREN ESTATE:";

  const appUrl = isUz ? `${webAppUrl}?lang=uz` : `${webAppUrl}?lang=ru`;

  const response = await fetch(
    `https://api.telegram.org/bot${token}/sendMessage`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        reply_markup: {
          inline_keyboard: [
            [
              {
                text: "🏠 ANGREN ESTATE",
                web_app: {
                  url: appUrl,
                },
              },
            ],
          ],
        },
      }),
    }
  );

  return await response.json();
}

// =============================================================================
// TELEGRAM SUBSCRIBERS & PROPERTY NOTIFICATIONS PERSISTENCE
// =============================================================================

const SUBSCRIBERS_FILE_PATH = path.join(process.cwd(), "data", "telegram_users.json");
const NOTIFICATIONS_FILE_PATH = path.join(process.cwd(), "data", "telegram_property_notifications.json");

async function readLocalSubscribers(): Promise<TelegramSubscriber[]> {
  try {
    if (!fs.existsSync(SUBSCRIBERS_FILE_PATH)) return [];
    const raw = await fs.promises.readFile(SUBSCRIBERS_FILE_PATH, "utf8");
    return JSON.parse(raw) as TelegramSubscriber[];
  } catch {
    return [];
  }
}

async function writeLocalSubscribers(users: TelegramSubscriber[]): Promise<void> {
  try {
    const dir = path.dirname(SUBSCRIBERS_FILE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const temp = `${SUBSCRIBERS_FILE_PATH}.tmp.${Date.now()}`;
    await fs.promises.writeFile(temp, JSON.stringify(users, null, 2), "utf8");
    await fs.promises.rename(temp, SUBSCRIBERS_FILE_PATH);
  } catch (e) {
    console.error("[TelegramServer] writeLocalSubscribers error:", e);
  }
}

async function readLocalNotifications(): Promise<TelegramPropertyNotificationRecord[]> {
  try {
    if (!fs.existsSync(NOTIFICATIONS_FILE_PATH)) return [];
    const raw = await fs.promises.readFile(NOTIFICATIONS_FILE_PATH, "utf8");
    return JSON.parse(raw) as TelegramPropertyNotificationRecord[];
  } catch {
    return [];
  }
}

async function writeLocalNotifications(records: TelegramPropertyNotificationRecord[]): Promise<void> {
  try {
    const dir = path.dirname(NOTIFICATIONS_FILE_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const temp = `${NOTIFICATIONS_FILE_PATH}.tmp.${Date.now()}`;
    await fs.promises.writeFile(temp, JSON.stringify(records, null, 2), "utf8");
    await fs.promises.rename(temp, NOTIFICATIONS_FILE_PATH);
  } catch (e) {
    console.error("[TelegramServer] writeLocalNotifications error:", e);
  }
}

export interface UpsertTelegramUserInput {
  id: number;
  username?: string | null;
  first_name?: string | null;
  last_name?: string | null;
  phone?: string | null;
  language_code?: string | null;
  language?: "uz" | "ru";
  notifications_enabled?: boolean;
  registered_at?: string | null;
  last_welcome_message_id?: number | null;
  last_reg_message_id?: number | null;
}

/**
 * Register or update a Telegram user upon /start or contact registration.
 * Idempotent: updates existing user, preserves phone/registration, enables notifications.
 */
export async function upsertTelegramUser(
  user: UpsertTelegramUserInput
): Promise<TelegramSubscriber> {
  const lang: "uz" | "ru" =
    user.language || (user.language_code?.toLowerCase().startsWith("ru") ? "ru" : "uz");
  const now = new Date().toISOString();
  const normalizedPhone = user.phone ? normalizePhoneNumber(user.phone) : undefined;

  let subscriber: TelegramSubscriber = {
    telegram_user_id: user.id,
    username: user.username || undefined,
    first_name: user.first_name || undefined,
    last_name: user.last_name || undefined,
    phone: normalizedPhone,
    language: lang,
    notifications_enabled: user.notifications_enabled !== undefined ? user.notifications_enabled : true,
    registered_at: user.registered_at || (normalizedPhone ? now : undefined),
    is_registered: Boolean(normalizedPhone || user.registered_at),
    last_welcome_message_id: user.last_welcome_message_id !== undefined ? (user.last_welcome_message_id || undefined) : undefined,
    last_reg_message_id: user.last_reg_message_id !== undefined ? (user.last_reg_message_id || undefined) : undefined,
    created_at: now,
    updated_at: now,
  };

  if (isSupabaseConfigured) {
    // 1. Attempt update/insert into telegram_users table in Supabase
    try {
      const { data: existing, error: fetchErr } = await supabaseAdmin
        .from("telegram_users")
        .select("*")
        .eq("telegram_user_id", user.id)
        .single();

      if (!fetchErr && existing) {
        const effectivePhone = normalizedPhone || existing.phone || undefined;
        const effectiveRegAt = user.registered_at || existing.registered_at || (effectivePhone ? now : undefined);
        subscriber = {
          telegram_user_id: user.id,
          username: user.username || existing.username || undefined,
          first_name: user.first_name || existing.first_name || undefined,
          last_name: user.last_name || existing.last_name || undefined,
          phone: effectivePhone,
          language: user.language || existing.language || lang,
          // Respect a previous mute: only an explicit value may change it.
          notifications_enabled:
            user.notifications_enabled !== undefined
              ? user.notifications_enabled
              : existing.notifications_enabled ?? true,
          registered_at: effectiveRegAt,
          is_registered: Boolean(effectivePhone || effectiveRegAt),
          last_welcome_message_id: user.last_welcome_message_id !== undefined ? (user.last_welcome_message_id || undefined) : undefined,
          last_reg_message_id: user.last_reg_message_id !== undefined ? (user.last_reg_message_id || undefined) : undefined,
          created_at: existing.created_at || now,
          updated_at: now,
        };

        await supabaseAdmin
          .from("telegram_users")
          .update({
            username: subscriber.username || null,
            first_name: subscriber.first_name || null,
            last_name: subscriber.last_name || null,
            phone: subscriber.phone || null,
            language: subscriber.language,
            notifications_enabled: subscriber.notifications_enabled,
            registered_at: subscriber.registered_at || null,
            updated_at: now,
          })
          .eq("telegram_user_id", user.id);
      } else {
        await supabaseAdmin.from("telegram_users").upsert(
          {
            telegram_user_id: user.id,
            username: subscriber.username || null,
            first_name: subscriber.first_name || null,
            last_name: subscriber.last_name || null,
            phone: subscriber.phone || null,
            language: subscriber.language,
            notifications_enabled: true,
            registered_at: subscriber.registered_at || null,
            created_at: now,
            updated_at: now,
          },
          { onConflict: "telegram_user_id" }
        );
      }
    } catch (err: any) {
      console.warn("[TelegramServer] Supabase telegram_users upsert notice:", err?.message);
    }

    // 2. Also persist in Supabase app_settings (guaranteed available across all Vercel Lambdas).
    // Atomic compare-and-swap: concurrent registrations must not overwrite each other.
    const baseSubscriber = subscriber;
    try {
      await mutateAppSetting<TelegramSubscriber[]>(supabaseAdmin, TELEGRAM_USERS_REGISTRY_KEY, (current) => {
        const list: TelegramSubscriber[] = Array.isArray(current) ? [...current] : [];
        const existingIdx = list.findIndex(
          (u) => Number(u.telegram_user_id) === Number(user.id)
        );

        if (existingIdx !== -1) {
          const existingItem = list[existingIdx];
          const effectivePhone = normalizedPhone !== undefined ? (normalizedPhone || undefined) : existingItem.phone;
          const effectiveRegAt = user.registered_at || existingItem.registered_at || (effectivePhone ? now : undefined);
          list[existingIdx] = {
            ...existingItem,
            username: user.username !== undefined ? (user.username || undefined) : existingItem.username,
            first_name: user.first_name !== undefined ? (user.first_name || undefined) : existingItem.first_name,
            last_name: user.last_name !== undefined ? (user.last_name || undefined) : existingItem.last_name,
            phone: effectivePhone,
            language: user.language || existingItem.language || lang,
            notifications_enabled: user.notifications_enabled !== undefined ? user.notifications_enabled : existingItem.notifications_enabled,
            registered_at: effectiveRegAt,
            is_registered: Boolean(effectivePhone || effectiveRegAt),
            last_welcome_message_id: user.last_welcome_message_id !== undefined ? (user.last_welcome_message_id || undefined) : existingItem.last_welcome_message_id,
            last_reg_message_id: user.last_reg_message_id !== undefined ? (user.last_reg_message_id || undefined) : existingItem.last_reg_message_id,
            updated_at: now,
          };
          subscriber = list[existingIdx];
        } else {
          subscriber = baseSubscriber;
          list.push(subscriber);
        }
        return list;
      });
    } catch (e: any) {
      console.warn("[TelegramServer] Supabase app_settings upsert notice:", e?.message);
    }
  }

  // 3. Mirror to local file only when Supabase is not configured (local dev).
  // In production the filesystem is read-only and this only added latency.
  if (!isSupabaseConfigured) try {
    const localList = await readLocalSubscribers();
    const existingIdx = localList.findIndex((u) => u.telegram_user_id === user.id);
    if (existingIdx !== -1) {
      const existingItem = localList[existingIdx];
      const effectivePhone = normalizedPhone || existingItem.phone;
      const effectiveRegAt = user.registered_at || existingItem.registered_at || (effectivePhone ? now : undefined);
      localList[existingIdx] = {
        ...existingItem,
        username: user.username || existingItem.username,
        first_name: user.first_name || existingItem.first_name,
        last_name: user.last_name || existingItem.last_name,
        phone: effectivePhone,
        language: user.language || existingItem.language || lang,
        notifications_enabled: true,
        registered_at: effectiveRegAt,
        is_registered: Boolean(effectivePhone || effectiveRegAt),
        updated_at: now,
      };
      subscriber = localList[existingIdx];
    } else {
      localList.push(subscriber);
    }
    await writeLocalSubscribers(localList);
  } catch {}

  return subscriber;
}

/**
 * Toggle notifications on or off for a user.
 */
export async function setTelegramUserNotifications(
  telegramUserId: number,
  enabled: boolean
): Promise<boolean> {
  const now = new Date().toISOString();

  if (isSupabaseConfigured) {
    try {
      await supabaseAdmin
        .from("telegram_users")
        .update({
          notifications_enabled: enabled,
          updated_at: now,
        })
        .eq("telegram_user_id", telegramUserId);
    } catch (err: any) {
      console.warn("[TelegramServer] Supabase set notifications error:", err?.message);
    }

    try {
      await mutateAppSetting<TelegramSubscriber[]>(supabaseAdmin, TELEGRAM_USERS_REGISTRY_KEY, (current) => {
        if (!Array.isArray(current)) return undefined;
        return current.map((u) =>
          Number(u.telegram_user_id) === Number(telegramUserId)
            ? { ...u, notifications_enabled: enabled, updated_at: now }
            : u
        );
      });
    } catch (e: any) {
      console.warn("[TelegramServer] Registry notifications update notice:", e?.message);
    }
  }

  // Local file mirror only in local/dev mode (read-only filesystem in production).
  if (!isSupabaseConfigured) {
    const localList = await readLocalSubscribers();
    const target = localList.find((u) => u.telegram_user_id === telegramUserId);
    if (target) {
      target.notifications_enabled = enabled;
      target.updated_at = now;
    } else {
      localList.push({
        telegram_user_id: telegramUserId,
        language: "uz",
        notifications_enabled: enabled,
        created_at: now,
        updated_at: now,
      });
    }
    await writeLocalSubscribers(localList);
  }
  return true;
}

/**
 * Retrieve a single Telegram subscriber.
 */
export async function getTelegramUser(telegramUserId: number): Promise<TelegramSubscriber | null> {
  if (isSupabaseConfigured) {
    let dbUser: TelegramSubscriber | null = null;
    try {
      const { data, error } = await supabaseAdmin
        .from("telegram_users")
        .select("*")
        .eq("telegram_user_id", telegramUserId)
        .single();
      if (!error && data) {
        dbUser = data as TelegramSubscriber;
      }
    } catch {}

    let registryUser: TelegramSubscriber | null = null;
    try {
      const { data: regData } = await supabaseAdmin
        .from("app_settings")
        .select("value")
        .eq("key", "telegram_users_registry")
        .single();
      if (Array.isArray(regData?.value)) {
        registryUser =
          (regData.value as TelegramSubscriber[]).find(
            (u) => Number(u.telegram_user_id) === Number(telegramUserId)
          ) || null;
      }
    } catch {}

    if (dbUser || registryUser) {
      const phone = dbUser?.phone || registryUser?.phone;
      const registeredAt = dbUser?.registered_at || registryUser?.registered_at;
      return {
        ...(registryUser || {}),
        ...(dbUser || {}),
        phone,
        language: dbUser?.language || registryUser?.language || "uz",
        is_registered: Boolean(phone),
        registered_at: registeredAt,
        notifications_enabled:
          dbUser?.notifications_enabled !== undefined
            ? dbUser.notifications_enabled
            : registryUser?.notifications_enabled !== undefined
            ? registryUser.notifications_enabled
            : true,
        last_welcome_message_id: registryUser?.last_welcome_message_id || dbUser?.last_welcome_message_id,
        last_reg_message_id: registryUser?.last_reg_message_id || dbUser?.last_reg_message_id,
      } as TelegramSubscriber;
    }
  }

  const localList = await readLocalSubscribers();
  const local = localList.find((u) => u.telegram_user_id === telegramUserId) || null;
  if (local) {
    return {
      ...local,
      is_registered: Boolean(local.phone),
    };
  }
  return null;
}

/**
 * Check if a Telegram user is registered (has valid phone number in registry)
 */
export async function isTelegramUserRegistered(telegramUserId: number): Promise<{
  is_registered: boolean;
  user: TelegramSubscriber | null;
}> {
  const user = await getTelegramUser(telegramUserId);
  const is_registered = Boolean(user && user.phone);
  return { is_registered, user };
}

/**
 * Retrieve all subscribers eligible to receive property notifications.
 */
export async function getEligibleNotificationSubscribers(): Promise<TelegramSubscriber[]> {
  const userMap = new Map<number, TelegramSubscriber>();

  if (isSupabaseConfigured) {
    // 1. Check telegram_users table in Supabase
    try {
      const { data, error } = await supabaseAdmin
        .from("telegram_users")
        .select("*")
        .eq("notifications_enabled", true);
      if (!error && Array.isArray(data)) {
        for (const u of data) {
          if (u.notifications_enabled === true || String(u.notifications_enabled) === "true") {
            userMap.set(Number(u.telegram_user_id), u as TelegramSubscriber);
          }
        }
      }
    } catch (err: any) {
      console.warn(
        "[TelegramServer] Supabase telegram_users getEligibleNotificationSubscribers notice:",
        err?.message
      );
    }

    // 2. Check Supabase app_settings registry
    try {
      const { data: regData, error: regErr } = await supabaseAdmin
        .from("app_settings")
        .select("value")
        .eq("key", "telegram_users_registry")
        .single();

      if (!regErr && Array.isArray(regData?.value)) {
        for (const u of regData.value) {
          if (u.notifications_enabled === true || String(u.notifications_enabled) === "true") {
            const id = Number(u.telegram_user_id);
            const existing = userMap.get(id);
            if (!existing || (u.phone && !existing.phone)) {
              userMap.set(id, u as TelegramSubscriber);
            }
          }
        }
      }
    } catch (e: any) {
      console.warn("[TelegramServer] Supabase registry check notice:", e?.message);
    }
  }

  // 3. If any users found in Supabase (canonical), return them
  if (userMap.size > 0) {
    return Array.from(userMap.values());
  }

  // 4. Local dev fallback only if Supabase is completely empty or offline
  const localList = await readLocalSubscribers();
  return localList.filter((u) => u.notifications_enabled === true);
}

/**
 * Check if a notification for property has already been successfully sent to user.
 */
export async function hasNotificationBeenSent(
  propertyId: string,
  telegramUserId: number
): Promise<boolean> {
  if (isSupabaseConfigured) {
    try {
      const { data, error } = await supabaseAdmin
        .from("telegram_property_notifications")
        .select("id, status")
        .eq("property_id", propertyId)
        .eq("telegram_user_id", telegramUserId)
        .single();
      if (!error && data && data.status === "sent") {
        return true;
      }
    } catch {}

    try {
      const { data: logData } = await supabaseAdmin
        .from("app_settings")
        .select("value")
        .eq("key", "telegram_notifications_log")
        .single();
      if (Array.isArray(logData?.value)) {
        const match = (logData.value as TelegramPropertyNotificationRecord[]).some(
          (r) =>
            r.property_id === propertyId &&
            Number(r.telegram_user_id) === Number(telegramUserId) &&
            r.status === "sent"
        );
        if (match) return true;
      }
    } catch {}
  }

  const localRecords = await readLocalNotifications();
  return localRecords.some(
    (r) => r.property_id === propertyId && r.telegram_user_id === telegramUserId && r.status === "sent"
  );
}

/**
 * Record the delivery result of a property notification.
 */
export async function recordTelegramNotification(record: {
  property_id: string;
  telegram_user_id: number;
  status: "pending" | "sent" | "failed" | "blocked";
  telegram_message_id?: number;
  error_message?: string;
}): Promise<TelegramPropertyNotificationRecord> {
  const now = new Date().toISOString();
  const entry: TelegramPropertyNotificationRecord = {
    id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
    property_id: record.property_id,
    telegram_user_id: record.telegram_user_id,
    status: record.status,
    telegram_message_id: record.telegram_message_id,
    error_message: record.error_message,
    sent_at: record.status === "sent" ? now : undefined,
    created_at: now,
  };

  if (isSupabaseConfigured) {
    try {
      await supabaseAdmin.from("telegram_property_notifications").upsert(
        {
          property_id: entry.property_id,
          telegram_user_id: entry.telegram_user_id,
          status: entry.status,
          telegram_message_id: entry.telegram_message_id || null,
          error_message: entry.error_message || null,
          sent_at: entry.sent_at || null,
          created_at: entry.created_at,
        },
        { onConflict: "property_id,telegram_user_id" }
      );
    } catch (err: any) {
      console.warn("[TelegramServer] Supabase record notification error:", err?.message);
    }

    try {
      await mutateAppSetting<TelegramPropertyNotificationRecord[]>(
        supabaseAdmin,
        "telegram_notifications_log",
        (current) => {
          const logs: TelegramPropertyNotificationRecord[] = Array.isArray(current) ? [...current] : [];
          const idx = logs.findIndex(
            (r) =>
              r.property_id === entry.property_id &&
              Number(r.telegram_user_id) === Number(entry.telegram_user_id)
          );
          if (idx !== -1) {
            logs[idx] = entry;
          } else {
            logs.push(entry);
          }
          return logs;
        }
      );
    } catch (e: any) {
      console.warn("[TelegramServer] Notification log update notice:", e?.message);
    }
  }

  // Local mirror only in local/dev mode (read-only filesystem in production).
  if (!isSupabaseConfigured) {
    const localList = await readLocalNotifications();
    const existingIdx = localList.findIndex(
      (r) => r.property_id === record.property_id && r.telegram_user_id === record.telegram_user_id
    );
    if (existingIdx !== -1) {
      localList[existingIdx] = {
        ...localList[existingIdx],
        ...entry,
      };
    } else {
      localList.push(entry);
    }
    await writeLocalNotifications(localList);
  }

  return entry;
}

/**
 * Get notification statistics for a specific property.
 */
export async function getTelegramNotificationStats(
  propertyId: string,
  channelStatus: "not_published" | "published" | "error" = "not_published",
  channelPostId?: number
): Promise<TelegramPropertyNotificationStats> {
  let records: TelegramPropertyNotificationRecord[] = [];

  if (isSupabaseConfigured) {
    try {
      const { data, error } = await supabaseAdmin
        .from("telegram_property_notifications")
        .select("*")
        .eq("property_id", propertyId);
      if (!error && Array.isArray(data) && data.length > 0) {
        records = data as TelegramPropertyNotificationRecord[];
      }
    } catch {}

    if (records.length === 0) {
      try {
        const { data: logData } = await supabaseAdmin
          .from("app_settings")
          .select("value")
          .eq("key", "telegram_notifications_log")
          .single();
        if (Array.isArray(logData?.value)) {
          records = (logData.value as TelegramPropertyNotificationRecord[]).filter(
            (r) => r.property_id === propertyId
          );
        }
      } catch {}
    }
  }

  if (records.length === 0) {
    const localList = await readLocalNotifications();
    records = localList.filter((r) => r.property_id === propertyId);
  }

  let sentCount = 0;
  let failedCount = 0;
  let blockedCount = 0;
  let lastSentAt: string | undefined = undefined;

  for (const r of records) {
    if (r.status === "sent") {
      sentCount++;
      if (!lastSentAt || (r.sent_at && r.sent_at > lastSentAt)) {
        lastSentAt = r.sent_at;
      }
    } else if (r.status === "blocked") {
      blockedCount++;
    } else if (r.status === "failed") {
      failedCount++;
    }
  }

  return {
    property_id: propertyId,
    channel_status: channelStatus,
    channel_post_id: channelPostId,
    total_recipients: records.length,
    sent_count: sentCount,
    failed_count: failedCount,
    blocked_count: blockedCount,
    last_sent_at: lastSentAt,
  };
}

/**
 * Send photo with caption and inline keyboard to Telegram chat.
 * Supports both URL string and direct Buffer / Uint8Array binary upload (multipart/form-data).
 */
export async function sendTelegramPhoto(
  chatId: number | string,
  photo: string | Buffer | Uint8Array,
  caption: string,
  replyMarkup?: any,
  botToken?: string,
  contentType: string = "image/jpeg",
  parseMode?: "HTML"
): Promise<{ ok: boolean; result?: any; description?: string; error_code?: number; http_status?: number }> {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  try {
    let response: Response;

    if (typeof photo === "string") {
      response = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          photo: photo,
          caption: caption,
          ...(parseMode ? { parse_mode: parseMode } : {}),
          reply_markup: replyMarkup,
        }),
      });
    } else {
      // Direct binary buffer upload via multipart/form-data
      const formData = new FormData();
      formData.append("chat_id", String(chatId));
      formData.append(
        "photo",
        new Blob([photo as any], { type: contentType || "image/jpeg" }),
        "property_photo.jpg"
      );
      formData.append("caption", caption);
      if (parseMode) formData.append("parse_mode", parseMode);
      if (replyMarkup) {
        formData.append(
          "reply_markup",
          typeof replyMarkup === "string" ? replyMarkup : JSON.stringify(replyMarkup)
        );
      }

      response = await fetch(`https://api.telegram.org/bot${token}/sendPhoto`, {
        method: "POST",
        body: formData,
      });
    }

    const data = await response.json();
    return {
      ...data,
      http_status: response.status,
    };
  } catch (err: any) {
    return { ok: false, description: err?.message || "Network error", http_status: 0 };
  }
}

/**
 * Send direct text message with optional inline keyboard to Telegram chat.
 */
export async function sendTelegramDirectMessage(
  chatId: number | string,
  text: string,
  replyMarkup?: any,
  botToken?: string,
  parseMode?: "HTML"
): Promise<{ ok: boolean; result?: any; description?: string; error_code?: number; http_status?: number }> {
  const token = botToken || process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("TELEGRAM_BOT_TOKEN is not configured");

  try {
    const response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text: text,
        ...(parseMode ? { parse_mode: parseMode } : {}),
        reply_markup: replyMarkup,
      }),
    });

    const data = await response.json();
    return {
      ...data,
      http_status: response.status,
    };
  } catch (err: any) {
    return { ok: false, description: err?.message || "Network error", http_status: 0 };
  }
}

