import { transcribeVoice, voiceReady } from "@/lib/aiImport/listingVoice";
/**
 * Native Telegram application for the same listing form / pricing engine used on the site.
 * The database session is private and short lived; never treat callback data as identity or price.
 */
import { randomUUID } from "node:crypto";
import { resolveCustomerAccountViaRpc, isAccountBlocked } from "@/lib/customerAuth";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { getTelegramUser, sendContactRequestMessage, sendTelegramDirectMessage } from "@/lib/telegramServer";
import { downloadTelegramFile } from "@/lib/aiImport/telegramApi";
import { enforceRateLimit, normalizeE164, type Customer } from "@/lib/monetization/customer";
import { hasSimplePricingSchema, hasPromoReferralSchema } from "@/lib/monetization/db";
import { errorResponse, MonetizationError } from "@/lib/monetization/errors";
import { listingFacts } from "@/lib/aiImport/core";
import { getMonetizationSettings } from "@/lib/monetization/settings";
import { getPublicCatalog, normalizePromoCode, quoteListing, submitListingSimple, validateStickerCodes, type ListingPrice } from "@/lib/monetization/simplePricing";
import { validateSubmissionInput, type ListingPayload } from "@/lib/monetization/submissions";
import { uploadSubmissionPhoto, MAX_PHOTOS, SUBMISSION_BUCKET } from "@/lib/monetization/uploads";

type Lang = "uz" | "ru";
type Step = "info"|"missing"|"preview"|"geo"|"register" | "deal" | "type" | "address" | "rooms" | "area" | "currency" | "price" | "description" | "photos" | "name" | "phone" | "channel" | "stickers" | "promo" | "confirm" | "done";
type Context = { id: number; lang: Lang; name: string; username?: string | null };
type Draft = {
  key: string; lang: Lang; account?: string; verifiedPhone?: string; fields: Partial<ListingPayload>;
  contactName: string; contactPhone: string; channel: "phone" | "telegram"; photos: string[]; photoIds: string[];
  stickers: string[]; promo: string | null; quote?: number; lastMessage?: number;
  result?: { order_id: string | null; total_uzs: number; moderation_status: string };
  lastCallback?: string; smart?: boolean; extras?: Record<string,string>; question?: string;
};
type Row = { step: string; data: Draft; updated_at: string; expires_at: string };
type Button = { text: string; callback_data: string } | { text: string; web_app: { url: string } };
const PREFIX = "sla:";
const SITE = "https://angrenestate.uz";
const STATE_PREFIX = "site_";
const steps: Step[] = ["info","missing","preview","geo","register","deal","type","address","rooms","area","currency","price","description","photos","name","phone","channel","stickers","promo","confirm","done"];
const TYPES: Record<ListingPayload["property_type"], [string, string]> = {
  apartment: ["Kvartira", "Квартира"], house: ["Hovli", "Дом"], commercial: ["Noturar joy", "Коммерческая"],
  land: ["Yer", "Участок"], other: ["Boshqa", "Другое"],
};
const tr = (l: Lang, uz: string, ru: string) => l === "ru" ? ru : uz;
const label = (l: Lang, pair: [string, string]) => pair[l === "ru" ? 1 : 0];
const sum = (amount: number) => amount.toLocaleString("ru-RU") + " UZS";
const stepOf = (r: Row) => r.step.slice(STATE_PREFIX.length) as Step;
const isNative = (r: Row | null): r is Row => Boolean(r && r.step.startsWith(STATE_PREFIX) && steps.includes(stepOf(r)));
const expiry = () => new Date(Date.now() + 24 * 3600_000).toISOString();

export function isSiteListingCallback(data: unknown): data is string {
  return typeof data === "string" && (data === "tg_ariza" || data.startsWith(PREFIX));
}

function context(chatId: unknown, from: any): Context | null {
  const id = Number(from?.id);
  if (!Number.isSafeInteger(id) || id <= 0 || Number(chatId) !== id) return null;
  return { id, lang: String(from?.language_code || "").startsWith("ru") ? "ru" : "uz",
    name: [from?.first_name, from?.last_name].filter(Boolean).join(" ").slice(0,120), username: from?.username || null };
}

async function read(id: number): Promise<Row | null> {
  const { data, error } = await supabaseAdmin.from("telegram_bot_sessions").select("step,data,updated_at,expires_at").eq("telegram_user_id", id).maybeSingle();
  if (error) throw new MonetizationError("internal");
  return data && Date.parse(data.expires_at) > Date.now() ? data as Row : null;
}

