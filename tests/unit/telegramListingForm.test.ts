import { beforeEach, describe, expect, it, vi } from "vitest";

const m=vi.hoisted(()=>({
  row:null as any, messages:[] as any[], registered:true, blocked:false, lang:"uz", cost:0, promo:true, payments:true,
  submit:vi.fn(), upload:vi.fn(), registeredPrompt:vi.fn(), rate:vi.fn(), quote:vi.fn(), isSimple:true,
}));
vi.mock("@/lib/supabaseServer",()=>({
  isSupabaseConfigured:true,
  supabaseAdmin:{
    from(table:string) {
      const filters:Record<string,unknown>={};
      let method="select", payload:any;
      const q:any={
        select(){return q;}, eq(k:string,v:unknown){filters[k]=v;return q;},
        update(p:any){method="update";payload=p;return q;},
        upsert(p:any){method="upsert";payload=p;return q;},
        delete(){method="delete";return q;},
        async maybeSingle(){return q.run();},async single(){return q.run();},
        async run(){
          if(table==="customer_identities")return {data:{id:"identity",customer_accounts:{status:m.blocked?"blocked":"active"},phone_e164:"+998901234567",phone_verified:true},error:null};
          if(method==="upsert"){m.row=structuredClone(payload);return {data:structuredClone(m.row),error:null};}
          const found=m.row&&Object.entries(filters).every(([k,v])=>m.row[k]===v);
          if(!found)return {data:null,error:null};
          if(method==="update")m.row={...m.row,...structuredClone(payload)};
          if(method==="delete")m.row=null;
          return {data:structuredClone(m.row),error:null};
        },
        then(resolve:any){return q.run().then(resolve);},
      };
      return q;
    },
    storage:{from(){return {remove:vi.fn().mockResolvedValue({})}}},
  }
}));
vi.mock("@/lib/customerAuth",()=>({
  resolveCustomerAccountViaRpc:async()=>({accountId:"account",status:m.blocked?"blocked":"active"}),
  isAccountBlocked:(s:string)=>s==="blocked",
}));
vi.mock("@/lib/telegramServer",()=>({
  resolveTelegramMenuOptions:async()=>({}),getTelegramWelcomePayload:()=>({reply_markup:{inline_keyboard:[[{callback_data:"tg_ariza"}]]}}),
  answerTelegramCallback:vi.fn(async()=>{}),
  getTelegramUser:async()=>({language:m.lang,phone:m.registered?"+998901234567":null}),
  sendContactRequestMessage:m.registeredPrompt,
  sendTelegramDirectMessage:async(_id:number,text:string,markup:any)=>{m.messages.push({text,markup});return {ok:true};},
}));
vi.mock("@/lib/monetization/db",async(importOriginal)=>{
  const actual=await importOriginal<any>();
  return {...actual,hasSimplePricingSchema:async()=>m.isSimple,hasPromoReferralSchema:async()=>m.promo};
});
vi.mock("@/lib/monetization/customer",async(importOriginal)=>{
  const actual=await importOriginal<any>();return {...actual,enforceRateLimit:m.rate};
});
vi.mock("@/lib/monetization/settings",()=>({getMonetizationSettings:async()=>({enabled:true,promo_codes_enabled:m.promo})}));
vi.mock("@/lib/monetization/manualPayments",()=>({getActivePaymentMethod:async()=>({accepting:m.payments})}));
vi.mock("@/lib/monetization/simplePricing",async(importOriginal)=>{
  const actual=await importOriginal<any>();
  return {...actual,getPublicCatalog:async()=>({stickers:[{code:"top",price_uzs:5000,label_uz:"TOP",label_ru:"ТОП"}]}),
    quoteListing:m.quote,submitListingSimple:m.submit};
});
vi.mock("@/lib/monetization/uploads",async(importOriginal)=>{
  const actual=await importOriginal<any>();return {...actual,uploadSubmissionPhoto:m.upload};
});
vi.mock("@/lib/aiImport/telegramApi",()=>({downloadTelegramFile:async()=>({bytes:Buffer.from("OggS-test"),size:3,path:"photo"})}));
vi.mock("@/lib/telegramNotifications",()=>({sendApplicationToAdminTelegram:vi.fn()}));
vi.mock("@/lib/telegramAuthChallenge",()=>({completeTelegramChallengeFromBot:vi.fn(),savePendingTelegramNonce:vi.fn(),popPendingTelegramNonce:vi.fn()}));
vi.mock("@/lib/monetization/referrals",()=>({attachPendingTelegramReferral:vi.fn(),captureTelegramReferral:vi.fn(),qualifyReferralRegistration:vi.fn()}));
vi.mock("@/lib/aiImport/telegramIntake",()=>({isIntakeCallbackData:vi.fn(),routeIntakeAfterRegistration:vi.fn(),routeIntakeCallback:vi.fn(),routeIntakeMessage:vi.fn()}));
import { routeSiteListingCallback, routeSiteListingMessage, routeSiteListingRegistration } from "@/lib/telegramListingForm";
import { POST as webhook } from "@/app/api/telegram/webhook/route";
import { getTelegramWebhookSecret } from "@/lib/telegramWebhookSecret";
import { NextRequest } from "next/server";

