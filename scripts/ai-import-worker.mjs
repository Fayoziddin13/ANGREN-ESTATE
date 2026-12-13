#!/usr/bin/env node
/**
 * AI listing import worker — runs on the owner's computer, free, no paid APIs.
 *
 *   npm run ai-import:worker -- --check              tools check (ffmpeg, faster-whisper, Ollama)
 *   npm run ai-import:worker -- --once               analyse one queued job and exit
 *   npm run ai-import:worker -- --loop               keep polling the queue (Ctrl+C to stop)
 *   npm run ai-import:worker -- --pending            print how many jobs wait (GitHub Actions: step output)
 *   npm run ai-import:worker -- --file v.mp4 --text "caption" --dry-run   local test, no database
 *   npm run ai-import:worker -- --voice a.ogg,b.ogg --dry-run              voice notes, no database
 *
 * Options: --env <file> (default .env.local), --interval <sec> (default 30), --worker <name>,
 *          --max-minutes <n> (--once: take no new job after n minutes; for the cloud run).
 * In GitHub Actions (GITHUB_ACTIONS=true) transcripts are not printed: run logs may be readable by others.
 * Env: NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, TELEGRAM_BOT_TOKEN (required for the queue);
 *      AI_IMPORT_LLM=ollama|none (default none), OLLAMA_URL, OLLAMA_MODEL (default qwen3:4b-instruct),
 *      WHISPER_MODEL (default large-v3), AI_IMPORT_PYTHON (default python),
 *      META_OEMBED_TOKEN (optional: official Instagram oEmbed caption, only with a Meta app token).
 *
 * Pipeline: claim job (database lock) → the seller's voice notes (bot application) → one audio →
 * faster-whisper transcript → video from Telegram (≤20 MB, the Bot API limit) → sha256 (same video
 * sent twice) → ffprobe → ffmpeg audio → faster-whisper transcript → a candidate frame every ~2.5 s,
 * sharpness/brightness scored, people found (YOLOX-nano, people.py) → 3–4 spread-out frames, those
 * without people first, uploaded to the private bucket → rules extractor (+ optional local LLM whose
 * every value must quote the source text) → merge with the user's answers and admin edits → draft
 * «draft_ready» → the bot tells the seller what was understood. Nothing is ever published: the
 * admin converts drafts by hand.
 */
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import * as core from "../src/lib/aiImport/core.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const BUCKET = "listing-imports";
/** One candidate frame every ~2.5 s (12–48): a moment without the realtor in shot is often short. */
const FRAME_STEP_SEC = 2.5;
const FRAME_CANDIDATES_MIN = 12;
const FRAME_CANDIDATES_MAX = 48;

// ------------------------------------------------------------------ args / env ---

function parseArgs(argv) {
  const out = { flags: new Set(), values: {} };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (["env", "interval", "worker", "file", "text", "voice", "job", "max-minutes"].includes(key) && next !== undefined) {
      out.values[key] = next;
      i++;
    } else out.flags.add(key);
  }
  return out;
}

function loadEnvFile(file) {
  const p = path.isAbsolute(file) ? file : path.join(ROOT, file);
  if (!fs.existsSync(p)) return false;
  for (const line of fs.readFileSync(p, "utf8").split(/\r?\n/)) {
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/.exec(line);
    if (!m || process.env[m[1]] !== undefined) continue;
    let v = m[2];
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    process.env[m[1]] = v;
  }
  return true;
}

const args = parseArgs(process.argv.slice(2));
loadEnvFile(args.values.env || ".env.local");

const CFG = {
  supabaseUrl: process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || "",
  serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY || "",
  botToken: process.env.TELEGRAM_BOT_TOKEN || "",
  llm: (process.env.AI_IMPORT_LLM || "none").toLowerCase(),
  ollamaUrl: (process.env.OLLAMA_URL || "http://127.0.0.1:11434").replace(/\/$/, ""),
  ollamaModel: process.env.OLLAMA_MODEL || "qwen3:4b-instruct",
  whisperModel: process.env.WHISPER_MODEL || "large-v3",
  python: process.env.AI_IMPORT_PYTHON || "python",
  oembedToken: process.env.META_OEMBED_TOKEN || "",
  /** The site resumes a bot conversation once its voice notes are transcribed (signed call). */
  siteUrl: (process.env.AI_IMPORT_SITE_URL || "https://angrenestate.uz").replace(/\/$/, ""),
  worker: args.values.worker || `pc-${os.hostname()}`.slice(0, 60),
  interval: Math.max(5, Number(args.values.interval) || 30),
  maxMinutes: Number(args.values["max-minutes"]) > 0 ? Number(args.values["max-minutes"]) : null,
  /** Cloud run: keep personal data (speech, phone numbers) out of the job log. */
  quiet: process.env.GITHUB_ACTIONS === "true",
};

const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