/** Optimistic compare-and-swap, so two webhooks do not advance the same question. */
async function save(id: number, row: Row, step: Step, data: Draft): Promise<Row | null> {
  const { data: next, error } = await supabaseAdmin.from("telegram_bot_sessions").update({
    step: STATE_PREFIX + step, data, updated_at: new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1)).toISOString(), expires_at: expiry(),
  }).eq("telegram_user_id", id).eq("updated_at", row.updated_at).eq("step", row.step)
    .select("step,data,updated_at,expires_at").maybeSingle();
  if (error) throw new MonetizationError("internal");
  return next as Row | null;
}

async function customer(ctx: Context, known?: Awaited<ReturnType<typeof getTelegramUser>>): Promise<Customer | null> {
  const u = known === undefined ? await getTelegramUser(ctx.id) : known;
  if (isAccountBlocked((u as { status?: string } | null)?.status)) throw new MonetizationError("account_blocked");
  const phone = normalizeE164(u?.phone);
  if (!phone) return null;
  // Resolve only from the phone shared with the bot, and the authenticated webhook's sender.
  const acc = await resolveCustomerAccountViaRpc({ provider:"telegram", subject:String(ctx.id),
    phoneE164:phone, phoneVerified:true, telegramUsername:ctx.username, displayName:ctx.name });
  if (!acc) throw new MonetizationError("internal");
  if (acc.status !== "active") throw new MonetizationError("account_blocked");
  const { data: identity, error } = await supabaseAdmin.from("customer_identities")
    .select("id, phone_e164, phone_verified").eq("account_id",acc.accountId)
    .eq("provider","telegram").eq("provider_subject",String(ctx.id)).maybeSingle();
  if (error || !identity?.id || !identity.phone_verified || normalizeE164(identity.phone_e164) !== phone) throw new MonetizationError("telegram_registration_required");
  return { accountId:acc.accountId, identityId:identity.id, status:"active", provider:"telegram", email:null,
    verifiedPhone:phone, telegramVerified:true, telegramUserId:ctx.id };
}

// An existing draft already identifies the account. Verify it instead of re-linking on every answer.
async function draftCustomer(ctx:Context,row:Row):Promise<Customer|null> {
  const id=row.data.account;
  if (!id) return customer(ctx);
  const [user,identity]=await Promise.all([
    getTelegramUser(ctx.id),
    supabaseAdmin.from("customer_identities").select("id,phone_e164,phone_verified,customer_accounts!inner(status)")
      .eq("account_id",id).eq("provider","telegram").eq("provider_subject",String(ctx.id)).maybeSingle(),
  ]);
  const item=identity.data as any;
  if(identity.error)throw new MonetizationError("internal");
  if(isAccountBlocked((user as any)?.status)||item?.customer_accounts?.status!=="active")throw new MonetizationError("account_blocked");
  const phone=normalizeE164(user?.phone);
  if(!phone||!item?.phone_verified||normalizeE164(item.phone_e164)!==phone)return null;
  return {accountId:id,identityId:item.id,status:"active",provider:"telegram",email:null,
    verifiedPhone:phone,telegramVerified:true,telegramUserId:ctx.id};
}

async function send(ctx: Context, text: string, rows?: Button[][]) {
  await sendTelegramDirectMessage(ctx.id, text, rows ? { inline_keyboard: rows } : undefined);
}
const appButton = (l: Lang, path = "/?action=ariza") => ({
  text: tr(l, "Formani ochish", "Открыть форму"),
  web_app: { url: SITE + path + (path.includes("?") ? "&" : "?") + "lang=" + l },
});
function callbackVersion(r:Row) {
  // Repeated steps (sticker toggle, missing fields) invalidate the preceding keyboard.
  return r.data.key.slice(0,8) + (r.data.smart && stepOf(r)!=="photos" ? (Date.parse(r.updated_at)%1679616).toString(36) : "");
}
function button(r: Row, title: string, value: string): Button {
  return { text:title, callback_data: PREFIX + callbackVersion(r) + ":" + stepOf(r) + ":" + value };
}
async function failed(ctx: Context, err: unknown) {
  // Use the same localized safe errors as the normal application API. No token/file details.
  const res = errorResponse(err);
  const data = await res.json();
  await send(ctx, "⚠️ " + (data.message?.[ctx.lang] || tr(ctx.lang,"Qayta urinib ko‘ring.","Попробуйте ещё раз.")));
}

