import { downloadTelegramFile } from "./telegramApi";

const MAX_BYTES = 2 * 1024 * 1024;
let backoffUntil = 0;

// Enable only on a verified Workers Free account. No billing API or secondary provider.
export function voiceReady() {
  return process.env.CF_VOICE_PLAN === "free" &&
    /^[a-f0-9]{32}$/i.test(process.env.CF_VOICE_ACCOUNT_ID || "") &&
    Boolean(process.env.CF_VOICE_TOKEN?.trim()) && Date.now() >= backoffUntil;
}

export async function transcribeVoice(voice: {file_id:string;duration:number;file_size?:number}) {
  if (!voiceReady() || !voice?.file_id || !Number.isFinite(voice.duration) ||
      voice.duration <= 0 || voice.duration > 60 || (voice.file_size ?? 0) > MAX_BYTES) return null;
  try {
    const signal = AbortSignal.timeout(15000);
    const file = await downloadTelegramFile(voice.file_id, MAX_BYTES,
      (input,init)=>fetch(input,{...init,signal,cache:"no-store",redirect:"error"}));
    if (!file || "tooBig" in file || file.bytes.toString("ascii",0,4)!=="OggS") return null;
    const response = await fetch(
      "https://api.cloudflare.com/client/v4/accounts/"+process.env.CF_VOICE_ACCOUNT_ID+"/ai/run/@cf/openai/whisper-large-v3-turbo",
      {method:"POST", signal, cache:"no-store", redirect:"error",
       headers:{"Content-Type":"application/json",Authorization:"Bearer "+process.env.CF_VOICE_TOKEN},
       body:JSON.stringify({audio:file.bytes.toString("base64"),task:"transcribe",vad_filter:true})});
    if (response.status===429 || response.status===402) backoffUntil=Date.now()+60000;
    if (!response.ok) return null;
    const data = await response.json();
    const text = data?.result?.text;
    if (data?.success!==true || typeof text!=="string") return null;
    const clean=text.trim();
    return clean.length>=3 && clean.length<=1350 && /[a-zа-яёўқғҳ0-9]/iu.test(clean) ? clean : null;
  } catch {
    // Never log bot URLs, audio, transcripts, or provider responses.
    return null;
  }
}
