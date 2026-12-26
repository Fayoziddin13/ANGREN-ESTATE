/**
 * Native Telegram application for the same listing form / pricing engine used on the site.
 * The database session is private and short lived; never treat callback data as identity or price.
 */
import { randomUUID } from "node:crypto";
import { resolveCustomerAccountViaRpc, isAccountBlocked } from "@/lib/customerAuth";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { getTelegramWelcomePayload, resolveTelegramMenuOptions, getTelegramUser, sendContactRequestMessage, sendTelegramDirectMessage } from "@/lib/telegramServer";
import { downloadTelegramFile } from "@/lib/aiImport/telegramApi";
import { enforceRateLimit, normalizeE164, type Customer } from "@/lib/monetization/customer";
import { hasSimplePricingSchema } from "@/lib/monetization/db";
import { errorResponse, MonetizationError } from "@/lib/monetization/errors";
import { listingFacts } from "@/lib/aiImport/core";
import { submitListingSimple } from "@/lib/monetization/simplePricing";
import { validateSubmissionInput, type ListingPayload } from "@/lib/monetization/submissions";
import { uploadSubmissionPhoto, SUBMISSION_BUCKET } from "@/lib/monetization/uploads";

type Lang = "uz" | "ru";
const steps = ["register","deal","type","info","photos","geo","price","phone","name","confirm","done"] as const;
type Step = typeof steps[number];
const MAX_PHOTOS = 5;
type Context = { id: number; lang: Lang; name: string; username?: string | null };
type Draft = {
  key: string; lang: Lang; account?: string; verifiedPhone?: string; fields: Partial<ListingPayload>;
  contactName: string; contactPhone: string; channel: "phone" | "telegram"; photos: string[]; photoIds: string[];
  lastMessage?: number;
  result?: { order_id: string | null; total_uzs: number; moderation_status: string };
  lastCallback?: string; shortForm?: boolean;
};
type Row = { step: string; data: Draft; updated_at: string; expires_at: string };
type Button = { text: string; callback_data: string } | { text: string; web_app: { url: string } };
const PREFIX = "sla:";
const SITE = "https://angrenestate.uz";
const STATE_PREFIX = "site_";
const TYPES: Record<ListingPayload["property_type"], [string, string]> = {
  apartment: ["Kvartira", "Квартира"], house: ["Hovli", "Дом"], commercial: ["Noturar joy", "Коммерческая"],
  land: ["Yer", "Участок"], other: ["Boshqa", "Другое"],
};
const tr = (l: Lang, uz: string, ru: string) => l === "ru" ? ru : uz;
const label = (l: Lang, pair: [string, string]) => pair[l === "ru" ? 1 : 0];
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
  if (!data || Date.parse(data.expires_at) <= Date.now()) return null;
  const row = data as Row;
  // Retain contact, photos and description when resuming an older wizard.
  if(row.step.startsWith(STATE_PREFIX) && !row.data.shortForm && !["site_done","site_register","site_deal","site_type"].includes(row.step)){
    const d=row.data;
    if(d.photos.length>MAX_PHOTOS) return {...row,step:"site_photos"};
    const next=!d.fields.description?"info":!d.photos.length?"photos":!d.fields.location?"geo":"price";
    return save(id,row,next,{...d,shortForm:true});
  }
  return row;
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
  // Repeated steps invalidate the preceding keyboard.
  return r.data.key.slice(0,8) + (stepOf(r)!=="photos" ? (Date.parse(r.updated_at)%1679616).toString(36) : "");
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