async function quote(c: Customer, d: Draft): Promise<ListingPrice> {
  let p = await quoteListing(c,d.contactPhone,d.stickers,d.promo);
  if (p.free_first && c.verifiedPhone && c.verifiedPhone !== d.contactPhone) {
    const verified = await quoteListing(c,c.verifiedPhone,d.stickers,d.promo);
    if (!verified.free_first) p = verified;
  }
  if (!Number.isFinite(p.total_uzs) || Number(p.total_uzs) < 0) throw new MonetizationError("pricing_unavailable");
  return p;
}

export function nextListingAnswer(step: Step, d: Draft, value: string): Step | null {
  const f = d.fields;
  const validText = (min: number,max:number) => value.length >= min && value.length <= max;
  const num = (min:number,max:number,integer=false) => /^[0-9]+(?:\.[0-9]+)?$/.test(value) && Number(value)>=min && Number(value)<=max && (!integer || Number.isInteger(Number(value)));
  switch(step) {
    case "deal": if (value !== "sale" && value !== "rent") return null; f.deal_type=value; return "type";
    case "type": if (!Object.hasOwn(TYPES,value)) return null; f.property_type=value as ListingPayload["property_type"]; if(value==="land") delete f.rooms; return "address";
    case "address": if(!validText(2,200)) return null; f.location=value; return f.property_type==="land"?"area":"rooms";
    case "rooms": if(value!=="skip"&&!num(0,50,true)) return null; f.rooms=value==="skip"?undefined:Number(value); return "area";
    case "area": if(value!=="skip"&&!num(1,1_000_000)) return null; f.area=value==="skip"?undefined:Number(value); return "currency";
    case "currency": if(value!=="USD"&&value!=="UZS")return null; f.currency=value; return "price";
    case "price": if(value!=="skip"&&!num(1,1e13))return null; f.price=value==="skip"?undefined:Number(value); return "description";
    case "description": if(!validText(3,2000))return null; f.description=value; return "photos";
    case "photos": return value==="next"?"name":null;
    case "name": if(!validText(2,120))return null; d.contactName=value; return "phone";
    case "phone": {const phone=normalizeE164(value); if(!phone)return null; d.contactPhone=phone; return "channel";}
    case "channel": if(value!=="phone"&&value!=="telegram")return null; d.channel=value; return "stickers";
    default:return null;
  }
}

function previousStep(step:Step, d:Draft): Step|null {
  switch(step){
    case "type":return "deal";case "address":return "type";case "rooms":return "address";
    case "area":return d.fields.property_type==="land"?"address":"rooms";
    case "currency":return "area";case "price":return "currency";case "description":return "price";
    case "photos":return d.smart?"preview":"description";case "name":return d.smart?"geo":"photos";case "phone":return "name";
    case "channel":return "phone";case "stickers":return "channel";case "promo":return "stickers";
    default:return null;
  }
}


const questions: Record<string,[string,string]> = {
  location:["Manzil","Адрес"],price:["Narx","Цена"],currency:["Valyuta","Валюта"],
  rooms:["Xonalar soni","Количество комнат"],area:["Maydon (m²)","Площадь (м²)"],
  floor:["Qavat","Этаж"],total_floors:["Jami qavatlar","Этажность здания"],
  plot:["Yer (sotix)","Участок (сотки)"],gas:["Gaz","Газ"],water:["Suv","Вода"],power:["Elektr","Электричество"],
  purpose:["Maqsad","Назначение"],features:["Xususiyatlar","Основные характеристики"],
};
function needs(d:Draft):Step {
  const byType = {apartment:["rooms","area","floor","total_floors"],house:["rooms","plot","gas","water","power"],
    land:["plot","gas","water","power"],commercial:["area","purpose","features"],other:["area"]};
  const f=d.fields;
  if(f.floor && f.total_floors && f.floor>f.total_floors) delete f.total_floors;
  d.question=["location","price","currency",...byType[f.property_type!]].find(k=>!(f as any)[k] && !d.extras?.[k]);
  return d.question?"missing":"preview";
}
function summary(d:Draft) {
  return Object.entries(questions).flatMap(([k,v])=>{
    const value=(d.fields as any)[k] ?? d.extras?.[k];
    return value?[label(d.lang,v)+": "+value]:[];
  }).join("\n");
}
function smartAnswer(step:Step,d:Draft,value:string,cb:boolean):Step|null {
  const f=d.fields;
  if(step==="info"){
    if(cb && value==="manual")return needs(d);
    if(cb || value.length<3 || value.length>1350)return null;
    Object.assign(f,listingFacts(value,f.property_type!),{description:value});
    for(const [key,pattern] of Object.entries({gas:"газ|gaz",water:"вода|сув|suv",power:"свет|электричество|elektr|tok",purpose:"назначение|maqsad|мақсад",features:"характеристики|xususiyatlar|хусусиятлар"})){
      const answer=value.match(new RegExp("(?:"+pattern+")\\s*[:=-]?\\s*(есть|нет|bor|yo['‘’]?q|бор|йўқ)(?![а-яa-z])","iu"))?.[1]
        || value.match(new RegExp("(?:"+pattern+")\\s*:\\s*([^,;\\n]{2,60})","iu"))?.[1];
      if(answer && (["house","land"].includes(f.property_type!) ? ["gas","water","power"].includes(key) : f.property_type==="commercial" && ["purpose","features"].includes(key))) (d.extras??={})[key]=answer;
    }
    return needs(d);
  }
  if(step==="missing" && d.question){
    const k=d.question;
    if(k==="currency"){if(value!=="USD"&&value!=="UZS")return null;f.currency=value;}
    else if(k==="location"){if(value.length<2||value.length>200)return null;f.location=value;}
    else if(["gas","power","water","purpose","features"].includes(k)){
      if(!value||value.length>65)return null;(d.extras??={})[k]=value;
    }else{
      const n=Number(value.replace(/\s/g,"").replace(",","."));
      if(!(n>0 && n<=({price:1e13,rooms:50,area:1e6,plot:1e5}[k]??200)) || (["rooms","floor","total_floors"].includes(k)&&!Number.isInteger(n)))return null;
      (f as any)[k]=n;
    }
    return needs(d);
  }
  if(step==="preview"&&cb){
    if(value==="ok")return "photos";
    if(value==="change")return "info";
    if(value.startsWith("fix_") && Object.hasOwn(questions,value.slice(4))){d.question=value.slice(4);return "missing";}
  }
  if(step==="geo"&&cb && value==="skip")return "name";
  return null;
}

