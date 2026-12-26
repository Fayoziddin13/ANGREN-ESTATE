import { supabaseAdmin } from "@/lib/supabaseServer";
import { getTelegramUser, sendTelegramDirectMessage } from "@/lib/telegramServer";

// Claim before sending. An ambiguous transport failure must never duplicate a payment request.
export async function listingNotice(id: string, event: "choose"|"received"|"request_revision"|"reject"|"pay"|"receipt"|"paid"|"publish", note?: string|null, info: Record<string,any> = {}) {
  try {
    const {data:s} = await supabaseAdmin.from("listing_submissions").select("account_id,review_first,revision_count").eq("id",id).maybeSingle();
    if (!s?.review_first) return;
    const {data:t} = await supabaseAdmin.from("customer_identities").select("provider_subject").eq("account_id",s.account_id)
      .eq("provider","telegram").eq("phone_verified",true).maybeSingle();
    const chat = Number(t?.provider_subject);
    if (!Number.isSafeInteger(chat) || chat <= 0) return;
    const user = await getTelegramUser(chat);
    if (!user) return;
    const texts = {
      received:["Arizangiz qabul qilindi va tekshirilmoqda.","Заявка принята и находится на проверке."],
      request_revision:["Aniqlik kiriting","Требуется уточнение"],
      reject:["Ariza rad etildi","Заявка отклонена"],
      choose:["✅ Arizangiz tasdiqlandi. Saytda stikerlarni tanlang. Jami summa 0 bo‘lsa, to‘lov talab qilinmaydi.","✅ Заявка одобрена. Выберите стикеры на сайте. При нулевой сумме оплата не нужна."],
      pay:["Arizangiz tasdiqlandi. E’lonni chop etish uchun to‘lov qiling.","Ваша заявка одобрена. Для публикации объявления необходимо произвести оплату."],
      receipt:["Chek qabul qilindi.","Чек получен."],
      paid:["To‘lov tasdiqlandi. Obyektingiz saytga joylandi.","Оплата подтверждена. Объявление опубликовано."],
      publish:["Ariza tasdiqlandi. Obyektingiz saytga joylandi.","Заявка одобрена. Объявление опубликовано."],
    };
    const lang = user.language === "ru" ? "ru" : "uz";
    const suffix = event === "pay" ? "\n"+info.total+" UZS\nhttps://angrenestate.uz/kabinet/tolov/"+info.order_id+"?lang="+lang : note ? " — "+note.slice(0,600) : "";
    const {error} = await supabaseAdmin.from("listing_notice_claims").insert({submission_id:id,event_key:event+"-"+(info.receipt_id ?? s.revision_count)});
    if (error) return;
    const ru=lang==="ru";
    const action=event==="choose"
      ? { text:ru?"Стикеры и оплата":"Stikerlar va to‘lov", path:"/kabinet/stiker/"+id }
      : (event==="paid"||event==="publish") && info.property_id
        ? { text:ru?"Посмотреть объект":"Obyektni saytda ko‘rish", path:"/properties/"+encodeURIComponent(info.property_id) }
        : null;
    const markup=action?{inline_keyboard:[[{text:action.text,web_app:{url:"https://angrenestate.uz"+action.path+"?lang="+lang}}]]}:undefined;
    const response = await sendTelegramDirectMessage(chat,texts[event][ru?1:0]+suffix,markup);
    if (!response.ok) console.warn("[listing] notification unavailable",event);
  } catch { console.warn("[listing] notification failed",event); }
}
