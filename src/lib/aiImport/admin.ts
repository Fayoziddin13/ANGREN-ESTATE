import crypto from "crypto";
import { supabaseAdmin } from "@/lib/supabaseServer";
import { createProperty } from "@/lib/properties";
import { sniffImage } from "@/lib/monetization/uploads";
import {
  JOB_STATUSES,
  computeUnknownFields,
  draftToPropertyInput,
  extractFromText,
  mergeCandidates,
  mergeWithDescription,
  objectFingerprint,
  sanitizeDraftFields,
  type DraftFields,
  type FieldConflict,
  type ImportJobStatus,
} from "./core";
import { findSimilarObjects, logImport } from "./store";
import { kickCloudWorker } from "./dispatch";
import { downloadTelegramFile } from "./telegramApi";

/**
 * Admin side of «Avtomatik obyekt qo‘shish». Server only (service role); every route that
 * calls this checks the admin session first. Nothing here publishes: «convert» creates a
 * property with status "draft" that the admin publishes by hand in the usual editor.
 */

const PRIVATE_BUCKET = "listing-imports";
const PUBLIC_BUCKET = "property-images";
const MAX_LISTING_PHOTOS = 15;
/** Vercel function responses are limited to ~4.5 MB; larger Telegram files are not proxied. */
const MAX_PROXY_BYTES = 4 * 1024 * 1024;

export class AiImportError extends Error {
  constructor(public code: string, public status = 400, message?: string) {
    super(message || code);
  }
}

const EDITABLE: ImportJobStatus[] = ["new", "queued", "draft_ready", "failed"];
const REVIEWABLE: ImportJobStatus[] = ["new", "draft_ready", "failed"];

function adminActor(actor: string): string {
  return `admin:${String(actor || "admin").slice(0, 60)}`;
}

function cleanSearch(q: string): string {
  return q.replace(/[^\p{L}\d@+._\- ]/gu, "").trim().slice(0, 60);
}

// ------------------------------------------------------------------- list ---

export async function listImports(opts: { status?: string; q?: string; limit?: number; offset?: number }) {
  const limit = Math.min(100, Math.max(1, opts.limit || 50));
  const offset = Math.max(0, opts.offset || 0);
  let query = supabaseAdmin
    .from("listing_import_jobs")
    .select(
      "id, source, status, source_url, telegram_username, telegram_name, telegram_user_id, contact_phone, property_type, deal_type, attempts, max_attempts, last_error, duplicate_of, property_id, created_at, updated_at, listing_import_drafts(fields, unknown_fields, conflicts, admin_edited)",
      { count: "exact" }
    )
    .order("created_at", { ascending: false })
    .range(offset, offset + limit - 1);
  if (opts.status && (JOB_STATUSES as readonly string[]).includes(opts.status)) query = query.eq("status", opts.status);
  const q = cleanSearch(opts.q || "");
  if (q) {
    const like = `%${q}%`;
    query = query.or(`telegram_username.ilike.${like},telegram_name.ilike.${like},contact_phone.ilike.${like},source_url.ilike.${like}`);
  }
  const [{ data, error, count }, ...counts] = await Promise.all([
    query,
    ...JOB_STATUSES.map((s) => supabaseAdmin.from("listing_import_jobs").select("id", { count: "exact", head: true }).eq("status", s)),
  ]);
  if (error) throw new AiImportError("db_error", 500, error.message);

  const ids = (data || []).map((j: any) => j.id);
  // List thumbnail: the first photo / frame, else the video's Telegram thumbnail.
  const thumbs: Record<string, { id: string; kind: string }> = {};
  if (ids.length) {
    const { data: media } = await supabaseAdmin
      .from("listing_import_media")
      .select("id, job_id, kind, sort_order")
      .in("job_id", ids)
      .eq("removed", false)
      .in("kind", ["photo", "frame", "video"])
      .order("sort_order");
    for (const m of (media || []) as any[]) {
      const cur = thumbs[m.job_id];
      if (!cur || (cur.kind === "video" && m.kind !== "video")) thumbs[m.job_id] = { id: m.id, kind: m.kind };
    }
  }

  return {
    total: count || 0,
    counts: Object.fromEntries(JOB_STATUSES.map((s, i) => [s, counts[i].count || 0])),
    items: (data || []).map((j: any) => {
      const d = Array.isArray(j.listing_import_drafts) ? j.listing_import_drafts[0] : j.listing_import_drafts;
      const job = { ...j };
      delete job.listing_import_drafts;
      return {
        ...job,
        fields: (d?.fields || {}) as DraftFields,
        unknown_count: Array.isArray(d?.unknown_fields) ? d.unknown_fields.length : null,
        conflict_count: Array.isArray(d?.conflicts) ? d.conflicts.length : 0,
        admin_edited: Boolean(d?.admin_edited),
        thumb: thumbs[j.id] ? `/api/admin/ai-import/media/${thumbs[j.id].id}?variant=thumb` : null,
      };
    }),
  };
}