async function prompt(ctx: Context, r: Row, c: Customer | null, catalogHint?:Awaited<ReturnType<typeof getPublicCatalog>>) {
  const d = r.data, l=d.lang, t=(uz:string,ru:string)=>tr(l,uz,ru);
  const b=(uz:string,ru:string,value:string)=>button(r,t(uz,ru),value);

  const skip=[b("O‘tkazib yuborish","Пропустить","skip")];
  let text="", rows: Button[][]=[];
  switch(stepOf(r)) {
    case "info":text=voiceReady() ? t(
      "Obyektni bitta matn yoki 60 soniyagacha ovozli xabarda tasvirlang. Ovozni Cloudflare matnga aylantiradi.",
      "Опишите объект текстом или голосом до 60 секунд. Аудио расшифровывает Cloudflare.") : t("Obyektni bitta xabarda tasvirlang yoki qo‘lda to‘ldiring.","Опишите объект одним текстовым сообщением или заполните вручную.");rows=[[b("Qo‘lda","Вручную","manual")]];break;
    case "missing":text=label(l,questions[d.question!])+"?";
      if(d.question==="currency")rows=[[button(r,"USD","USD"),button(r,"UZS","UZS")]];
      break;
    case "preview":
      text=summary(d)+"\n"+(d.fields.description||"");
      rows=[[b("✅ To‘g‘ri","✅ Подтвердить","ok"),b("Matn","Изменить текст","change")]];
      for(const [k,v] of Object.entries(questions))if((d.fields as any)[k]||d.extras?.[k])rows.push([button(r,"✏️ "+label(l,v),"fix_"+k)]);
      break;
    case "geo":text=t("Obyekt joylashuvini 📎 orqali yuboring","Пришлите геолокацию объекта через 📎");rows=[skip];break;
    case "register": await sendContactRequestMessage(ctx.id,l); return;
    case "deal": text=t("📝 Ariza: bitim turini tanlang","📝 Заявка: выберите тип сделки"); rows=[[b("Sotuv","Продажа","sale"),b("Ijara","Аренда","rent")]]; break;
    case "type": text=t("Obyekt turi","Тип объекта"); rows=Object.entries(TYPES).map(([k,v])=>[button(r,label(l,v),k)]); break;
    case "address":text=t("Manzilni yozing (masalan: 5/2 daha, 14-uy)","Введите адрес (например: 5/2 квартал, дом 14)");break;
    case "rooms":text=t("Xonalar soni (0–50)","Количество комнат (0–50)");rows=[skip];break;
    case "area":text=t("Maydon (m²)","Площадь (м²)");rows=[skip];break;
    case "currency":text=t("Narx valyutasini tanlang","Выберите валюту цены");rows=[[button(r,"USD","USD"),button(r,"UZS","UZS")]];break;
    case "price":text=t("Obyekt narxini kiriting","Введите цену объекта")+" ("+d.fields.currency+")";rows=[skip];break;
    case "description":text=t("Obyekt haqida yozing (3–2000 belgi)","Опишите объект (3–2000 символов)");break;
    case "photos":text=t("Rasmlarni yuboring (10 tagacha, JPG/PNG/WebP). Har biri saqlangach «Davom etish»ni bosing.","Отправьте до 10 фото (JPG/PNG/WebP). После сохранения нажмите «Продолжить».")+" ("+d.photos.length+"/10)";rows=[[b("✅ Davom etish","✅ Продолжить","next")]];break;
    case "name":text=t("Ismingizni yozing","Введите ваше имя"); if(d.contactName.length>=2)rows=[[button(r,d.contactName,"use")]];break;
    case "phone":text=t("Bog‘lanish uchun telefon raqami","Телефон для связи"); if(d.verifiedPhone)rows=[[button(r,d.verifiedPhone,"use")]];break;
    case "channel":text=t("Qanday bog‘lanish qulay?","Как вам удобно связаться?");rows=[[b("Qo‘ng‘iroq","Звонок","phone"),button(r,"Telegram","telegram")]];break;
    case "stickers": {
      if(!c)throw new MonetizationError("telegram_registration_required");
      const [catalog,p]=await Promise.all([catalogHint??getPublicCatalog(),quote(c,d)]);
      text=t("E’lon narxi: ","Стоимость размещения: ")+(p.free_first?t("Bir martalik bepul","Первое бесплатно"):sum(Number(p.base_uzs)||0))+"\n"+t("Stikerlar ixtiyoriy. Jami: ","Стикеры необязательны. Итого: ")+sum(Number(p.total_uzs));
      rows=(p.enabled===false?[]:catalog.stickers).map(s=>[button(r,(d.stickers.includes(s.code)?"✅ ":"")+ (l==="ru"?s.label_ru:s.label_uz)+" · "+sum(s.price_uzs),"s_"+s.code)]);
      rows.push([b("✅ Davom etish","✅ Продолжить","next")]);break;
    }
    case "promo":text=t("Promokodni kiriting yoki o‘tkazib yuboring","Введите промокод или пропустите");rows=[skip];break;
    case "confirm": {
      if(!c)throw new MonetizationError("telegram_registration_required");
      const p=await quote(c,d);
      if(p.promo_error) {text=t("Promokod qo‘llanmadi. Orqaga qayting.","Промокод не применён. Вернитесь назад."); rows=[[b("← Orqaga","← Назад","edit")]];break;}
      const total=Number(p.total_uzs);
      const f=d.fields, missing=t("Ko‘rsatilmagan","Не указано");
      text=t("📝 Arizani tekshiring","📝 Проверьте заявку")+"\n"+
        (f.deal_type==="sale"?t("Sotuv","Продажа"):t("Ijara","Аренда"))+" · "+label(l,TYPES[f.property_type!])+"\n"+
        f.location+"\n"+t("Xonalar: ","Комнат: ")+(f.rooms??missing)+" · "+t("Maydon: ","Площадь: ")+(f.area??missing)+" m²\n"+
        t("Narx: ","Цена: ")+(f.price?f.price+" "+f.currency:missing)+"\n"+(d.smart?summary(d):f.description)+"\n"+
        t("Rasmlar: ","Фото: ")+d.photos.length+"\n"+d.contactName+" · "+d.contactPhone+" · "+(d.channel==="phone"?t("Qo‘ng‘iroq","Звонок"):"Telegram")+"\n"+
        t("E’lon va stikerlar jami: ","Размещение и стикеры: ")+sum(total)+
        (p.stickers?.length?"\n"+p.stickers.map(s=>(l==="ru"?s.label_ru:s.label_uz)+" "+sum(s.price_uzs)).join(", ").slice(0,900):"")+
        (p.discount_uzs?"\n"+t("Chegirma: ","Скидка: ")+sum(p.discount_uzs):"");
      {
        const marked=d.quote===total?r:await save(ctx.id,r,"confirm",{...d,quote:total}); if(!marked)return;
        r.updated_at=marked.updated_at;
        rows=[[button(marked,t("✅ Arizani yuborish","✅ Отправить заявку"),"submit_"+total)]];
      }
      rows.push([b("← Stikerlar va promokod","← Стикеры и промокод","edit")],[b("✏️ Ma’lumotlarni tahrirlash","✏️ Изменить данные","details")]);break;
    }
    case "done": {
      const result=d.result; if(!result)return;
      const paid=Boolean(result.order_id);
      await send(ctx,paid?t("✅ Ariza saqlandi. To‘lovni amalga oshiring: ","✅ Заявка сохранена. Оплатите: ")+sum(result.total_uzs):t("✅ Arizangiz moderatsiyaga yuborildi. To‘lov kerak bo‘lsa, havola tasdiqdan keyin keladi.","✅ Заявка отправлена на модерацию. Если потребуется оплата, ссылка придёт после одобрения."),
        [[paid?{text:t("💳 To‘lov va chek","💳 Оплата и чек"),web_app:{url:SITE+"/kabinet/tolov/"+result.order_id+"?lang="+l}}:{text:t("Mening e’lonlarim","Мои объявления"),web_app:{url:SITE+"/kabinet?lang="+l}}]]);
      return;
    }
  }
  if(previousStep(stepOf(r),d))rows.push([b("← Orqaga","← Назад","back")]);
  rows.push([b("❌ Bekor qilish","❌ Отмена","cancel")]);
  await send(ctx,text,rows);
}

