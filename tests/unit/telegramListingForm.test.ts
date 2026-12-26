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
async function fillToPricing(land=false){
  await start();await tap("sale");await tap(land?"land":"apartment");await tap("manual");await say("3/2 daha");await say("35000");await tap("USD");
  if(land){await say("6");await say("bor");await say("bor");await say("yoq");}
  else {await say("3");await say("75");await say("2");await say("5");}
  expect(step()).toBe("site_preview");await tap("ok");await tap("next");await tap("skip");await tap("use");await tap("use");await tap("telegram");expect(step()).toBe("site_stickers");
}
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
  it("shares site payload, first free application, no checkout",async()=>{
    await fillToPricing();await tap("next");expect(step()).toBe("site_confirm");await tap("submit_0");
    expect(step()).toBe("site_done");expect(m.submit).toHaveBeenCalledTimes(1);
    expect(m.submit.mock.calls[0][1]).toMatchObject({payload:{deal_type:"sale",property_type:"apartment",location:"3/2 daha",rooms:3,area:75,price:35000,currency:"USD",floor:2,total_floors:5},contactPhone:"+998901234567",preferredChannel:"telegram"});
    expect(m.submit.mock.calls[0][3]).toBe("telegram");
    expect(m.messages.at(-1).markup.inline_keyboard[0][0].web_app.url).toContain("/kabinet?");
    await tap("submit_0");expect(m.submit).toHaveBeenCalledTimes(1);
  });
  it("uses server stickers and promo, paid listing still has no checkout before moderation",async()=>{
    m.cost=20000;await fillToPricing(true);expect(m.row.data.fields.rooms).toBeUndefined();
    await tap("s_top");await tap("next");expect(step()).toBe("site_promo");
    await say("BAD");expect(step()).toBe("site_promo");
    await say("PROMO");await tap("submit_24000");
    expect(m.submit.mock.calls[0][2]).toEqual(["top"]);expect(m.submit.mock.calls[0][5]).toBe("PROMO");
    expect(m.messages.at(-1).markup.inline_keyboard[0][0].web_app.url).toContain("/kabinet?");
  });
  it("charges only selected stickers on the first free application and shows Russian prompts",async()=>{
    m.lang="ru";await fillToPricing();expect(m.messages.at(-1).text).toContain("Первое бесплатно");
    await tap("s_top");await tap("next");await tap("skip");await tap("submit_5000");
    expect(m.submit.mock.calls[0][2]).toEqual(["top"]);expect(m.messages.at(-1).text).toContain("Заявка отправлена");
  });
  it("never submits after price changes without reconfirmation",async()=>{
    await fillToPricing();await tap("next");m.cost=20000;await tap("submit_0");
    expect(m.submit).not.toHaveBeenCalled();expect(step()).toBe("site_confirm");await tap("submit_20000");expect(m.submit).toHaveBeenCalledTimes(1);
  });
  it("requires registration, ignores a different chat, preserves draft on bad input",async()=>{
    m.registered=false;await start();expect(step()).toBe("site_register");expect(m.registeredPrompt).toHaveBeenCalled();
    await routeSiteListingCallback(456,actor,"tg_ariza");expect(step()).toBe("site_register");
    m.registered=true;expect(await routeSiteListingRegistration(actor.id,actor)).toBe(true);expect(step()).toBe("site_deal");
    await tap("sale");await tap("apartment");await say("x");expect(step()).toBe("site_info");await tap("manual");
    await say("5/2");await say("99");expect(m.row.data.question).toBe("currency");
  });
  it("stores accepted photos privately, rejects duplicates, and does not disturb legacy drafts",async()=>{
    m.row={step:"info",data:{lang:"uz"},expires_at:new Date(Date.now()+10000).toISOString(),telegram_user_id:actor.id};
    await start();expect(step()).toBe("info");
    m.row=null;await start();await tap("sale");await tap("land");await tap("manual");await say("5/2");await say("25000");await tap("USD");await say("4");await say("bor");await say("bor");await say("yoq");await tap("ok");
    const msg={chat:{type:"private",id:actor.id},from:actor,photo:[{file_id:"x",file_unique_id:"x"}]};
    await routeSiteListingMessage(msg,false);await routeSiteListingMessage(msg,false);
    expect(m.upload).toHaveBeenCalledTimes(1);expect(m.row.data.photos).toHaveLength(1);await tap("next");expect(step()).toBe("site_geo");
    await routeSiteListingMessage({chat:{type:"private",id:actor.id},from:actor,location:{latitude:41,longitude:70}},false);
    expect(step()).toBe("site_name");expect(m.row.data.fields.latitude).toBe(41);
  });
  it("blocked customers cannot submit; unavailable paid orders cannot be created",async()=>{
    await fillToPricing();await tap("next");m.blocked=true;await tap("submit_0");expect(m.submit).not.toHaveBeenCalled();
    m.row=null;m.blocked=false;m.cost=20000;await fillToPricing();m.payments=false;await tap("next");await tap("skip");
    expect(step()).toBe("site_confirm");expect(m.submit).not.toHaveBeenCalled();await tap("submit_20000");expect(m.submit).toHaveBeenCalledTimes(1);
  });
});