// --------------------------------------------------------------- processes ---

function run(cmd, argv, { timeoutMs = 120_000, input } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, argv, { windowsHide: true });
    const out = [];
    const err = [];
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`${path.basename(cmd)} timed out`));
    }, timeoutMs);
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString("utf8");
      const stderr = Buffer.concat(err).toString("utf8");
      if (code === 0) resolve({ stdout, stderr });
      else reject(new Error(`${path.basename(cmd)} exited ${code}: ${stderr.slice(-600)}`));
    });
    if (input) child.stdin.end(input);
  });
}

async function probe(file) {
  const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", file]);
  const j = JSON.parse(stdout);
  const v = (j.streams || []).find((s) => s.codec_type === "video");
  const a = (j.streams || []).find((s) => s.codec_type === "audio");
  return {
    duration: Number(j.format?.duration) || Number(v?.duration) || 0,
    width: Number(v?.width) || null,
    height: Number(v?.height) || null,
    hasVideo: Boolean(v),
    hasAudio: Boolean(a),
  };
}

/** Speech of one or more files (a video, or the seller's voice notes joined in order) → text. */
async function transcribe(files, dir) {
  const inputs = Array.isArray(files) ? files : [files];
  const wav = path.join(dir, "audio.wav");
  const argv = ["-v", "error", "-y"];
  for (const f of inputs) argv.push("-i", f);
  if (inputs.length > 1) {
    argv.push("-filter_complex", `${inputs.map((_, i) => `[${i}:a]`).join("")}concat=n=${inputs.length}:v=0:a=1[a]`, "-map", "[a]");
  } else argv.push("-vn");
  argv.push("-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav);
  await run("ffmpeg", argv, { timeoutMs: 180_000 });
  const { stdout } = await run(CFG.python, [path.join(HERE, "ai-import", "transcribe.py"), wav, "--model", CFG.whisperModel], { timeoutMs: 15 * 60_000 });
  const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() || "{}";
  return JSON.parse(line);
}

/** Each audio file read on its own (the seller's voice notes), one Whisper model load. */
async function transcribeEach(files, dir) {
  if (!files.length) return [];
  const wavs = [];
  for (const [i, f] of files.entries()) {
    const wav = path.join(dir, `each-${i}.wav`);
    await run("ffmpeg", ["-v", "error", "-y", "-i", f, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wav], { timeoutMs: 180_000 });
    wavs.push(wav);
  }
  const { stdout } = await run(CFG.python, [path.join(HERE, "ai-import", "transcribe.py"), ...wavs, "--model", CFG.whisperModel], { timeoutMs: 15 * 60_000 });
  const j = JSON.parse(stdout.trim().split(/\r?\n/).filter(Boolean).pop() || "{}");
  return files.length === 1 ? [j] : Array.isArray(j.results) ? j.results : [];
}

/** Sharpness (inverse of ffmpeg blurdetect) and brightness of one frame → 0..1 score. */
async function scoreFrame(jpg) {
  try {
    const { stderr } = await run("ffmpeg", [
      "-v", "info", "-i", jpg,
      "-vf", "scale=480:-2,blurdetect=block_width=32:block_height=32,signalstats,metadata=mode=print",
      "-f", "null", "-",
    ], { timeoutMs: 30_000 });
    const blur = Number(/lavfi\.blur=([\d.]+)/.exec(stderr)?.[1]);
    const yavg = Number(/lavfi\.signalstats\.YAVG=([\d.]+)/.exec(stderr)?.[1]);
    const sharp = Number.isFinite(blur) ? Math.max(0, 1 - blur / 12) : 0.5;
    const light = Number.isFinite(yavg) ? Math.max(0, 1 - Math.abs(yavg - 125) / 125) : 0.5;
    return Math.round((sharp * 0.7 + light * 0.3) * 1000) / 1000;
  } catch {
    const size = (await fsp.stat(jpg)).size;
    return Math.min(1, size / 400_000);
  }
}

/** People in each frame (scripts/ai-import/people.py); null when the check cannot run. */
async function detectPeople(files) {
  if (!files.length) return null;
  try {
    const { stdout } = await run(CFG.python, [path.join(HERE, "ai-import", "people.py"), ...files], { timeoutMs: 5 * 60_000 });
    const line = stdout.trim().split(/\r?\n/).filter(Boolean).pop() || "[]";
    const byFile = new Map();
    for (const r of JSON.parse(line)) if (!r.error && Array.isArray(r.people)) byFile.set(r.file, r.people);
    return byFile;
  } catch (e) {
    log(`   people check unavailable: ${String(e.message || e).slice(0, 200)}`);
    return null;
  }
}

/**
 * Candidate frames → the 2–3 listing photos (core.chooseFrames): frames without people first,
 * spread out in time, sharp and well lit.
 */
async function pickFrames(videoFile, duration, dir) {
  if (!duration || duration < 1) return { frames: [], checked: 0, peopleFree: null };
  const count = Math.min(FRAME_CANDIDATES_MAX, Math.max(FRAME_CANDIDATES_MIN, Math.round(duration / FRAME_STEP_SEC)));
  const times = [];
  for (let i = 0; i < count; i++) times.push(Math.round((duration * (0.06 + (0.88 * i) / (count - 1))) * 100) / 100);
  const cands = [];
  for (const [i, t] of times.entries()) {
    const jpg = path.join(dir, `cand-${i}.jpg`);
    try {
      await run("ffmpeg", ["-v", "error", "-y", "-ss", String(t), "-i", videoFile, "-frames:v", "1", "-vf", "scale='min(1280,iw)':-2", "-q:v", "3", jpg], { timeoutMs: 60_000 });
      if (fs.existsSync(jpg)) cands.push({ file: jpg, time: t, score: await scoreFrame(jpg) });
    } catch {
      /* a frame that cannot be decoded is skipped */
    }
  }
  const people = await detectPeople(cands.map((c) => c.file));
  for (const c of cands) c.people = people ? (people.get(c.file) ?? null) : null;
  const peopleFree = people ? cands.filter((c) => core.frameHasPerson(c.people) === false).length : null;
  return { frames: core.chooseFrames(cands, duration), checked: cands.length, peopleFree };
}

const frameLabel = (f) => `${f.time}s(${f.score}${f.hasPerson ? ", person" : f.hasPerson === false ? ", no person" : ""})`;

// --------------------------------------------------------------- extraction ---

const LLM_FIELDS = ["deal_type", "property_type", "price", "currency", "rooms", "area_sqm", "area_sotikh", "floor", "total_floors", "renovation", "address"];

function evidenceFound(source, quote, value) {
  const q = core.normalizeText(String(quote || "")).replace(/\s+/g, " ").trim();
  if (q.length < 2) return false;
  const s = core.normalizeText(source).replace(/\s+/g, " ");
  if (!s.includes(q)) return false;
  if (typeof value === "number" && /\d/.test(q)) {
    const digits = String(Math.trunc(value)).replace(/0+$/, "") || "0";
    // A quote with digits must carry the number (or its leading digits: "55 000", "55 ming").
    if (!q.replace(/[\s.,]/g, "").includes(digits)) return false;
  }
  return true;
}

/**
 * Optional local LLM (Ollama). It only proposes; a value is kept when its quoted evidence is
 * really in the text, it passes the same validation as admin input, and it gets low confidence.
 */
async function llmCandidates(text) {
  if (CFG.llm !== "ollama" || !text || text.length < 15) return { candidates: [], used: null };
  const system =
    "You extract real-estate listing facts from Uzbek (Latin or Cyrillic) or Russian text from Angren, Uzbekistan. " +
    "Use ONLY facts that are explicitly stated. Never guess. If a fact is not stated, use null. " +
    "property_type is one of: apartment, house_yard, land, commercial, new_build, other. deal_type: sale or rent. " +
    "renovation: none, cosmetic, euro, designer. currency: USD or UZS. price is the full number (55 ming $ = 55000). " +
    "For every non-null field copy the exact words from the text that state it into evidence. " +
    'Answer with JSON only: {"fields":{...},"evidence":{...}}';
  const body = {
    model: CFG.ollamaModel,
    stream: false,
    format: "json",
    options: { temperature: 0, num_ctx: 4096 },
    messages: [
      { role: "system", content: system },
      { role: "user", content: text.slice(0, 6000) },
    ],
  };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 180_000);
  try {
    const res = await fetch(`${CFG.ollamaUrl}/api/chat`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ctrl.signal });
    if (!res.ok) throw new Error(`ollama HTTP ${res.status}`);
    const j = await res.json();
    const parsed = JSON.parse(j?.message?.content || "{}");
    const fields = parsed.fields || {};
    const evidence = parsed.evidence || {};
    const out = [];
    for (const key of LLM_FIELDS) {
      const raw = fields[key];
      if (raw === null || raw === undefined || raw === "" || key === "currency") continue;
      // A price without a stated currency is not taken (the currency would be a guess).
      if (key === "price" && fields.currency !== "USD" && fields.currency !== "UZS") continue;
      const clean = core.sanitizeDraftFields({ [key]: raw, ...(key === "price" ? { currency: fields.currency } : {}) });
      const value = clean[key];
      if (value === undefined) continue;
      if (!evidenceFound(text, evidence[key], value)) continue;
      out.push({
        field: key,
        value: key === "price" ? { amount: value, currency: clean.currency } : value,
        confidence: 0.55,
        source: "llm",
        evidence: String(evidence[key]).slice(0, 200),
      });
    }
    return { candidates: out, used: `ollama:${CFG.ollamaModel}` };
  } catch (e) {
    log("   LLM skipped:", e.message);
    return { candidates: [], used: null };
  } finally {
    clearTimeout(timer);
  }
}