// ----------------------------------------------------------------- detail ---

export async function getImport(id: string) {
  const { data: job, error } = await supabaseAdmin.from("listing_import_jobs").select("*").eq("id", id).maybeSingle();
  if (error) throw new AiImportError("db_error", 500, error.message);
  if (!job) throw new AiImportError("not_found", 404);
  const [{ data: draft }, { data: media }, { data: logs }, property] = await Promise.all([
    supabaseAdmin.from("listing_import_drafts").select("*").eq("job_id", id).maybeSingle(),
    supabaseAdmin.from("listing_import_media").select("*").eq("job_id", id).order("sort_order"),
    supabaseAdmin.from("listing_import_logs").select("id, level, event, message, details, actor, created_at").eq("job_id", id).order("id", { ascending: false }).limit(100),
    job.property_id
      ? supabaseAdmin.from("properties").select("id, status, title_uz, slug").eq("id", job.property_id).maybeSingle().then((r) => r.data)
      : Promise.resolve(null),
  ]);
  return {
    job,
    draft: draft || null,
    media: ((media || []) as any[]).map(({ telegram_file_id, thumb_file_id, ...m }) => ({
      ...m,
      has_file: Boolean(telegram_file_id || m.storage_path),
      url: `/api/admin/ai-import/media/${m.id}`,
      thumb_url: m.kind === "video" ? (thumb_file_id ? `/api/admin/ai-import/media/${m.id}?variant=thumb` : null) : `/api/admin/ai-import/media/${m.id}`,
    })),
    logs: logs || [],
    property,
  };
}

async function loadJob(id: string) {
  const { data, error } = await supabaseAdmin.from("listing_import_jobs").select("*").eq("id", id).maybeSingle();
  if (error) throw new AiImportError("db_error", 500, error.message);
  if (!data) throw new AiImportError("not_found", 404);
  return data as any;
}

async function loadDraft(id: string) {
  const { data } = await supabaseAdmin.from("listing_import_drafts").select("*").eq("job_id", id).maybeSingle();
  return (data || null) as any;
}

// ------------------------------------------------------------ admin edits ---

export async function saveDraft(id: string, input: { fields: unknown; version?: number }, actor: string) {
  const job = await loadJob(id);
  if (!EDITABLE.includes(job.status)) throw new AiImportError("not_editable", 409);
  const old = (await loadDraft(id)) || { fields: {}, confidence: {}, field_sources: {}, conflicts: [], version: 0 };
  if (typeof input.version === "number" && old.version !== undefined && input.version !== old.version) {
    throw new AiImportError("version_conflict", 409);
  }
  const fields = sanitizeDraftFields(input.fields);
  const before = (old.fields || {}) as Record<string, unknown>;
  const after = fields as Record<string, unknown>;
  const confidence: Record<string, number> = { ...(old.confidence || {}) };
  const sources: Record<string, string> = { ...(old.field_sources || {}) };
  const changed: string[] = [];
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (JSON.stringify(before[key]) === JSON.stringify(after[key])) continue;
    changed.push(key);
    if (after[key] === undefined) {
      delete confidence[key];
      delete sources[key];
    } else {
      confidence[key] = 1;
      sources[key] = "admin";
    }
  }
  // An admin's value settles that field's conflict.
  const conflicts = ((old.conflicts || []) as FieldConflict[]).filter((c) => !changed.includes(c.field));
  const { error } = await supabaseAdmin.from("listing_import_drafts").upsert(
    {
      job_id: id,
      fields,
      confidence,
      field_sources: sources,
      conflicts,
      unknown_fields: computeUnknownFields(fields),
      admin_edited: true,
      version: (old.version || 0) + 1,
      extractor: old.extractor || "admin",
    },
    { onConflict: "job_id" }
  );
  if (error) throw new AiImportError("db_error", 500, error.message);
  await supabaseAdmin
    .from("listing_import_jobs")
    .update({ property_type: fields.property_type || null, deal_type: fields.deal_type || null, fingerprint: objectFingerprint(fields) })
    .eq("id", id);
  await logImport(id, "info", "admin_saved", changed.length ? `changed: ${changed.join(", ")}` : "no changes", null, adminActor(actor));
  return { changed };
}

