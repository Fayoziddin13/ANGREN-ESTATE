"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { useLanguage } from "@/context/LanguageContext";
import { useAuth } from "@/context/AuthContext";
import { useTelegram } from "@/context/TelegramContext";
import { monApi, formatSum } from "@/lib/monetization/client";
import { Header } from "@/components/layout/Header";

type Sticker={code:string;label_uz:string;label_ru:string;price_uzs:number};
type Offer={base:number;stickers:Sticker[];order_id?:string;property_id?:string};
function redirect(data:Offer,locale:string){
  const target=data.order_id?"/kabinet/tolov/"+data.order_id:data.property_id?"/properties/"+data.property_id:null;
  if(target)window.location.replace(target+"?lang="+locale);
  return Boolean(target);
}

export default function StickerCheckout(){
  const {id}=useParams<{id:string}>();
  const {locale:lang}=useLanguage();
  const locale=lang==="ru"?"ru":"uz";
  const t=(uz:string,ru:string)=>locale==="ru"?ru:uz;
  const {user,loading,openAuthModal}=useAuth();
  const {isTelegram}=useTelegram();
  const [offer,setOffer]=useState<Offer>();
  const [codes,setCodes]=useState<string[]>([]);
  const [error,setError]=useState("");
  const [busy,setBusy]=useState(false);
  const url="/api/listings/checkout/"+encodeURIComponent(id);
  useEffect(()=>{
    let active=true;
    setOffer(undefined);setCodes([]);setError("");
    if(user||isTelegram)monApi<Offer>(url,{},locale).then(r=>{
      if(!active)return;
      if(!r.ok||!r.data)setError(r.message||"Error");
      else if(!redirect(r.data,locale))setOffer(r.data);
    }).catch(()=>{if(active)setError(locale==="ru"?"Ошибка сети":"Tarmoq xatosi");});
    return ()=>{active=false;};
  },[user,isTelegram,url,locale]);
  const total=offer?.stickers.reduce((n,s)=>codes.includes(s.code)?n+Number(s.price_uzs):n,offer.base)??0;
  async function confirm(){
    setBusy(true);setError("");
    try{
      const r=await monApi<Offer>(url,{method:"POST",body:JSON.stringify({codes,expected:total})},locale);
      if(r.ok&&r.data&&redirect(r.data,locale))return;
      setError(r.message||t("Qayta urinib ko‘ring","Повторите попытку"));
    }catch{setError(t("Tarmoq xatosi","Ошибка сети"));}
    setBusy(false);
  }
  return <><Header/><main className="mx-auto max-w-lg px-5 pt-28 pb-24 space-y-5">
    <h1 className="text-2xl font-bold">{t("Stikerlar va to‘lov","Стикеры и оплата")}</h1>
    {error&&<div role="alert" className="text-red-700">{error} <button onClick={()=>location.reload()} className="underline">{t("Yangilash","Обновить")}</button></div>}
    {!user&&!isTelegram&&!loading?<button onClick={()=>openAuthModal()}>{t("Kirish","Войти")}</button>:offer?<fieldset disabled={busy} className="space-y-3">
      <p className="flex justify-between">{t("E’lon","Объявление")}<b>{formatSum(offer.base,locale)}</b></p>
      <p>{t("Stikerlar ixtiyoriy. Bir nechtasini tanlash mumkin.","Стикеры необязательны. Можно выбрать несколько.")}</p>
      {offer.stickers.map(s=><label key={s.code} className="flex items-center gap-3 rounded-xl border p-4">
        <input type="checkbox" className="size-5 accent-emerald-700" checked={codes.includes(s.code)} onChange={()=>setCodes(prev=>prev.includes(s.code)?prev.filter(c=>c!==s.code):[...prev,s.code])}/>
        <span className="flex-1">{t(s.label_uz,s.label_ru)}</span><b>{formatSum(s.price_uzs,locale)}</b>
      </label>)}
      <p className="flex justify-between py-3 text-lg font-bold">{t("Jami","Итого")}<span>{formatSum(total,locale)}</span></p>
      <button onClick={confirm} className="w-full rounded-xl bg-emerald-700 text-white p-4 font-bold disabled:opacity-60">{busy?"…":total?t("To‘lovga o‘tish","Перейти к оплате"):t("Bepul joylash","Опубликовать бесплатно")}</button>
    </fieldset>:!error&&<p>{t("Yuklanmoqda…","Загрузка…")}</p>}
  </main></>;
}