/** Official Instagram oEmbed (Meta app token required). Only the public caption/title is used. */
async function oembedCaption(url) {
  if (!CFG.oembedToken || !url) return null;
  try {
    const u = `https://graph.facebook.com/v21.0/instagram_oembed?url=${encodeURIComponent(url)}&omitscript=true&access_token=${encodeURIComponent(CFG.oembedToken)}`;
    const res = await fetch(u);
    if (!res.ok) return null;
    const j = await res.json();
    if (typeof j.title === "string" && j.title.trim()) return j.title.trim();
    if (typeof j.html === "string") {
      const text = j.html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
      return text || null;
    }
  } catch {
    /* oEmbed is optional */
  }
  return null;
}

/** Everything a job's draft is built from. Pure apart from the optional LLM call. */
async function buildDraft({ captionText, extraText = null, voiceText, oembedText, transcript, userAnswers, adminFields, lang = "uz" }) {
  const candidates = [
    ...core.extractFromText(captionText, "user_text"),
    ...core.extractFromText(extraText, "user_text"),
    ...core.extractFromText(voiceText, "user_voice"),
    ...core.extractFromText(oembedText, "instagram_caption"),
    ...core.extractFromText(transcript, "transcript"),
  ];
  const llmText = [captionText, extraText, voiceText, oembedText, transcript].filter(Boolean).join("\n\n");
  const llm = await llmCandidates(llmText);
  candidates.push(...llm.candidates);
  // The description, a little more detailed than the form, from everything that was said.
  const merged = core.mergeWithDescription(candidates, { user: userAnswers, admin: adminFields }, [captionText, voiceText, extraText, oembedText, transcript], lang);
  return {
    ...merged,
    extractor: llm.used ? `rules+${llm.used}` : "rules",
    source_text:
      [captionText, voiceText ? `🎙 ${voiceText}` : null, extraText ? `➕ ${extraText}` : null, oembedText ? `Instagram: ${oembedText}` : null].filter(Boolean).join("\n\n") || null,
  };
}