async function start(ctx: Context) {
  const [u,old]=await Promise.all([getTelegramUser(ctx.id),read(ctx.id)]); ctx.lang=u?.language==="ru"?"ru":u?.language==="uz"?"uz":ctx.lang;

  if(old && !isNative(old)){await send(ctx,tr(ctx.lang,"Avval boshlangan arizani yakunlang yoki /cancel yuboring.","Завершите предыдущую заявку или отправьте /cancel."));return;}
  const c=await customer(ctx,u);
  if(isNative(old)&&stepOf(old)!=="done"){ctx.lang=old.data.lang;await prompt(ctx,old,c);return;}
  if(!(await hasSimplePricingSchema())){await send(ctx,tr(ctx.lang,"Ariza uchun saytdagi umumiy formani oching.","Для заявки откройте общую форму сайта."),[[appButton(ctx.lang)]]);return;}
  const data:Draft={key:randomUUID().replace(/-/g,""),lang:ctx.lang,account:c?.accountId,verifiedPhone:c?.verifiedPhone||undefined,
    fields:{},contactName:ctx.name,contactPhone:c?.verifiedPhone||"",channel:"phone",photos:[],photoIds:[],stickers:[],promo:null};
  const {data:row,error}=await supabaseAdmin.from("telegram_bot_sessions").upsert({telegram_user_id:ctx.id,flow:"listing_intake",step:STATE_PREFIX+(c?"deal":"register"),data,media:[],job_id:null,updated_at:new Date().toISOString(),expires_at:expiry()},{onConflict:"telegram_user_id"}).select("step,data,updated_at,expires_at").single();
  if(error||!row)throw new MonetizationError("internal");
  await prompt(ctx,row as Row,c);
}