const hints:Record<keyof typeof TYPES,[string,string]>={
  apartment:["Qavat, xonalar soni, narx va holatini yozing.","Укажите этаж, число комнат, цену и состояние."],
  house:["Hovli maydoni, xonalar soni, holati va kommunal xizmatlarni yozing.","Укажите площадь участка, число комнат, состояние и коммуникации."],
  land:["Necha sotix? Uy bormi? Gaz, suv va elektr bormi?","Сколько соток? Есть ли дом, газ, вода и электричество?"],
  commercial:["Maydoni, foydalanish turi va holatini yozing.","Укажите площадь, назначение и состояние."],
  other:["Maydoni, holati va muhim xususiyatlarini yozing.","Укажите площадь, состояние и основные особенности."],
};
function phone(value:string) {
  return /^\+998(?:\d{9}| \d{2} \d{3} \d{2} \d{2})$/.test(value)?value.replaceAll(" ",""):null;
}
function displayPhone(value:string){
  return value.replace(/^(\+998)(\d{2})(\d{3})(\d{2})(\d{2})$/,"$1 $2 $3 $4 $5");
}
function previous(step:Step) {
  return steps.indexOf(step)>1 ? steps[steps.indexOf(step)-1] : null;
}
function answer(step:Step,d:Draft,v:string,cb:boolean):Step|null {
  const f=d.fields;
  if(cb && v==="back")return previous(step);
  if(cb && step==="deal" && (v==="sale"||v==="rent")){ f.deal_type=v;return "type"; }
  if(cb && step==="type" && Object.hasOwn(TYPES,v)){
    d.shortForm=true;d.fields={deal_type:f.deal_type,property_type:v as ListingPayload["property_type"]};return "info";
  }
  if(step==="info"&&!cb&&v.length>=3&&v.length<=2000){
    const facts=listingFacts(v,f.property_type!);
    for(const k of ["rooms","area","plot","floor","total_floors"] as const){
      delete f[k];
      const n=Number(facts[k]);
      const max={rooms:50,area:1000000,plot:100000,floor:200,total_floors:200}[k];
      if(n>=(k==="plot"?0.01:1)&&n<=max&&(["area","plot"].includes(k)||Number.isInteger(n)))f[k]=n;
    }
    f.description=v;return "photos";
  }
  if(step==="photos"&&cb&&v==="next"&&d.photos.length>=1&&d.photos.length<=MAX_PHOTOS)return "geo";
  if(step==="geo"&&!cb&&v.length>=2&&v.length<=200){
    f.location=v;delete f.latitude;delete f.longitude;return "price";
  }
  if(step==="price"&&!cb){
    const m=v.match(/^(\d+|\d{1,3}(?: \d{3})+)\s*(USD|\$|UZS|сум|сўм|so['‘’ʻ]?m)?$/iu);
    const n=Number(m?.[1].replaceAll(" ",""));
    if(!m||!Number.isSafeInteger(n)||n<1||n>1e13)return null;
    f.price=n;f.currency=!m[2]||/^(USD|\$)$/i.test(m[2])?"USD":"UZS";return "phone";
  }
  if(step==="phone"){
    const number=phone(cb&&v==="use"?d.verifiedPhone||"":v);
    if(number){d.contactPhone=number;return "name";}
  }
  if(step==="name"){
    const name=cb&&v==="use"?d.contactName:v;
    if(name.length>=2&&name.length<=120&&/\p{L}/u.test(name)){d.contactName=name;return "confirm";}
  }
  return null;
}

async function prompt(ctx:Context,r:Row,_c:Customer|null){
  const d=r.data,l=d.lang,f=d.fields,step=stepOf(r);
  const t=(uz:string,ru:string)=>tr(l,uz,ru);
  const b=(uz:string,ru:string,value:string)=>button(r,t(uz,ru),value);
  let text="",rows:Button[][]=[];
  switch(step){
    case "register":await sendContactRequestMessage(ctx.id,l);return;
    case "deal":text=t("Bitim turini tanlang","Выберите тип сделки");rows=[[b("Sotuv","Продажа","sale"),b("Ijara","Аренда","rent")]];break;
    case "type":text=t("Obyekt turini tanlang","Выберите тип объекта");rows=Object.entries(TYPES).map(([k,v])=>[button(r,label(l,v),k)]);break;
    case "info":text=t("Obyekt haqida qisqacha ma’lumot yozing. ","Кратко опишите объект текстом. ")+label(l,hints[f.property_type!]);break;
    case "photos":text=t("1–5 ta rasm yuboring. Barchasi saqlangach «Davom etish»ni bosing.","Отправьте 1–5 фото. Когда все сохранятся, нажмите «Продолжить».")+" ("+d.photos.length+"/5)";
      if(d.photos.length>MAX_PHOTOS){text=t("Eski arizada 5 tadan ko‘p rasm bor. Yangi ariza uchun /cancel yuboring.","В старой заявке больше 5 фото. Для новой заявки отправьте /cancel.");break;}
      if(d.photos.length)rows=[[b("Davom etish","Продолжить","next")]];break;
    case "geo":text=t("Manzilni yozing yoki 📎 → Joylashuv orqali xaritadan nuqtani tanlab yuboring.","Напишите адрес или выберите точку на карте через 📎 → Геопозиция.");break;
    case "price":text=t("Narxni yozing. Masalan, 35000 USD yoki 450000000 UZS. Valyutasiz son USD hisoblanadi.","Введите цену, например 35000 USD или 450000000 UZS. Без валюты сумма считается в USD.");break;
    case "phone":text=t("Bog‘lanish uchun telefon raqamini yozing","Введите телефон для связи")+" (+998 XX XXX XX XX)";
      if(d.verifiedPhone&&phone(d.verifiedPhone))rows=[[button(r,displayPhone(d.verifiedPhone),"use")]];break;
    case "name":text=t("Ism va familiyangizni yozing","Введите имя и фамилию");
      if(d.contactName.length>=2)rows=[[button(r,d.contactName.slice(0,60),"use")]];break;
    case "confirm":
      text=[t("Arizani tekshiring","Проверьте заявку"),(f.deal_type==="sale"?t("Sotuv","Продажа"):t("Ijara","Аренда"))+" · "+label(l,TYPES[f.property_type!]),f.description,t("Rasmlar: ","Фото: ")+d.photos.length,f.location,f.price+" "+f.currency,displayPhone(d.contactPhone),d.contactName].join("\n");
      rows=[[b("✅ Ariza qoldirish","✅ Оставить заявку","submit")]];break;
    case "done":{
      const menu=getTelegramWelcomePayload(l,SITE,await resolveTelegramMenuOptions());
      await sendTelegramDirectMessage(ctx.id,t("✅ Arizangiz qabul qilindi. Admin tekshirib, javobini shu yerga yuboradi.","✅ Заявка принята. Администратор проверит её и пришлёт ответ в этот чат."),menu.reply_markup);
      return;
    }
  }
  if(previous(step))rows.push([b("← Orqaga","← Назад","back")]);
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
    fields:{},contactName:ctx.name,contactPhone:c?.verifiedPhone||"",channel:"phone",photos:[],photoIds:[],shortForm:true};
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
  let next=answer(step,d,value,fromCallback);
  if(step==="confirm"&&fromCallback&&value==="submit"){
    if(!phone(d.contactPhone)||!d.fields.price||!d.photos.length||d.photos.length>MAX_PHOTOS)throw new MonetizationError("validation");
    const input=validateSubmissionInput({...d.fields,contact_name:d.contactName,contact_phone:d.contactPhone,preferred_channel:"phone",photos:d.photos,idempotency_key:d.key},c.accountId);
    await enforceRateLimit("mon:submit:"+c.accountId,10,3600);
    d.result=await submitListingSimple(c,input,[],"telegram",null,null,true);
    next="done";
  }
  if(!next){await send(ctx,tr(ctx.lang,"Qiymat noto‘g‘ri. Qayta kiriting yoki tugmani bosing.","Неверное значение. Повторите или нажмите кнопку."));await prompt(ctx,r,c);return;}
  const saved=await save(ctx.id,r,next,d);
  if(saved)await prompt(ctx,saved,c);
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
          if(saved){attached=true;await prompt(ctx,saved,c);break;}
        }
      }finally{if(!attached)await supabaseAdmin.storage.from(SUBMISSION_BUCKET).remove([path]);}
      if(!attached)await send(ctx,tr(ctx.lang,"Rasm qo‘shilmadi; arizani tekshirib qayta yuboring.","Фото не добавлено; проверьте заявку и повторите."));
      return true;
    }
    if(stepOf(row)==="geo" && message.location){
      const {latitude,longitude}=message.location;
      if(Number.isFinite(latitude)&&Number.isFinite(longitude)&&Math.abs(latitude)<=90&&Math.abs(longitude)<=180){
        const saved=await save(ctx.id,row,"price",{...row.data,fields:{...row.data.fields,latitude,longitude,location:latitude.toFixed(6)+", "+longitude.toFixed(6)}});
        if(saved)await prompt(ctx,saved,c);
        return true;
      }
    }
    if(!text){await prompt(ctx,row,c);return true;}
    await advance(ctx,row,c,text,false,Number(message.message_id)||undefined);
  }catch(err){await failed(ctx,err);}
  return true;
}