// ----------------------------------------------------------------- database ---

let db = null;
function database() {
  if (db) return db;
  if (!CFG.supabaseUrl || !CFG.serviceKey) throw new Error("NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY are missing in the env file");
  db = createClient(CFG.supabaseUrl, CFG.serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });
  return db;
}

async function jobLog(jobId, level, event, message, details) {
  const { error } = await database().from("listing_import_logs").insert({ job_id: jobId, level, event, message: message ? String(message).slice(0, 2000) : null, details: details || null, actor: `worker:${CFG.worker}` });
  if (error) log("   log insert failed:", error.message);
}

async function downloadTelegramFile(fileId, dest, what = "video") {
  if (!CFG.botToken) throw Object.assign(new Error("TELEGRAM_BOT_TOKEN is missing"), { retryable: false });
  const meta = await fetch(`https://api.telegram.org/bot${CFG.botToken}/getFile?file_id=${encodeURIComponent(fileId)}`).then((r) => r.json()).catch(() => null);
  if (!meta?.ok || !meta.result?.file_path) {
    // "file is too big" (over 20 MB) or an expired file id: retrying will not help.
    throw Object.assign(new Error(`telegram getFile failed: ${meta?.description || "no answer"}`), { retryable: !meta || meta.error_code >= 500 });
  }
  if (meta.result.file_size && meta.result.file_size > core.MAX_VIDEO_BYTES) {
    throw Object.assign(new Error(`${what} is larger than 20 MB`), { retryable: false });
  }
  const res = await fetch(`https://api.telegram.org/file/bot${CFG.botToken}/${meta.result.file_path}`);
  if (!res.ok) throw new Error(`telegram download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > core.MAX_VIDEO_BYTES) throw Object.assign(new Error(`${what} is larger than 20 MB`), { retryable: false });
  await fsp.writeFile(dest, buf);
  return buf;
}

async function similarObjects(fields, jobId) {
  if (!fields.property_type) return [];
  const out = [];
  const since = new Date(Date.now() - 180 * 864e5).toISOString();
  const { data: jobs } = await database()
    .from("listing_import_jobs")
    .select("id, status, property_type, listing_import_drafts(fields)")
    .eq("property_type", fields.property_type)
    .neq("status", "rejected")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(200);
  for (const j of jobs || []) {
    if (j.id === jobId) continue;
    const d = Array.isArray(j.listing_import_drafts) ? j.listing_import_drafts[0] : j.listing_import_drafts;
    if (core.isLikelySameObject(fields, { property_type: j.property_type, ...(d?.fields || {}) })) out.push({ id: j.id, status: j.status, kind: "import" });
  }
  const { data: props } = await database()
    .from("properties")
    .select("id, status, property_type, deal_type, rooms, area_sqm, area_sotikh, floor, price_usd, price_uzs")
    .eq("property_type", fields.property_type)
    .in("status", ["published", "draft"])
    .order("created_at", { ascending: false })
    .limit(500);
  for (const p of props || []) {
    const usd = Number(p.price_usd) || (Number(p.price_uzs) ? Number(p.price_uzs) / core.USD_UZS_RATE : 0);
    const other = {
      property_type: p.property_type,
      deal_type: p.deal_type || undefined,
      rooms: Number(p.rooms) > 1 ? Number(p.rooms) : undefined,
      area_sqm: Number(p.area_sqm) || undefined,
      area_sotikh: Number(p.area_sotikh) || undefined,
      floor: Number(p.floor) > 1 ? Number(p.floor) : undefined,
      price: usd || undefined,
      currency: usd ? "USD" : undefined,
    };
    if (core.isLikelySameObject(fields, other)) out.push({ id: p.id, status: p.status, kind: "property" });
  }
  return out.slice(0, 10);
}

async function processJob(job) {
  const sb = database();
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ai-import-"));
  const started = Date.now();
  try {
    const [{ data: media }, { data: draftRow }] = await Promise.all([
      sb.from("listing_import_media").select("*").eq("job_id", job.id).eq("removed", false).order("sort_order"),
      sb.from("listing_import_drafts").select("fields, field_sources").eq("job_id", job.id).maybeSingle(),
    ]);
    // Analyse the first video the bot can download (≤20 MB, ≤3 minutes).
    const videos = (media || []).filter((m) => m.kind === "video" && m.telegram_file_id);
    const video = videos.find((m) => core.isAnalysableVideo({ size: m.size_bytes, duration: m.duration_sec })) || videos[0];
    const userData = job.user_data || {};
    const userAnswers = { ...(userData.answers || {}) };
    if (job.contact_phone && !userAnswers.contact_phone) userAnswers.contact_phone = job.contact_phone;
    const adminFields = {};
    for (const [k, src] of Object.entries(draftRow?.field_sources || {})) {
      if (src === "admin" && draftRow?.fields?.[k] !== undefined) adminFields[k] = draftRow.fields[k];
    }
    if (draftRow?.field_sources?.latitude === "admin" || draftRow?.field_sources?.location === "admin") {
      adminFields.latitude = draftRow.fields?.latitude;
      adminFields.longitude = draftRow.fields?.longitude;
    }

    let transcript = null;
    let transcriber = null;
    const possible = [];

    // The seller's voice notes from the bot, read as the seller's own words. Most were already
    // transcribed while the seller was still in the chat; only the rest are read here.
    const voices = (Array.isArray(userData.voices) ? userData.voices : [])
      .filter((v) => v && typeof v.file_id === "string" && v.file_id)
      .slice(0, core.MAX_INTAKE_VOICES);
    const todo = voices.filter((v) => typeof v.text !== "string" && !v.failed);
    if (todo.length) {
      try {
        const files = [];
        const which = [];
        for (const [i, v] of todo.entries()) {
          const f = path.join(dir, `voice-${i}.audio`);
          try {
            await downloadTelegramFile(v.file_id, f, "voice note");
            files.push(f);
            which.push(v);
          } catch (e) {
            v.failed = true;
            await jobLog(job.id, "warn", "voice_download_failed", e.message, { index: i });
          }
        }
        const results = await transcribeEach(files, dir);
        for (const [i, v] of which.entries()) {
          const r = results[i];
          if (r && !r.error) {
            v.text = String(r.text || "");
            transcriber = transcriber || `faster-whisper:${CFG.whisperModel}:${r.language || "?"}:${r.device || "?"}`;
          } else v.failed = true;
        }
        log(`   voice notes transcribed now: ${which.length}/${todo.length}`);
      } catch (e) {
        await jobLog(job.id, "warn", "voice_transcription_failed", e.message);
      }
    }
    const voiceText = voices.map((v) => (typeof v.text === "string" ? v.text : "")).filter((t) => t.trim()).join("\n\n") || null;
    if (voices.length) {
      if (!CFG.quiet) log(`   voice: ${String(voiceText || "").slice(0, 120)}`);
      userData.voices = voices;
      userData.voice_text = voiceText;
      await sb.from("listing_import_jobs").update({ user_data: userData }).eq("id", job.id);
    }

    if (video) {
      const file = path.join(dir, "video.mp4");
      const buf = await downloadTelegramFile(video.telegram_file_id, file);
      const sha = crypto.createHash("sha256").update(buf).digest("hex");
      const info = await probe(file);
      if (!info.hasVideo) throw Object.assign(new Error("the file has no video stream"), { retryable: false });
      if (info.duration > core.MAX_VIDEO_SECONDS + 5) throw Object.assign(new Error("video is longer than 3 minutes"), { retryable: false });
      await sb.from("listing_import_media").update({ content_sha256: sha, duration_sec: info.duration || null, width: info.width, height: info.height, size_bytes: buf.length }).eq("id", video.id);
      const { data: same } = await sb.from("listing_import_media").select("job_id").eq("content_sha256", sha).neq("job_id", job.id).limit(5);
      for (const s of same || []) possible.push({ id: s.job_id, kind: "import", reason: "same_video" });
      if (possible.length) await jobLog(job.id, "warn", "duplicate_video", "the same video file is in another application", { jobs: possible.map((p) => p.id) });

      if (info.hasAudio) {
        try {
          const t = await transcribe(file, dir);
          transcript = t.text || null;
          transcriber = transcriber || `faster-whisper:${CFG.whisperModel}:${t.language || "?"}:${t.device || "?"}`;
          log(`   transcript (${t.language}${t.detected_language && t.detected_language !== t.language ? `, heard as ${t.detected_language}` : ""}, ${Math.round(t.duration)}s): ${CFG.quiet ? `${String(transcript || "").length} chars` : String(transcript || "").slice(0, 120)}`);
        } catch (e) {
          await jobLog(job.id, "warn", "transcription_failed", e.message);
        }
      }

      const { frames, checked, peopleFree } = await pickFrames(file, info.duration, dir);
      if (peopleFree === 0 && frames.length) {
        await jobLog(job.id, "info", "frames_all_people", "every video frame shows a person: frames are kept but not selected for the listing", { checked });
      }
      const hasUserPhotos = (media || []).some((m) => m.kind === "photo");
      for (const [i, f] of frames.entries()) {
        const storagePath = `${job.id}/frames/f${i + 1}.jpg`;
        const bytes = await fsp.readFile(f.file);
        const up = await sb.storage.from(BUCKET).upload(storagePath, bytes, { contentType: "image/jpeg", upsert: true });
        if (up.error) {
          await jobLog(job.id, "warn", "frame_upload_failed", up.error.message, { storagePath });
          continue;
        }
        await sb.from("listing_import_media").upsert(
          {
            job_id: job.id,
            kind: "frame",
            origin: "worker",
            storage_path: storagePath,
            mime: "image/jpeg",
            size_bytes: bytes.length,
            frame_time_sec: f.time,
            quality_score: f.score,
            // A frame with a person is offered to the admin but not put in the listing by default.
            selected: !hasUserPhotos && f.hasPerson !== true,
            removed: false,
            sort_order: 100 + i,
          },
          { onConflict: "storage_path" }
        );
      }
      log(`   frames: ${frames.map(frameLabel).join(", ") || "none"} · without people ${peopleFree ?? "?"}/${checked}`);
    }

    const oembedText = await oembedCaption(job.source_url);
    const draft = await buildDraft({
      captionText: userData.info_text || userData.message_text || null,
      extraText: typeof userData.extra_text === "string" ? userData.extra_text : null,
      voiceText,
      oembedText,
      transcript,
      userAnswers,
      adminFields,
      lang: job.language === "ru" ? "ru" : "uz",
    });
    const similar = await similarObjects(draft.fields, job.id).catch(() => []);
    for (const s of similar) if (!possible.some((p) => p.id === s.id)) possible.push(s);
    const fingerprint = core.objectFingerprint(draft.fields);
    const { error } = await sb.rpc("listing_import_complete_job", {
      p_job_id: job.id,
      p_worker: CFG.worker,
      p_draft: {
        ...draft,
        transcript,
        transcriber,
        possible_duplicates: possible,
        fingerprint,
        duplicate_of: possible.find((p) => p.kind !== "property")?.id || null,
      },
    });
    if (error) throw new Error(`complete failed: ${error.message}`);
    await jobLog(job.id, "info", "analysed", `draft ready in ${Math.round((Date.now() - started) / 1000)}s`, {
      unknown: draft.unknown_fields,
      conflicts: draft.conflicts.length,
      extractor: draft.extractor,
      transcriber,
    });
    log(`   ✔ ${job.id}: unknown=[${draft.unknown_fields.join(", ")}] conflicts=${draft.conflicts.length}`);
  } catch (e) {
    const retryable = e.retryable !== false;
    const { data: next } = await sb.rpc("listing_import_fail_job", { p_job_id: job.id, p_worker: CFG.worker, p_error: String(e.message).slice(0, 1000), p_retryable: retryable });
    log(`   ✖ ${job.id}: ${e.message} → ${next || "?"}`);
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Signed call to the site: the voice notes of this Telegram user's application are transcribed. */
async function notifySite(userId) {
  const ts = Math.floor(Date.now() / 1000);
  const signature = crypto.createHmac("sha256", CFG.serviceKey.trim()).update(`voice:${userId}:${ts}`).digest("hex");
  try {
    const res = await fetch(`${CFG.siteUrl}/api/ai-import/voice`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-AI-Import-Signature": signature },
      body: JSON.stringify({ user_id: userId, ts }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) log(`   site answered ${res.status} to the voice callback`);
    return res.ok;
  } catch (e) {
    log(`   voice callback failed: ${e.message}`);
    return false;
  }
}

const sessionsWithVoice = () =>
  database()
    .from("telegram_bot_sessions")
    .select("telegram_user_id, data", { count: "exact" })
    .eq("flow", "listing_intake")
    .eq("data->>voice_pending", "true")
    .gt("expires_at", new Date().toISOString());

/**
 * Voice notes of applications still in the chat: transcribed at once, written into the
 * session, and the site is told so the bot can go on (the seller may be waiting).
 */
async function processSessionVoices() {
  const sb = database();
  const { data: rows, error } = await sessionsWithVoice().order("updated_at").limit(20);
  if (error) {
    log(`session check failed: ${error.message}`);
    return 0;
  }
  let done = 0;
  for (const row of rows || []) {
    const userId = Number(row.telegram_user_id);
    const todo = (Array.isArray(row.data?.voices) ? row.data.voices : []).filter((v) => v && v.file_id && typeof v.text !== "string" && !v.failed);
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ai-import-voice-"));
    const texts = new Map();
    const failed = new Set();
    try {
      const files = [];
      const ids = [];
      for (const [i, v] of todo.entries()) {
        const f = path.join(dir, `voice-${i}.audio`);
        try {
          await downloadTelegramFile(v.file_id, f, "voice note");
          files.push(f);
          ids.push(v.file_unique_id);
        } catch (e) {
          log(`   voice download failed: ${e.message}`);
          failed.add(v.file_unique_id);
        }
      }
      const results = await transcribeEach(files, dir).catch((e) => {
        log(`   transcription failed: ${e.message}`);
        return [];
      });
      ids.forEach((id, i) => {
        const r = results[i];
        if (r && !r.error) texts.set(id, String(r.text || ""));
        else failed.add(id);
      });
    } finally {
      await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    // Read the session again: the seller went on while the speech was being read.
    const { data: fresh } = await sb.from("telegram_bot_sessions").select("data").eq("telegram_user_id", userId).maybeSingle();
    if (!fresh) continue;
    const d = fresh.data || {};
    d.voices = (Array.isArray(d.voices) ? d.voices : []).map((v) =>
      texts.has(v.file_unique_id) && typeof v.text !== "string" ? { ...v, text: texts.get(v.file_unique_id) } : failed.has(v.file_unique_id) ? { ...v, failed: true } : v
    );
    d.voice_pending = d.voices.some((v) => typeof v.text !== "string" && !v.failed);
    const { error: upErr } = await sb.from("telegram_bot_sessions").update({ data: d }).eq("telegram_user_id", userId);
    if (upErr) {
      log(`   session update failed: ${upErr.message}`);
      continue;
    }
    log(`   session voice notes: ${texts.size} transcribed, ${failed.size} failed`);
    await notifySite(userId);
    done++;
  }
  return done;
}

async function claimOne() {
  const { data, error } = await database().rpc("listing_import_claim_job", { p_worker: CFG.worker, p_stale_minutes: 20 });
  if (error) throw new Error(`claim failed: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  return row && row.id ? row : null;
}

// --------------------------------------------------------------------- modes ---

async function checkTools() {
  const rows = [];
  const tryRun = async (name, cmd, argv) => {
    try {
      const { stdout, stderr } = await run(cmd, argv, { timeoutMs: 60_000 });
      rows.push([name, "ok", (stdout || stderr).split(/\r?\n/)[0].slice(0, 80)]);
    } catch (e) {
      rows.push([name, "MISSING", e.message.slice(0, 80)]);
    }
  };
  await tryRun("ffmpeg", "ffmpeg", ["-version"]);
  await tryRun("ffprobe", "ffprobe", ["-version"]);
  await tryRun("faster-whisper", CFG.python, ["-c", "import faster_whisper;print('faster-whisper', faster_whisper.__version__)"]);
  if (CFG.llm === "ollama") {
    try {
      const j = await fetch(`${CFG.ollamaUrl}/api/tags`).then((r) => r.json());
      const has = (j.models || []).some((m) => m.name === CFG.ollamaModel || m.model === CFG.ollamaModel);
      rows.push(["ollama", has ? "ok" : "MODEL MISSING", CFG.ollamaModel]);
    } catch (e) {
      rows.push(["ollama", "MISSING", e.message]);
    }
  } else rows.push(["ollama", "off", "AI_IMPORT_LLM=ollama to enable"]);
  rows.push(["supabase env", CFG.supabaseUrl && CFG.serviceKey ? "ok" : "MISSING", CFG.supabaseUrl ? new URL(CFG.supabaseUrl).host : ""]);
  rows.push(["telegram token", CFG.botToken ? "ok" : "MISSING", ""]);
  rows.push(["instagram oEmbed", CFG.oembedToken ? "ok" : "off", "optional (Meta app token)"]);
  for (const r of rows) console.log(r[0].padEnd(18), r[1].padEnd(14), r[2]);
}

async function dryRun(file, text, voiceList) {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), "ai-import-dry-"));
  try {
    let voiceText = null;
    const voices = String(voiceList || "").split(",").map((v) => v.trim()).filter(Boolean);
    if (voices.length) {
      // As in the chat: each voice note read on its own.
      const results = await transcribeEach(voices, dir);
      for (const [i, r] of results.entries()) log(`voice ${i + 1} (${r.language || "?"}, ${r.device || "?"}, ${Math.round(r.duration || 0)}s): ${r.error ? `error: ${r.error}` : r.text}`);
      voiceText = results.map((r) => (r && !r.error ? r.text : "")).filter(Boolean).join("\n\n") || null;
    }
    let transcript = null;
    let frames = [];
    let info = null;
    if (file) {
      info = await probe(file);
      if (info.hasAudio) {
        const t = await transcribe(file, dir);
        transcript = t.text;
        log(`transcript (${t.language}, ${t.device}): ${transcript}`);
      }
      frames = (await pickFrames(file, info.duration, dir)).frames;
    }
    const draft = await buildDraft({ captionText: text || null, voiceText, oembedText: null, transcript, userAnswers: {}, adminFields: {} });
    console.log(core.summarizeFields(draft.fields, "uz"));
    console.log(`\nTavsif: ${draft.fields.description || "—"}\n`);
    console.log(JSON.stringify({ voiceText, video: info, frames: frames.map((f) => ({ time: f.time, score: f.score, hasPerson: f.hasPerson, people: f.people })), transcript, draft, fingerprint: core.objectFingerprint(draft.fields) }, null, 2));
  } finally {
    await fsp.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

let stopping = false;
process.on("SIGINT", () => {
  if (stopping) process.exit(1);
  stopping = true;
  log("stopping after the current job… (Ctrl+C again to quit now)");
});

/** Jobs a worker run would take: queued ones, and processing ones whose lock expired. */
async function pendingCount() {
  const sb = database();
  const staleBefore = new Date(Date.now() - 20 * 60_000).toISOString();
  const [queued, stale, voices] = await Promise.all([
    sb.from("listing_import_jobs").select("id", { count: "exact", head: true }).eq("status", "queued"),
    sb.from("listing_import_jobs").select("id", { count: "exact", head: true }).eq("status", "processing").lt("locked_at", staleBefore),
    sessionsWithVoice().limit(1),
  ]);
  const error = queued.error || stale.error;
  if (error) throw new Error(`queue check failed: ${error.message || error.code || `HTTP ${queued.status}/${stale.status}`}`);
  // Sessions are optional here: the check must not fail a run on an older database.
  return (queued.count || 0) + (stale.count || 0) + (voices.error ? 0 : voices.count || 0);
}

async function printPending() {
  let n;
  try {
    n = await pendingCount();
  } catch (e) {
    log(`${e.message}; retrying in 5 s`);
    await new Promise((r) => setTimeout(r, 5000));
    n = await pendingCount();
  }
  console.log(`pending=${n}`);
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, `pending=${n}\n`);
}