async function advance(ctx:Context,r:Row,c:Customer,value:string,fromCallback:boolean,messageId?:number,callbackId?:string) {
  const d=structuredClone(r.data), step=stepOf(r); ctx.lang=d.lang;
  if(c.accountId!==d.account)throw new MonetizationError("account_blocked");
  if(!fromCallback && messageId && (d.lastMessage||0)>=messageId)return;
  if(messageId)d.lastMessage=messageId;
  if(callbackId && d.lastCallback===callbackId)return;
  if(callbackId)d.lastCallback=callbackId;
  let next:Step|null=null;
  let catalogHint:Awaited<ReturnType<typeof getPublicCatalog>>|undefined;
  if(["info","missing","preview","geo"].includes(step))next=smartAnswer(step,d,value,fromCallback);
  else if(value==="back"&&fromCallback){next=previousStep(step,d);d.promo=null;d.quote=undefined;}
  else if(step==="stickers"&&fromCallback){
    if(value.startsWith("s_")){
      const code=value.slice(2);
      catalogHint=await getPublicCatalog();
      if(!catalogHint.stickers.some(s=>s.code===code)){await prompt(ctx,r,c,catalogHint);return;}
      d.stickers=validateStickerCodes(d.stickers.includes(code)?d.stickers.filter(s=>s!==code):[...d.stickers,code]);next="stickers";
    } else if(value==="next") {
      const [settings,p]=await Promise.all([getMonetizationSettings(),quote(c,d)]);
      next=settings.promo_codes_enabled && Number(p.total_uzs)>0 && await hasPromoReferralSchema()?"promo":"confirm";
    }
  } else if(step==="promo"&&(value==="skip"||!fromCallback)){
    d.promo=value==="skip"?null:normalizePromoCode(value);
    const p=await quote(c,d);
    if(p.promo_error){await send(ctx,tr(ctx.lang,"Promokod yaroqsiz. Boshqasini kiriting yoki o‘tkazib yuboring.","Промокод недействителен. Введите другой или пропустите."));await prompt(ctx,r,c);return;}
    next="confirm";
  } else if(step==="confirm"&&fromCallback){
    if(value==="edit"){d.promo=null;next="stickers";}
    else if(value==="details"){d.promo=null;d.quote=undefined;next="deal";}
    else if(value==="refresh"){next="confirm";}
    else if(value.startsWith("submit_")){
            if(!(await hasSimplePricingSchema()))throw new MonetizationError("pricing_unavailable");
      const p=await quote(c,d);
      if(p.promo_error||Number(p.total_uzs)!==d.quote||value!=="submit_"+d.quote){await send(ctx,tr(ctx.lang,"Narx o‘zgardi. Qayta tasdiqlang.","Цена изменилась. Подтвердите снова."));await prompt(ctx,r,c);return;}
      const input=validateSubmissionInput({...d.fields,description:d.smart?[summary(d),d.fields.description].filter(Boolean).join("\n").slice(0,2000):d.fields.description,contact_name:d.contactName,contact_phone:d.contactPhone,preferred_channel:d.channel,photos:d.photos,idempotency_key:d.key},c.accountId);
      await enforceRateLimit("mon:submit:"+c.accountId,10,3600);
      const result=await submitListingSimple(c,input,validateStickerCodes(d.stickers),"telegram",null,d.promo);
      // The RPC uses the same stable idempotency key as every retry of this application.
      d.result=result; next="done";
    }
  } else {
    if(fromCallback&&value==="use")value=step==="name"?d.contactName:step==="phone"?d.verifiedPhone||"":"";
    if(!fromCallback&&["deal","type","currency","channel","photos"].includes(step))next=null;
    else {
      next=nextListingAnswer(step,d,value);
      if(step==="type" && next){
        d.smart=true;
        if(r.data.fields.property_type!==d.fields.property_type){
          d.fields={property_type:d.fields.property_type,deal_type:d.fields.deal_type};
          d.extras={};
        }
        next="info";
      }
      if(d.smart && step==="photos"&&next)next="geo";
    }
  }
  if(!next){await send(ctx,tr(ctx.lang,"Qiymat noto‘g‘ri. Qayta kiriting yoki tugmani bosing.","Неверное значение. Повторите или нажмите кнопку."));await prompt(ctx,r,c);return;}
  const saved=await save(ctx.id,r,next,d);
  if(saved)await prompt(ctx,saved,c,catalogHint);
  else {const latest=await read(ctx.id);if(isNative(latest))await prompt(ctx,latest,c);}
}

