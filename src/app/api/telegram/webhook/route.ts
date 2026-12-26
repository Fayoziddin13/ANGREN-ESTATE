import { NextRequest, NextResponse } from "next/server";
import {
  sendTelegramWelcomeMessage,
  editTelegramWelcomeMessage,
  answerTelegramCallback,
  sendTelegramAppMessage,
  sendTelegramArizaPromptMessage,
  upsertTelegramUser,
  setTelegramUserNotifications,
  getTelegramUser,
  isTelegramUserRegistered,
  sendContactRequestMessage,
  sendRegistrationSuccessMessage,
  sendTelegramDirectMessage,
  deleteTelegramMessage,
  normalizePhoneNumber,
} from "@/lib/telegramServer";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { sendApplicationToAdminTelegram } from "@/lib/telegramNotifications";
import { resolveCustomerAccountViaRpc } from "@/lib/customerAuth";
import { attachPendingTelegramReferral, captureTelegramReferral, qualifyReferralRegistration } from "@/lib/monetization/referrals";
import {
  completeTelegramChallengeFromBot,
  savePendingTelegramNonce,
  popPendingTelegramNonce,
} from "@/lib/telegramAuthChallenge";
import {
  isAuthenticTelegramWebhookRequest,
  TELEGRAM_SECRET_HEADER,
} from "@/lib/telegramWebhookSecret";
import type { TelegramSubscriber } from "@/lib/types";
import {
  isIntakeCallbackData,
  routeIntakeAfterRegistration,
  routeIntakeCallback,
  routeIntakeMessage,
} from "@/lib/aiImport/telegramIntake";

import {
  isSiteListingCallback,
  routeSiteListingCallback,
  routeSiteListingMessage,
  routeSiteListingRegistration,
} from "@/lib/telegramListingForm";

export const dynamic = "force-dynamic";
/** A step of the «Telegram orqali ariza» flow sends and deletes several messages. */
export const maxDuration = 60;

// Per-instance memory of recently processed update_ids (bounded).
const recentUpdateIds = new Map<number, number>();
const RECENT_UPDATE_TTL_MS = 10 * 60 * 1000;
const RECENT_UPDATE_MAX = 1000;

function wasUpdateRecentlyProcessed(updateId: number): boolean {
  const now = Date.now();
  const seenAt = recentUpdateIds.get(updateId);
  if (seenAt && now - seenAt < RECENT_UPDATE_TTL_MS) return true;

  recentUpdateIds.set(updateId, now);
  if (recentUpdateIds.size > RECENT_UPDATE_MAX) {
    for (const [id, ts] of recentUpdateIds) {
      if (now - ts >= RECENT_UPDATE_TTL_MS || recentUpdateIds.size > RECENT_UPDATE_MAX) {
        recentUpdateIds.delete(id);
      } else {
        break;
      }
    }
  }
  return false;
}

export async function GET() {
  const isConfigured = Boolean(process.env.TELEGRAM_BOT_TOKEN);
  return NextResponse.json({
    status: "ok",
    service: "ANGREN ESTATE Telegram Webhook",
    bot_configured: isConfigured,
    timestamp: new Date().toISOString(),
  });
}