it.each(["3 хонали, 75 квадрат, 35 минг доллар","3 xonali, 75 kvadrat, 35 ming dollar","3 комнаты, 75 м², 35 тыс. долларов"])("extracts apartment facts %s",async text=>{
  await start();await tap("sale");await tap("apartment");await say("Адрес: Ангрен, "+text+", этаж 2/5");
  expect(m.row.data.fields).toMatchObject({rooms:3,area:75,price:35000,currency:"USD",floor:2,total_floors:5});
  expect(step()).toBe("site_preview");
});

it("only asks for missing utilities and ignores a stale keyboard",async()=>{
  await start();await tap("sale");await tap("land");
  await say("Адрес: Ангрен, 6 соток, 15000 USD, газ есть, вода нет");
  expect(m.row.data.question).toBe("power");
  await say("есть");expect(step()).toBe("site_preview");
  await tap("fix_price");await say("16000");
  expect(m.row.data.fields.price).toBe(16000);
  expect(m.row.data.fields.plot).toBe(6);
});
it("keeps the selected commercial category",async()=>{
  await start();await tap("rent");await tap("commercial");
  await say("Адрес: Ангрен, 200 м², 400 USD, назначение: склад, характеристики: отдельный вход");
  expect(step()).toBe("site_preview");
  expect(m.row.data.extras).toMatchObject({purpose:"склад",features:"отдельный вход"});
  await tap("ok");await tap("ok");expect(step()).toBe("site_photos");
});

describe("Workers Free voice",()=>{
  async function draft(){
    vi.stubEnv("CF_VOICE_ACCOUNT_ID","a".repeat(32));
    vi.stubEnv("CF_VOICE_TOKEN","mock-only");
    vi.stubEnv("CF_VOICE_PLAN","free");
    await start();await tap("sale");await tap("apartment");
    return {chat:{type:"private",id:actor.id},from:actor,message_id:++mid,voice:{file_id:"voice",duration:25}};
  }
  it("transcribes once and presents editable facts without submission",async()=>{
    const fetcher=vi.fn(async()=>Response.json({success:true,result:{text:"Адрес: Ангрен, 3 хонали, 75 квадрат, 35 минг доллар, этаж 2/5"}}));
    try{
      const msg=await draft();
      vi.stubGlobal("fetch",fetcher);
      await routeSiteListingMessage(msg,false);
      expect(step()).toBe("site_preview");
      expect(m.row.data.fields.price).toBe(35000);
      await routeSiteListingMessage(msg,false);
      expect(fetcher).toHaveBeenCalledTimes(1);
      expect(m.submit).not.toHaveBeenCalled();
    }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();}
  });
  it.each(["paid","long","timeout","quota"])("preserves text intake on %s",async reason=>{
    const fetcher=vi.fn(async()=>{
      if(reason==="timeout")throw new Error("timeout");
      return new Response(null,{status:429});
    });
    try{
      const msg=await draft();
      vi.stubGlobal("fetch",fetcher);
      if(reason==="paid")vi.stubEnv("CF_VOICE_PLAN","paid");
      if(reason==="long")msg.voice.duration=61;
      await routeSiteListingMessage(msg,false);
      expect(step()).toBe("site_info");
      expect(fetcher).toHaveBeenCalledTimes(["paid","long"].includes(reason)?0:1);
      await say("Адрес: Ангрен, 3 комнаты, 75 м², 35000 USD, этаж 2/5");
      expect(step()).toBe("site_preview");
    }finally{vi.unstubAllGlobals();vi.unstubAllEnvs();}
  });
});