export async function routeSiteListingCallback(chatId:unknown,from:any,data:string,callbackId?:string):Promise<void>{
  const ctx=context(chatId,from);if(!ctx)return;
  try {
    if(data==="tg_ariza"){await start(ctx);return;}
    const row=await read(ctx.id);
    if(!isNative(row)){await send(ctx,tr(ctx.lang,"Ariza muddati tugagan. /start","Срок заявки истёк. /start"));return;}
    ctx.lang=row.data.lang;
    const [,key,step,value]=data.split(":");
    if(key!==callbackVersion(row)||step!==stepOf(row))return;
    if(value==="cancel"&&step!=="done"){
      const {error}=await supabaseAdmin.from("telegram_bot_sessions").delete().eq("telegram_user_id",ctx.id).eq("updated_at",row.updated_at);
      if(error)throw new MonetizationError("internal");
      await send(ctx,tr(ctx.lang,"Ariza bekor qilindi. /start","Заявка отменена. /start"));return;
    }
    const c=await draftCustomer(ctx,row);
    if(!c){await sendContactRequestMessage(ctx.id,ctx.lang);return;}
    await advance(ctx,row,c,value,true,undefined,callbackId);
  }catch(err){await failed(ctx,err);}
}

export async function routeSiteListingRegistration(chatId:unknown,from:any):Promise<boolean>{
  const ctx=context(chatId,from);if(!ctx)return false;
  let row: Row | null;
  try { row=await read(ctx.id); } catch { return false; }
  if(!isNative(row)||stepOf(row)!=="register")return false;
  try {
    ctx.lang=row.data.lang;const c=await customer(ctx);if(!c)return true;
    const data={...row.data,account:c.accountId,verifiedPhone:c.verifiedPhone||undefined,contactPhone:c.verifiedPhone||""};
    const saved=await save(ctx.id,row,"deal",data);if(saved)await prompt(ctx,saved,c);
    return true;
  }catch(err){await failed(ctx,err);return true;}
}