async function main() {
  if (args.flags.has("check")) return checkTools();
  if (args.flags.has("pending")) return printPending();
  if (args.flags.has("dry-run")) return dryRun(args.values.file, args.values.text, args.values.voice);
  const loop = args.flags.has("loop");
  if (!loop && !args.flags.has("once")) {
    console.log("Usage: --check | --pending | --once [--max-minutes n] | --loop | [--file <video>] [--voice <a.ogg,b.ogg>] [--text <caption>] --dry-run");
    return;
  }
  log(`worker ${CFG.worker} started (${loop ? "loop" : "once"}; LLM: ${CFG.llm === "ollama" ? CFG.ollamaModel : "off"})`);
  const deadline = !loop && CFG.maxMinutes ? Date.now() + CFG.maxMinutes * 60_000 : Infinity;
  do {
    if (Date.now() > deadline) {
      log(`time budget of ${CFG.maxMinutes} min used; the rest waits for the next run`);
      break;
    }
    try {
      await processSessionVoices();
    } catch (e) {
      log(e.message);
    }
    let job = null;
    try {
      job = await claimOne();
    } catch (e) {
      log(e.message);
    }
    if (job) {
      log(`→ job ${job.id} (${job.source}, attempt ${job.attempts}/${job.max_attempts})`);
      await processJob(job);
      continue;
    }
    if (!loop) {
      log("queue is empty");
      break;
    }
    for (let s = 0; s < CFG.interval && !stopping; s++) await new Promise((r) => setTimeout(r, 1000));
  } while (!stopping);
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