const actor={id:123,first_name:"Test User",language_code:"uz"};
let mid=100;
const start=()=>routeSiteListingCallback(actor.id,actor,"tg_ariza");
const tap=async(value:string)=>{
  const buttons=m.messages.flatMap(x=>x.markup?.inline_keyboard?.flat()||[]);
  const cb=buttons.findLast((x:any)=>x.callback_data?.split(":").at(-1)===value)?.callback_data;
  expect(cb, "Missing button "+value).toBeTruthy();
  await routeSiteListingCallback(actor.id,actor,cb);
};
const say=(text:string)=>routeSiteListingMessage({chat:{type:"private",id:actor.id},from:actor,text,message_id:++mid},false);
const step=()=>m.row?.step;
beforeEach(()=>{
  m.row=null;m.messages.length=0;m.registered=true;m.blocked=false;m.lang="uz";m.cost=0;m.promo=true;m.payments=true;m.isSimple=true;
  m.submit.mockReset();m.quote.mockReset();m.upload.mockReset();m.registeredPrompt.mockReset();m.rate.mockReset();
  m.quote.mockImplementation(async(_c:any,_phone:string,codes:string[],promo:string|null)=>({
    enabled:true,free_first:m.cost===0,base_uzs:m.cost,stickers:codes.map(code=>({code,label_uz:"TOP",label_ru:"ТОП",price_uzs:5000})),
    total_uzs:m.cost+codes.length*5000-(promo==="PROMO" ? 1000:0),
    discount_uzs:promo==="PROMO"?1000:0,promo_error:promo&&promo!=="PROMO"?"invalid":null
  }));
  m.submit.mockImplementation(async(_c:any,_d:any,codes:string[],_ch:string,_ip:any,promo:string|null)=>{
    const total=m.cost+codes.length*5000-(promo==="PROMO"?1000:0);
    return {submission_id:"sub",billing:total?"paid":"free",moderation_status:"PENDING_REVIEW",order_id:null,total_uzs:total};
  });
  m.upload.mockResolvedValue("account/aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jpg");
});