export async function routeSiteListingMessage(message:any,edited:boolean):Promise<boolean>{
  const ctx=context(message?.chat?.id,message?.from);if(!ctx||message?.chat?.type!=="private")return false;
  let row:Row|null;
  try{row=await read(ctx.id);}catch{return false;}
  if(!isNative(row)||stepOf(row)==="done")return false;
  ctx.lang=row.data.lang;if(edited)return true;
  try{
    const text=String(message.text||"").trim();
    if(text==="/cancel"){
      await routeSiteListingCallback(ctx.id,message.from,(button(row,"","cancel") as {callback_data:string}).callback_data);return true;
    }
    if(text==="/start"||text==="/ariza"){await prompt(ctx,row,await customer(ctx));return true;}
    if(stepOf(row)==="register"){await sendContactRequestMessage(ctx.id,ctx.lang);return true;}
    const c=await draftCustomer(ctx,row);
    if(!c||c.accountId!==row.data.account)throw new MonetizationError("telegram_registration_required");
    const photo=Array.isArray(message.photo)?message.photo.at(-1):message.document;
    if(stepOf(row)==="photos"&&photo?.file_id&&photo?.file_unique_id){
      const fileId=String(photo.file_unique_id);
      if(row.data.photoIds.includes(fileId)||row.data.photos.length>=MAX_PHOTOS){await prompt(ctx,row,c);return true;}
      const download=await downloadTelegramFile(photo.file_id,10*1024*1024);
      if(!download||"tooBig" in download)throw new MonetizationError("upload_failed");
      const path=await uploadSubmissionPhoto(c.accountId,new File([new Uint8Array(download.bytes)],"photo"));
      // Merge concurrent album uploads against the current revision; never attach them to a different draft.
      let attached=false;const key=row.data.key;
      try {
        for(let i=0;i<10;i++){
          const latest=i===0?row:await read(ctx.id);
          if(!isNative(latest)||latest.data.key!==key||stepOf(latest)!=="photos"||latest.data.photos.length>=MAX_PHOTOS||latest.data.photoIds.includes(fileId))break;
          const data={...latest.data,photos:[...latest.data.photos,path],photoIds:[...latest.data.photoIds,fileId]};
          const saved=await save(ctx.id,latest,"photos",data);
          if(saved){attached=true;await send(ctx,tr(ctx.lang,"✅ Rasm saqlandi: ","✅ Фото сохранено: ")+data.photos.length+"/10");break;}
        }
      }finally{if(!attached)await supabaseAdmin.storage.from(SUBMISSION_BUCKET).remove([path]);}
      if(!attached)await send(ctx,tr(ctx.lang,"Rasm qo‘shilmadi; arizani tekshirib qayta yuboring.","Фото не добавлено; проверьте заявку и повторите."));
      return true;
    }
    if(stepOf(row)==="geo" && message.location){
      const {latitude,longitude}=message.location;
      if(Number.isFinite(latitude)&&Number.isFinite(longitude)&&Math.abs(latitude)<=90&&Math.abs(longitude)<=180){
        const saved=await save(ctx.id,row,"name",{...row.data,fields:{...row.data.fields,latitude,longitude}});
        if(saved)await prompt(ctx,saved,c);
        return true;
      }
    }
    if(message.voice && stepOf(row)==="info"){
      const mid=Number(message.message_id);
      if(!Number.isSafeInteger(mid) || mid <= (row.data.lastMessage||0)) return true;
      if(voiceReady()){
        // Claim the update before starting inference. Text can supersede a slow voice request.
        const claimed=await save(ctx.id,row,"info",{...row.data,lastMessage:mid});
        if(!claimed)return true;
        let transcript:string|null=null;
        try{
          await enforceRateLimit("listing:voice:"+c.accountId,6,3600);
          transcript=await transcribeVoice(message.voice);
        }catch{ /* Continue with text even when throttled. */ }
        if(transcript){
          await advance(ctx,claimed,c,transcript,false);
          return true;
        }
      }
      await send(ctx,tr(ctx.lang,
        "Ovoz tanilmadi yoki limit tugadi. Arizangiz saqlandi. Tavsifni matn shaklida yuboring.",
        "Не удалось распознать голос или исчерпан лимит. Заявка сохранена. Пришлите описание текстом."));
      return true;
    }
    if(!text){await prompt(ctx,row,c);return true;}
    await advance(ctx,row,c,text,false,Number(message.message_id)||undefined);
  }catch(err){await failed(ctx,err);}
  return true;
}