export async function POST(req: NextRequest) {
  try {
    const token = process.env.TELEGRAM_BOT_TOKEN;
    if (!token) {
      console.warn("[Telegram Webhook] TELEGRAM_BOT_TOKEN is not configured");
      return NextResponse.json({ ok: false, error: "Bot not configured" }, { status: 503 });
    }

    // Reject anything that is not a genuine Telegram delivery (Bot API secret_token).
    // Telegram keeps undelivered updates queued, so a non-2xx here loses nothing while
    // the webhook is being re-registered with the secret.
    if (!isAuthenticTelegramWebhookRequest(req.headers.get(TELEGRAM_SECRET_HEADER), token)) {
      console.warn("[Telegram Webhook] Rejected request without a valid secret token header");
      return NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }

    const update = await req.json();
    const siteUrl = "https://angrenestate.uz";

    // Telegram re-delivers an update when our response is slow; skip ones this
    // instance already processed so users don't get duplicate replies/leads.
    if (typeof update?.update_id === "number" && wasUpdateRecentlyProcessed(update.update_id)) {
      return NextResponse.json({ ok: true, duplicate: true });
    }

    // 1. Handle callback_query
    if (update?.callback_query) {
      const cb = update.callback_query;
      const data = cb.data;
      const chatId = cb.message?.chat?.id;
      const messageId = cb.message?.message_id;
      const fromUser = cb.from;

      // A. Mute Notifications
      if (data === "mute_notif") {
        const userId = fromUser?.id || chatId;
        if (userId) {
          await setTelegramUserNotifications(userId, false);
          const lang = fromUser?.language_code?.toLowerCase().startsWith("ru") ? "ru" : "uz";
          const alertMsg =
            lang === "ru"
              ? "🔕 Уведомления отключены.\nЧтобы включить снова, отправьте /start."
              : "🔕 Bildirishnomalar o‘chirildi.\nQayta yoqish uchun /start yuboring.";
          await answerTelegramCallback(cb.id, token, alertMsg, true);
        } else {
          await answerTelegramCallback(cb.id, token);
        }
        return NextResponse.json({ ok: true });
      }

      // B. Unmute Notifications
      if (data === "unmute_notif") {
        const userId = fromUser?.id || chatId;
        if (userId) {
          await setTelegramUserNotifications(userId, true);
          const lang = fromUser?.language_code?.toLowerCase().startsWith("ru") ? "ru" : "uz";
          const alertMsg =
            lang === "ru"
              ? "🔔 Уведомления включены."
              : "🔔 Bildirishnomalar yoqildi.";
          await answerTelegramCallback(cb.id, token, alertMsg, true);
        } else {
          await answerTelegramCallback(cb.id, token);
        }
        return NextResponse.json({ ok: true });
      }

      // C. Start Registration
      if (data === "start_registration" || data === "register") {
        await answerTelegramCallback(cb.id, token);
        const existing = fromUser?.id ? await getTelegramUser(fromUser.id) : null;
        const lang =
          existing?.language ||
          (fromUser?.language_code?.toLowerCase().startsWith("ru") ? "ru" : "uz");
        if (chatId) {
          await sendContactRequestMessage(chatId, lang, token);
        }
        return NextResponse.json({ ok: true });
      }

      // New applications in the native bot use the same form/price pipeline as the site.
      if (isSiteListingCallback(data)) {
        await Promise.all([
          answerTelegramCallback(cb.id, token).catch(()=>undefined),
          chatId && cb.message?.chat?.type === "private" ? routeSiteListingCallback(chatId, fromUser, data, cb.id) : undefined,
        ]);
        return NextResponse.json({ ok: true });
      }

      // Existing in-progress AI intake callbacks continue unchanged.
      if (isIntakeCallbackData(data)) {
        await answerTelegramCallback(cb.id, token);
        if (chatId && cb.message?.chat?.type === "private") {
          await routeIntakeCallback(chatId, fromUser, data);
        }
        return NextResponse.json({ ok: true });
      }

      // D. Language Switcher (lang_ru / lang_uz)
      await answerTelegramCallback(cb.id, token);
      if (chatId && messageId && (data === "lang_ru" || data === "lang_uz")) {
        const targetLang = data === "lang_ru" ? "ru" : "uz";
        if (fromUser?.id) {
          await upsertTelegramUser({
            id: fromUser.id,
            username: fromUser.username,
            first_name: fromUser.first_name,
            language: targetLang,
            last_welcome_message_id: messageId,
          });
        }
        await editTelegramWelcomeMessage(chatId, messageId, targetLang, token, siteUrl);
      }

      return NextResponse.json({ ok: true });
    }

    // 2. Handle messages
    const message = update?.message || update?.edited_message;
    if (message && message.chat) {
      const chatId = message.chat.id;
      const fromUser = message.from;
      const senderId = fromUser?.id;
      const langCode = fromUser?.language_code || "uz";

      // A. Handle Contact message (Telegram ReplyKeyboardButton request_contact)
      if (message.contact) {
        const contact = message.contact;

        // Security Check: contact.user_id must strictly match message.from.id
        if (!contact.user_id || Number(contact.user_id) !== Number(senderId)) {
          const existing = senderId ? await getTelegramUser(senderId) : null;
          const lang =
            existing?.language ||
            (langCode.toLowerCase().startsWith("ru") ? "ru" : "uz");
          const warningText =
            lang === "ru"
              ? "⚠️ Для регистрации отправьте собственный номер телефона с помощью кнопки «📱 Отправить номер телефона» ниже."
              : "⚠️ Ro‘yxatdan o‘tish uchun faqat o‘zingizning telefon raqamingizni pastdagi «📱 Telefon raqamimni yuborish» tugmasi orqali yuboring.";

          await sendTelegramDirectMessage(chatId, warningText, {
            keyboard: [
              [
                {
                  text: lang === "ru" ? "📱 Отправить номер телефона" : "📱 Telefon raqamimni yuborish",
                  request_contact: true,
                },
              ],
            ],
            resize_keyboard: true,
            one_time_keyboard: true,
          });
          return NextResponse.json({ ok: true });
        }

        // Valid contact from user
        const phone = normalizePhoneNumber(contact.phone_number || "");

        const existingUser = senderId ? await getTelegramUser(senderId) : null;
        const userLang: "uz" | "ru" =
          existingUser?.language ||
          (langCode.toLowerCase().startsWith("ru") ? "ru" : "uz");
        const now = new Date().toISOString();

        // Clean up temporary messages:
        // Delete old registration prompt if one existed
        if (existingUser?.last_reg_message_id) {
          await deleteTelegramMessage(chatId, existingUser.last_reg_message_id, token);
        }
        // Also delete old welcome message if one existed
        if (existingUser?.last_welcome_message_id) {
          await deleteTelegramMessage(chatId, existingUser.last_welcome_message_id, token);
        }

        // Send registration completion (with remove_keyboard) AND immediately send Welcome message with 2 buttons
        // User does NOT need to press /start again!
        const regResult = await sendRegistrationSuccessMessage(chatId, userLang, token, siteUrl);

        // Persist user with phone, registered_at, and tracked welcome message id
        await upsertTelegramUser({
          id: senderId,
          username: fromUser?.username || null,
          first_name: contact.first_name || fromUser?.first_name || null,
          last_name: contact.last_name || fromUser?.last_name || null,
          phone: phone,
          language: userLang,
          notifications_enabled: true,
          registered_at: existingUser?.registered_at || now,
          last_welcome_message_id: regResult.welcomeMessageId || null,
          last_reg_message_id: null,
        });

        // Sync to canonical customer_accounts via RPC (phone_verified = true because contact.user_id === senderId)
        const contactFullName =
          [contact.first_name || fromUser?.first_name, contact.last_name || fromUser?.last_name]
            .filter(Boolean)
            .join(" ") ||
          fromUser?.username ||
          "Telegram User";

        try {
          const account = await resolveCustomerAccountViaRpc({
            provider: "telegram",
            subject: String(senderId),
            phoneE164: phone,
            phoneVerified: true,
            telegramUsername: fromUser?.username || null,
            displayName: contactFullName,
          });
          // A referral link opened before registration (/start ref_<code>) is attached now that
          // the account exists. The database refuses self / old / existing-customer referrals.
          if (account?.accountId && senderId) {
            await attachPendingTelegramReferral(Number(senderId), account.accountId);
            // A visitor who came through a referral link counts once the phone is shared.
            await qualifyReferralRegistration(account.accountId);
          }
        } catch (syncErr) {
          console.warn("[Telegram Webhook] customer_accounts sync warning:", syncErr);
        }

        // Complete any pending web login / account linking challenge initiated before contact share
        try {
          const pendingStartParam = await popPendingTelegramNonce(senderId);
          if (pendingStartParam) {
            const challengeRes = await completeTelegramChallengeFromBot({
              startParam: pendingStartParam,
              tgUserId: senderId,
              tgUsername: fromUser?.username || null,
              displayName: contactFullName,
              phone,
            });
            if (challengeRes.ok) {
              const confirmMsg =
                challengeRes.purpose === "link_telegram_to_google"
                  ? userLang === "ru"
                    ? "🔗 Ваш Telegram-аккаунт привязан. Вернитесь на сайт."
                    : "🔗 Telegram hisobingiz bog‘landi. Saytga qayting."
                  : userLang === "ru"
                  ? "✅ Вход на сайт подтверждён! Вернитесь в браузер."
                  : "✅ Saytga kirish tasdiqlandi! Brauzerga qayting.";
              await sendTelegramDirectMessage(chatId, confirmMsg, undefined, token);
            }
          }
        } catch (chErr) {
          console.warn("[Telegram Webhook] Pending challenge completion warning:", chErr);
        }

        // Contact Share is registration, not a second listing application.
        if (message.chat.type === "private" && await routeSiteListingRegistration(chatId, fromUser)) {
          return NextResponse.json({ ok: true });
        }

        // Record lead in public.leads and notify admin bot
        try {
          const contactName =
            [contact.first_name, contact.last_name].filter(Boolean).join(" ") ||
            fromUser?.first_name ||
            fromUser?.username ||
            "Telegram foydalanuvchisi";

          const windowStart = new Date(Date.now() - 60000).toISOString();

          // Deduplicate within 60s
          const { data: existingLeads } = await supabaseAdmin
            .from("leads")
            .select("id")
            .eq("type", "telegram")
            .eq("client_phone", phone)
            .gte("created_at", windowStart)
            .limit(1);

          if (!existingLeads || existingLeads.length === 0) {
            await supabaseAdmin.from("leads").insert([
              {
                property_id: null,
                realtor_id: null,
                type: "telegram",
                status: "new",
                property_title: "Telegram bot orqali murojaat (Kontakt)",
                property_slug: "telegram-kontakt",
                client_name: contactName,
                client_phone: phone,
                message: "Foydalanuvchi Telegram bot orqali kontaktini yubordi va ro‘yxatdan o‘tdi.",
                notes: null,
                device: "Telegram App",
                traffic_source: "Telegram",
                ip_hash: `tg_${senderId}`,
                metadata: {
                  source: "Telegram Bot",
                  telegram_username: fromUser?.username || null,
                  telegram_user_id: senderId || null,
                  registration_step: "contact_shared",
                },
                created_at: now,
                updated_at: now,
              },
            ]);

            await sendApplicationToAdminTelegram({
              client_name: contactName,
              client_phone: phone,
              source: "Telegram Bot",
              description: "Foydalanuvchi Telegram bot orqali kontaktini yubordi va ro‘yxatdan o‘tdi.",
              telegram_username: fromUser?.username || null,
              telegram_user_id: senderId || null,
              created_at: now,
            });
          }
        } catch (leadErr: any) {
          console.warn("[Telegram Webhook] Lead creation error on contact share:", leadErr?.message || leadErr);
        }

        // An application started from «📲 Telegram orqali ariza qoldirish» before registration continues now.
        await routeIntakeAfterRegistration(chatId, fromUser);

        return NextResponse.json({ ok: true });
      }

      if (await routeSiteListingMessage(message, !update?.message)) {
        return NextResponse.json({ ok: true });
      }

      // A2. Existing AI intake application: answers, Instagram links,
      // photos / videos and map points go to the AI import flow. /commands fall through.
      if (await routeIntakeMessage(message, { edited: !update?.message })) {
        return NextResponse.json({ ok: true });
      }

      // B. Handle Text messages
      const text = (message.text || "").trim();

      // Check for registration text triggers
      if (
        text.startsWith("/register") ||
        text.toLowerCase() === "регистрация" ||
        text.toLowerCase() === "ro‘yxatdan o‘tish" ||
        text.toLowerCase() === "ro'yxatdan o'tish" ||
        text.toLowerCase() === "royxatdan otish"
      ) {
        const existing = senderId ? await getTelegramUser(senderId) : null;
        const isReg = Boolean(existing?.phone);
        const lang =
          existing?.language ||
          (langCode.toLowerCase().startsWith("ru") ? "ru" : "uz");

        if (isReg) {
          // Already registered: show welcome message, do NOT ask for contact again
          if (existing?.last_welcome_message_id) {
            await deleteTelegramMessage(chatId, existing.last_welcome_message_id, token);
          }
          if (existing?.last_reg_message_id) {
            await deleteTelegramMessage(chatId, existing.last_reg_message_id, token);
          }
          const welcomeRes = await sendTelegramWelcomeMessage(chatId, lang, token, siteUrl);
          if (senderId) {
            await upsertTelegramUser({
              id: senderId,
              language: lang,
              last_welcome_message_id: welcomeRes.result?.message_id || null,
              last_reg_message_id: null,
            });
          }
        } else {
          // Unregistered: delete old prompt if exists and send fresh contact request
          if (existing?.last_reg_message_id) {
            await deleteTelegramMessage(chatId, existing.last_reg_message_id, token);
          }
          const promptRes = await sendContactRequestMessage(chatId, lang, token);
          if (senderId) {
            await upsertTelegramUser({
              id: senderId,
              language: lang,
              last_reg_message_id: promptRes.result?.message_id || null,
            });
          }
        }
        return NextResponse.json({ ok: true });
      }

      // Determine registration state and effective language
      let isRegistered = false;
      let effectiveLang: "uz" | "ru" = langCode.toLowerCase().startsWith("ru") ? "ru" : "uz";
      let existingUser: TelegramSubscriber | null = null;

      if (senderId) {
        existingUser = await getTelegramUser(senderId);
        if (existingUser) {
          isRegistered = Boolean(existingUser.phone);
          effectiveLang = existingUser.language || effectiveLang;
        }

        await upsertTelegramUser({
          id: senderId,
          username: fromUser?.username,
          first_name: fromUser?.first_name,
          last_name: fromUser?.last_name,
          language: effectiveLang,
        });
      }

      if (text.startsWith("/app")) {
        if (!isRegistered) {
          if (existingUser?.last_reg_message_id) {
            await deleteTelegramMessage(chatId, existingUser.last_reg_message_id, token);
          }
          const promptRes = await sendContactRequestMessage(chatId, effectiveLang, token);
          if (senderId) {
            await upsertTelegramUser({
              id: senderId,
              last_reg_message_id: promptRes.result?.message_id || null,
            });
          }
        } else {
          if (existingUser?.last_welcome_message_id) {
            await deleteTelegramMessage(chatId, existingUser.last_welcome_message_id, token);
          }
          if (existingUser?.last_reg_message_id) {
            await deleteTelegramMessage(chatId, existingUser.last_reg_message_id, token);
          }
          const appRes = await sendTelegramAppMessage(chatId, effectiveLang, token, siteUrl);
          if (senderId) {
            await upsertTelegramUser({
              id: senderId,
              last_welcome_message_id: appRes.result?.message_id || null,
              last_reg_message_id: null,
            });
          }
        }
      } else if (text.startsWith("/start")) {
        const startPayload = text.replace(/^\/start(@\w+)?\s*/i, "").trim();
        const isAuthChallenge = /^(login|link)_[A-Za-z0-9_-]{16,64}$/.test(startPayload);

        // Referral link t.me/<bot>?start=ref_<code>: remember the code; it is attached when the
        // visitor's account exists (after the contact is shared). Nothing is credited here.
        const referralMatch = /^ref_([A-Za-z0-9]{6,12})$/.exec(startPayload);
        if (referralMatch && senderId) {
          const captured = await captureTelegramReferral(Number(senderId), referralMatch[1]);
          if (captured && isRegistered && existingUser?.phone) {
            const account = await resolveCustomerAccountViaRpc({
              provider: "telegram",
              subject: String(senderId),
              phoneE164: existingUser.phone,
              phoneVerified: true,
              telegramUsername: fromUser?.username || null,
              displayName: [fromUser?.first_name, fromUser?.last_name].filter(Boolean).join(" ") || fromUser?.username || null,
            }).catch(() => null);
            if (account?.accountId) await attachPendingTelegramReferral(Number(senderId), account.accountId);
          }
        }

        if (isAuthChallenge && senderId) {
          if (!isRegistered) {
            await savePendingTelegramNonce(senderId, startPayload);
            if (existingUser?.last_reg_message_id) {
              await deleteTelegramMessage(chatId, existingUser.last_reg_message_id, token);
            }
            const promptRes = await sendContactRequestMessage(chatId, effectiveLang, token);
            await upsertTelegramUser({
              id: senderId,
              last_reg_message_id: promptRes.result?.message_id || null,
              notifications_enabled: true,
            });
          } else {
            const displayName =
              [fromUser?.first_name, fromUser?.last_name].filter(Boolean).join(" ") ||
              fromUser?.username ||
              null;
            const challengeRes = await completeTelegramChallengeFromBot({
              startParam: startPayload,
              tgUserId: senderId,
              tgUsername: fromUser?.username || null,
              displayName,
              phone: existingUser?.phone || null,
            });
            const msg = challengeRes.ok
              ? challengeRes.purpose === "link_telegram_to_google"
                ? effectiveLang === "ru"
                  ? "🔗 Ваш Telegram-аккаунт успешно привязан! Вернитесь на сайт."
                  : "🔗 Telegram hisobingiz muvaffaqiyatli bog‘landi! Saytga qayting."
                : effectiveLang === "ru"
                ? "✅ Вход на сайт подтверждён! Вернитесь в браузер."
                : "✅ Saytga kirish tasdiqlandi! Brauzerga qayting."
              : challengeRes.reason === "IDENTITY_ALREADY_LINKED_OTHER_ACCOUNT"
              ? effectiveLang === "ru"
                ? "⚠️ Этот Telegram-аккаунт уже привязан к другому профилю."
                : "⚠️ Ushbu Telegram akkaunti allaqachon boshqa hisobga bog‘langan."
              : challengeRes.reason === "ACCOUNT_BLOCKED"
              ? effectiveLang === "ru"
                ? "🚫 Ваш аккаунт заблокирован администратором."
                : "🚫 Hisobingiz administrator tomonidan bloklangan."
              : challengeRes.reason === "LINK_UNAVAILABLE" || challengeRes.reason === "LINK_FAILED"
              ? effectiveLang === "ru"
                ? "⚠️ Привязать аккаунты сейчас не удалось. Нажмите на сайте «Войти через Telegram» ещё раз — вход через Telegram работает."
                : "⚠️ Hisoblarni hozir bog‘lab bo‘lmadi. Saytda «Telegram orqali kirish» tugmasini qayta bosing — Telegram orqali kirish ishlaydi."
              : effectiveLang === "ru"
              ? "⚠️ Срок ссылки для входа истёк. Запросите новую ссылку на сайте."
              : "⚠️ Kirish havolasining muddati tugagan. Saytdan yangi havola oling.";
            await sendTelegramDirectMessage(chatId, msg, undefined, token);
          }
        } else if (!isRegistered) {
          // FIRST /start: ONLY REGISTRATION!
          if (existingUser?.last_reg_message_id) {
            await deleteTelegramMessage(chatId, existingUser.last_reg_message_id, token);
          }
          if (existingUser?.last_welcome_message_id) {
            await deleteTelegramMessage(chatId, existingUser.last_welcome_message_id, token);
          }
          const promptRes = await sendContactRequestMessage(chatId, effectiveLang, token);
          if (senderId) {
            await upsertTelegramUser({
              id: senderId,
              last_reg_message_id: promptRes.result?.message_id || null,
              notifications_enabled: true,
            });
          }
        } else {
          // SUBSEQUENT /start: Welcome + Mini App + Language!
          if (existingUser?.last_welcome_message_id) {
            await deleteTelegramMessage(chatId, existingUser.last_welcome_message_id, token);
          }
          if (existingUser?.last_reg_message_id) {
            await deleteTelegramMessage(chatId, existingUser.last_reg_message_id, token);
          }
          const welcomeRes = await sendTelegramWelcomeMessage(chatId, effectiveLang, token, siteUrl);
          if (senderId) {
            await upsertTelegramUser({
              id: senderId,
              last_welcome_message_id: welcomeRes.result?.message_id || null,
              last_reg_message_id: null,
              // The mute confirmation tells users "send /start to turn notifications
              // back on", so /start is the explicit opt-in.
              notifications_enabled: true,
            });
          }
        }
      } else if (
        text.startsWith("/ariza") ||
        text.toLowerCase() === "ariza" ||
        text.toLowerCase() === "заявка" ||
        text.toLowerCase() === "elon berish" ||
        text.toLowerCase() === "e'lon berish" ||
        text.toLowerCase() === "e’lon berish"
      ) {
        if (!isRegistered) {
          if (existingUser?.last_reg_message_id) {
            await deleteTelegramMessage(chatId, existingUser.last_reg_message_id, token);
          }
          const promptRes = await sendContactRequestMessage(chatId, effectiveLang, token);
          if (senderId) {
            await upsertTelegramUser({
              id: senderId,
              last_reg_message_id: promptRes.result?.message_id || null,
            });
          }
        } else {
          await sendTelegramArizaPromptMessage(chatId, effectiveLang, token, siteUrl);
        }
      } else if (text.length > 0 && message.chat.type === "private") {
        // User sent an inquiry, application or custom message via Telegram Bot
        const now = new Date().toISOString();
        const contactName =
          [fromUser?.first_name, fromUser?.last_name].filter(Boolean).join(" ") ||
          fromUser?.username ||
          "Telegram foydalanuvchisi";
        const contactPhone = existingUser?.phone || null;

        // Deduplication check: same user text message within 60s
        const windowStart = new Date(Date.now() - 60000).toISOString();
        try {
          const { data: existingMsgLeads } = await supabaseAdmin
            .from("leads")
            .select("id")
            .eq("type", "telegram")
            .eq("ip_hash", `tg_${senderId}`)
            .gte("created_at", windowStart)
            .limit(1);

          if (!existingMsgLeads || existingMsgLeads.length === 0) {
            await supabaseAdmin.from("leads").insert([
              {
                property_id: null,
                realtor_id: null,
                type: "telegram",
                status: "new",
                property_title: "Telegram bot orqali ariza / xabar",
                property_slug: "telegram-ariza",
                client_name: contactName,
                client_phone: contactPhone,
                message: text,
                notes: null,
                device: "Telegram App",
                traffic_source: "Telegram",
                ip_hash: `tg_${senderId}`,
                metadata: {
                  source: "Telegram Bot",
                  telegram_username: fromUser?.username || null,
                  telegram_user_id: senderId || null,
                  raw_message: text,
                },
                created_at: now,
                updated_at: now,
              },
            ]);

            await sendApplicationToAdminTelegram({
              client_name: contactName,
              client_phone: contactPhone || "Ko‘rsatilmagan (Telegram orqali)",
              source: "Telegram Bot",
              description: text,
              telegram_username: fromUser?.username || null,
              telegram_user_id: senderId || null,
              created_at: now,
            });
          }
        } catch (leadSaveErr: any) {
          console.warn("[Telegram Webhook] Error recording text lead:", leadSaveErr?.message || leadSaveErr);
        }

        // Send polite confirmation message to the user
        const replyText =
          effectiveLang === "ru"
            ? "✅ Ваша заявка принята! Наш специалист свяжется с вами в ближайшее время."
            : "✅ Sizning arizangiz qabul qilindi! Mutaxassisimiz tez orada siz bilan bog‘lanadi.";

        await sendTelegramDirectMessage(chatId, replyText, undefined, token);

        // If user is not yet registered, invite them to share their phone number
        if (!isRegistered) {
          await sendContactRequestMessage(chatId, effectiveLang, token);
        }
      }
    }

    return NextResponse.json({ ok: true });
  } catch (err: any) {
    console.error("[Telegram Webhook] Error processing update:", err);
    return NextResponse.json({ ok: true });
  }
}