export async function rejectImport(id: string, note: string | null, actor: string) {
  const { data } = await supabaseAdmin
    .from("listing_import_jobs")
    .update({ status: "rejected", admin_note: note ? note.slice(0, 1000) : null, reviewed_by: adminActor(actor), reviewed_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", ["new", "queued", "draft_ready", "failed"])
    .select("id");
  if (!data || !data.length) {
    await loadJob(id);
    throw new AiImportError("invalid_state", 409);
  }
  await logImport(id, "info", "rejected", note || null, null, adminActor(actor));
}

const IMPORT_BUCKET = "listing-imports";

/**
 * Removes rejected applications for good: the job row (its media, draft and log go with it,
 * ON DELETE CASCADE) and the photos the worker stored for it. Only rejected ones: anything
 * else is still work in progress or a listing. Returns how many were deleted.
 */
export async function deleteRejectedImports(ids: string[] | "all", actor: string): Promise<number> {
  let query = supabaseAdmin.from("listing_import_jobs").select("id").eq("status", "rejected").limit(500);
  if (ids !== "all") {
    if (!ids.length) return 0;
    query = query.in("id", ids.slice(0, 500));
  }
  const { data: rows, error } = await query;
  if (error) throw new AiImportError("db_error", 500, error.message);
  const jobIds = (rows || []).map((r: any) => r.id as string);
  if (!jobIds.length) {
    if (ids !== "all" && ids.length === 1) {
      await loadJob(ids[0]); // not_found → 404
      throw new AiImportError("invalid_state", 409);
    }
    return 0;
  }
  // Stored files first (the rows that point to them go with the job).
  const { data: files } = await supabaseAdmin.from("listing_import_media").select("storage_path").in("job_id", jobIds).not("storage_path", "is", null);
  const paths = (files || []).map((f: any) => f.storage_path as string).filter((p) => jobIds.some((id) => p.startsWith(`${id}/`)));
  for (let i = 0; i < paths.length; i += 100) {
    const { error: rmErr } = await supabaseAdmin.storage.from(IMPORT_BUCKET).remove(paths.slice(i, i + 100));
    if (rmErr) console.warn("[ai-import] storage cleanup failed:", rmErr.message);
  }
  const { data: deleted, error: delErr } = await supabaseAdmin.from("listing_import_jobs").delete().in("id", jobIds).eq("status", "rejected").select("id");
  if (delErr) throw new AiImportError("db_error", 500, delErr.message);
  console.info(`[ai-import] ${adminActor(actor)} deleted ${deleted?.length || 0} rejected application(s)`);
  return deleted?.length || 0;
}

/** Text-only analysis on the server (no video): the user's message, a caption the admin pasted, the transcript. */
export async function analyzeText(id: string, pasted: string | null, actor: string) {
  const job = await loadJob(id);
  if (!REVIEWABLE.includes(job.status)) throw new AiImportError("invalid_state", 409);
  const draft = await loadDraft(id);
  const userData = job.user_data || {};
  const adminText = (pasted || "").trim().slice(0, 4000) || null;
  const previousAdminText = typeof userData.admin_text === "string" ? userData.admin_text : null;
  const caption = adminText || previousAdminText;
  const userText = userData.info_text || userData.message_text || null;
  const extraText = typeof userData.extra_text === "string" ? userData.extra_text : null;
  const voiceText = typeof userData.voice_text === "string" ? userData.voice_text : null;
  const candidates = [
    ...extractFromText(userText, "user_text"),
    ...extractFromText(extraText, "user_text"),
    ...extractFromText(voiceText, "user_voice"),
    ...extractFromText(caption, "admin_text"),
    ...extractFromText(draft?.transcript, "transcript"),
  ];
  const adminFields: DraftFields = {};
  for (const [k, src] of Object.entries((draft?.field_sources || {}) as Record<string, string>)) {
    if (src === "admin" && draft?.fields?.[k] !== undefined) (adminFields as any)[k] = draft.fields[k];
  }
  const user: DraftFields = { ...(userData.answers || {}) };
  if (job.contact_phone && !user.contact_phone) user.contact_phone = job.contact_phone;
  const merged = mergeWithDescription(
    candidates,
    { user, admin: adminFields },
    [userText, voiceText, extraText, caption, draft?.transcript],
    job.language === "ru" ? "ru" : "uz"
  );
  const similar = await findSimilarObjects(merged.fields, id).catch(() => []);
  const sourceText = [userText, voiceText ? `🎙 ${voiceText}` : null, extraText ? `➕ ${extraText}` : null, caption ? `Admin: ${caption}` : null].filter(Boolean).join("\n\n") || null;
  const { error } = await supabaseAdmin.from("listing_import_drafts").upsert(
    {
      job_id: id,
      ...merged,
      source_text: sourceText,
      extractor: "rules",
      possible_duplicates: similar,
      version: (draft?.version || 0) + 1,
      admin_edited: Boolean(draft?.admin_edited),
    },
    { onConflict: "job_id" }
  );
  if (error) throw new AiImportError("db_error", 500, error.message);
  await supabaseAdmin
    .from("listing_import_jobs")
    .update({
      status: "draft_ready",
      last_error: null,
      fingerprint: objectFingerprint(merged.fields),
      property_type: merged.fields.property_type || job.property_type,
      deal_type: merged.fields.deal_type || job.deal_type,
      user_data: adminText ? { ...userData, admin_text: adminText } : userData,
    })
    .eq("id", id)
    .in("status", REVIEWABLE);
  await logImport(id, "info", "text_analysed", adminText ? "caption pasted by admin" : "re-analysed text", { unknown: merged.unknown_fields }, adminActor(actor));
  return { status: "draft_ready" as const };
}

/** «Qayta tahlil»: with a video back to the worker queue, otherwise a text re-analysis here. */
export async function reanalyze(id: string, actor: string) {
  const { data: video } = await supabaseAdmin.from("listing_import_media").select("id").eq("job_id", id).eq("kind", "video").eq("removed", false).limit(1);
  if (video && video.length) {
    const { data, error } = await supabaseAdmin.rpc("listing_import_requeue", { p_job_id: id, p_actor: adminActor(actor) });
    if (error) {
      if (/LIM:not_found/.test(error.message)) throw new AiImportError("not_found", 404);
      if (/LIM:/.test(error.message)) throw new AiImportError("invalid_state", 409);
      throw new AiImportError("db_error", 500, error.message);
    }
    await kickCloudWorker((level, event, message) => logImport(id, level, event, message, null, "site"));
    return { status: String(data || "queued") };
  }
  return analyzeText(id, null, actor);
}

// ------------------------------------------------------------------- media ---

async function telegramFile(fileId: string): Promise<{ bytes: Buffer; size: number } | null> {
  const file = await downloadTelegramFile(fileId, MAX_PROXY_BYTES);
  if (!file) return null;
  return "tooBig" in file ? { bytes: Buffer.alloc(0), size: file.size } : { bytes: file.bytes, size: file.size };
}

export async function mediaContent(mediaId: string, variant: string | null): Promise<{ redirect?: string; bytes?: Buffer; type?: string; status?: number }> {
  const { data: m } = await supabaseAdmin.from("listing_import_media").select("*").eq("id", mediaId).maybeSingle();
  if (!m) return { status: 404 };
  if (m.storage_path) {
    const { data } = await supabaseAdmin.storage.from(PRIVATE_BUCKET).createSignedUrl(m.storage_path, 300);
    return data?.signedUrl ? { redirect: data.signedUrl } : { status: 404 };
  }
  const fileId = variant === "thumb" || m.kind === "video" ? m.thumb_file_id || (m.kind === "video" ? null : m.telegram_file_id) : m.telegram_file_id;
  if (!fileId) return { status: 404 };
  const file = await telegramFile(fileId);
  if (!file) return { status: 404 };
  if (!file.bytes.length) return { status: 413 };
  const kind = sniffImage(new Uint8Array(file.bytes));
  if (!kind) return { status: 415 };
  return { bytes: file.bytes, type: kind.mime };
}

export async function updateMedia(mediaId: string, patch: { selected?: unknown; removed?: unknown }, actor: string) {
  const update: Record<string, boolean> = {};
  if (typeof patch.selected === "boolean") update.selected = patch.selected;
  if (typeof patch.removed === "boolean") {
    update.removed = patch.removed;
    if (patch.removed) update.selected = false;
  }
  if (!Object.keys(update).length) throw new AiImportError("invalid_input", 400);
  const { data: m } = await supabaseAdmin.from("listing_import_media").select("id, job_id, kind").eq("id", mediaId).maybeSingle();
  if (!m) throw new AiImportError("not_found", 404);
  const job = await loadJob(m.job_id);
  if (job.status === "converted" || job.status === "processing") throw new AiImportError("not_editable", 409);
  const { error } = await supabaseAdmin.from("listing_import_media").update(update).eq("id", mediaId);
  if (error) throw new AiImportError("db_error", 500, error.message);
  // «Delete» is a soft delete (removed = true): nothing is erased, the admin can restore it.
  await logImport(m.job_id, "info", "media_updated", `${m.kind} ${mediaId}`, update, adminActor(actor));
}

// ---------------------------------------------------------------- convert ---

async function publishImage(bytes: Buffer, jobId: string): Promise<{ url: string; path: string } | null> {
  const kind = sniffImage(new Uint8Array(bytes));
  if (!kind) return null;
  const target = `properties/imports/${jobId}/${crypto.randomUUID()}.${kind.ext}`;
  const { error } = await supabaseAdmin.storage.from(PUBLIC_BUCKET).upload(target, bytes, { contentType: kind.mime, upsert: false });
  if (error) return null;
  return { url: supabaseAdmin.storage.from(PUBLIC_BUCKET).getPublicUrl(target).data.publicUrl, path: target };
}

/**
 * «E’lonlar tizimiga o‘tkazish»: the reviewed draft becomes a property with status "draft".
 * A short lock (locked_by) stops two admins converting the same import twice.
 */
export async function convertImport(id: string, actor: string) {
  const lockName = `convert:${adminActor(actor)}`.slice(0, 120);
  const { data: locked } = await supabaseAdmin
    .from("listing_import_jobs")
    .update({ locked_by: lockName, locked_at: new Date().toISOString() })
    .eq("id", id)
    .in("status", REVIEWABLE)
    .is("locked_by", null)
    .select("id");
  if (!locked || !locked.length) {
    const job = await loadJob(id);
    throw new AiImportError(job.status === "converted" ? "already_converted" : "invalid_state", 409);
  }
  const uploaded: string[] = [];
  const release = () => supabaseAdmin.from("listing_import_jobs").update({ locked_by: null, locked_at: null }).eq("id", id).eq("locked_by", lockName);
  try {
    const job = await loadJob(id);
    const draft = await loadDraft(id);
    const fields = sanitizeDraftFields(draft?.fields || {});
    const missing = ["property_type", "deal_type"].filter((k) => !(fields as any)[k]);
    if (missing.length) throw new AiImportError("missing_fields", 400, missing.join(","));
    if (!fields.contact_phone && job.contact_phone) fields.contact_phone = job.contact_phone;

    const { data: media } = await supabaseAdmin
      .from("listing_import_media")
      .select("*")
      .eq("job_id", id)
      .eq("removed", false)
      .eq("selected", true)
      .in("kind", ["photo", "frame"])
      .order("sort_order");
    const urls: string[] = [];
    for (const m of ((media || []) as any[]).slice(0, MAX_LISTING_PHOTOS)) {
      let bytes: Buffer | null = null;
      if (m.storage_path) {
        const { data: blob } = await supabaseAdmin.storage.from(PRIVATE_BUCKET).download(m.storage_path);
        if (blob) bytes = Buffer.from(await blob.arrayBuffer());
      } else if (m.telegram_file_id) {
        const file = await telegramFile(m.telegram_file_id);
        bytes = file && file.bytes.length ? file.bytes : null;
      }
      const published = bytes ? await publishImage(bytes, id) : null;
      if (published) {
        urls.push(published.url);
        uploaded.push(published.path);
      } else {
        await logImport(id, "warn", "photo_skipped", `media ${m.id} could not be copied`, null, adminActor(actor));
      }
    }

    const instagram = job.source === "instagram" && job.source_url ? String(job.source_url) : null;
    const property = await createProperty({ ...draftToPropertyInput(fields, urls, instagram), status: "draft" } as any);
    await supabaseAdmin
      .from("listing_import_jobs")
      .update({ status: "converted", property_id: property.id, locked_by: null, locked_at: null, reviewed_by: adminActor(actor), reviewed_at: new Date().toISOString() })
      .eq("id", id);
    await logImport(id, "info", "converted", `property ${property.id} (draft)`, { photos: urls.length }, adminActor(actor));
    return { propertyId: property.id, photos: urls.length, video: instagram ? "instagram" : null };
  } catch (e: any) {
    // Our own just-copied photos of a failed conversion would be orphans in the public bucket.
    if (uploaded.length) await supabaseAdmin.storage.from(PUBLIC_BUCKET).remove(uploaded).catch(() => {});
    await release();
    if (!(e instanceof AiImportError)) await logImport(id, "error", "convert_failed", e?.message || String(e), null, adminActor(actor));
    throw e;
  }
}