describe("native Telegram listing application",()=>{
  it("routes the actual authenticated webhook menu button to the new form",async()=>{
    const token="not-a-real-bot-token";
    vi.stubEnv("TELEGRAM_BOT_TOKEN",token);
    try {
      const update={update_id:123456,callback_query:{id:"cb1",data:"tg_ariza",from:actor,message:{chat:{id:actor.id,type:"private"},message_id:1}}};
      const req=(secret:string)=>new NextRequest("https://example.test/api/telegram/webhook",{method:"POST",headers:{"x-telegram-bot-api-secret-token":secret},body:JSON.stringify(update)});
      expect((await webhook(req("invalid"))).status).toBe(401);expect(m.row).toBeNull();
      expect((await webhook(req(getTelegramWebhookSecret(token)!))).status).toBe(200);expect(step()).toBe("site_deal");
    } finally {vi.unstubAllEnvs();}
  });
  it("requires registration, ignores a different chat, preserves draft on bad input",async()=>{
    m.registered=false;await start();expect(step()).toBe("site_register");expect(m.registeredPrompt).toHaveBeenCalled();
    await routeSiteListingCallback(456,actor,"tg_ariza");expect(step()).toBe("site_register");
    m.registered=true;expect(await routeSiteListingRegistration(actor.id,actor)).toBe(true);expect(step()).toBe("site_deal");
    await tap("sale");await tap("apartment");await say("x");expect(step()).toBe("site_info");
  });
  const media=(fields:object)=>routeSiteListingMessage({chat:{type:"private",id:actor.id},from:actor,message_id:++mid,...fields},false);
  const photo=(id:string)=>media({photo:[{file_id:id,file_unique_id:id}]});
  async function fill(){
    await start();await tap("sale");await tap("apartment");
    await say("3 хонали, 75 квадрат, этаж 2/5");await photo("1");await tap("next");await say("Ангрен, 5/2");
    await say("35 000 USD");await say("+998 90 123 45 67");await say("Ali Valiyev");
    expect(step()).toBe("site_confirm");
  }
  it("accepts text and sends a single application with no sticker or payment prompt",async()=>{
    await fill();await tap("submit");await tap("submit");
    expect(m.submit).toHaveBeenCalledTimes(1);
    expect(m.submit).toHaveBeenCalledWith(expect.anything(),expect.objectContaining({
      contactName:"Ali Valiyev",contactPhone:"+998901234567",
      payload:expect.objectContaining({price:35000,currency:"USD",location:"Ангрен, 5/2",rooms:3,area:75,floor:2,total_floors:5}),
    }),[],"telegram",null,null,true);
    expect(step()).toBe("site_done");expect(m.quote).not.toHaveBeenCalled();
    expect(m.messages.at(-1).markup.inline_keyboard[0][0].callback_data).toBe("tg_ariza");
  });
  it("blocks a suspended account at submission",async()=>{
    await fill();m.blocked=true;await tap("submit");expect(m.submit).not.toHaveBeenCalled();
  });
  it("declines voice, requires photos, caps at five, accepts a map pin, UZS and a verified phone",async()=>{
    m.lang="ru";await start();await tap("rent");await tap("land");
    expect(m.messages.at(-1).text).toContain("соток");
    await media({voice:{file_id:"x",duration:4}});expect(step()).toBe("site_info");
    await say("6 соток, есть дом и газ");expect(step()).toBe("site_photos");
    await say("next");expect(step()).toBe("site_photos");
    for(const n of "1123456")await photo(n);
    expect(m.upload).toHaveBeenCalledTimes(5);
    await tap("next");await media({location:{latitude:41,longitude:70}});
    expect(step()).toBe("site_price");expect(m.row.data.fields.latitude).toBe(41);
    await say("0");expect(step()).toBe("site_price");
    await say("3000000 UZS");expect(m.row.data.fields.currency).toBe("UZS");
    for(const n of ["+79991234567","+99812345678","+9981234567890","998901234567","901234567"]){
      await say(n);expect(step()).toBe("site_phone");
    }
    await tap("use");await tap("use");await tap("submit");expect(step()).toBe("site_done");
  });
  it("preserves unrelated drafts and ignores stale keyboards",async()=>{
    m.row={step:"info",data:{lang:"uz"},expires_at:new Date(Date.now()+10000).toISOString(),telegram_user_id:actor.id};
    await start();expect(step()).toBe("info");m.row=null;
    await start();await tap("sale");await tap("commercial");await tap("sale");expect(step()).toBe("site_info");
    expect(m.row.data.fields.property_type).toBe("commercial");
  });
});
