import { supabaseAdmin } from "@/lib/supabaseServer";
import { MAX_INTAKE_MEDIA, USD_UZS_RATE, isLikelySameObject, type DraftFields } from "./core";
import type { DraftInput, IntakeMedia, IntakeSession, IntakeStore, NewJobInput } from "./intake";

/** Supabase implementation of the bot flow's storage (service role, server only). */

const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

function expiry(): string {
  return new Date(Date.now() + SESSION_TTL_MS).toISOString();
}

export async function logImport(
  jobId: string | null,
  level: "info" | "warn" | "error",
  event: string,
  message?: string | null,
  details?: Record<string, unknown> | null,
  actor = "bot"
): Promise<void> {
  try {
    const { error } = await supabaseAdmin.from("listing_import_logs").insert({
      job_id: jobId,
      level,
      event,
      message: message ? String(message).slice(0, 2000) : null,
      details: details ?? null,
      actor,
    });
    if (error) console.warn("[ai-import] log insert failed:", error.message);
  } catch (e: any) {
    console.warn("[ai-import] log insert failed:", e?.message);
  }
}

/** Recent drafts / properties that look like the same object (reposts of the same flat). */
export async function findSimilarObjects(fields: DraftFields, excludeJobId: string | null): Promise<Array<{ id: string; status?: string; kind?: string }>> {
  if (!fields.property_type) return [];
  const since = new Date(Date.now() - 180 * 24 * 3600 * 1000).toISOString();
  const out: Array<{ id: string; status?: string; kind?: string }> = [];

  const { data: jobs } = await supabaseAdmin
    .from("listing_import_jobs")
    .select("id, status, property_type, listing_import_drafts(fields)")
    .eq("property_type", fields.property_type)
    .neq("status", "rejected")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(200);
  for (const j of (jobs || []) as any[]) {
    if (j.id === excludeJobId) continue;
    const draft = Array.isArray(j.listing_import_drafts) ? j.listing_import_drafts[0] : j.listing_import_drafts;
    const other = { property_type: j.property_type, ...(draft?.fields || {}) } as DraftFields;
    if (isLikelySameObject(fields, other)) out.push({ id: j.id, status: j.status, kind: "import" });
  }

  const { data: props } = await supabaseAdmin
    .from("properties")
    .select("id, status, property_type, deal_type, rooms, area_sqm, area_sotikh, floor, price_usd, price_uzs")
    .eq("property_type", fields.property_type)
    .in("status", ["published", "draft"])
    .order("created_at", { ascending: false })
    .limit(500);
  for (const p of (props || []) as any[]) {
    const usd = Number(p.price_usd) || (Number(p.price_uzs) ? Number(p.price_uzs) / USD_UZS_RATE : 0);
    const other: DraftFields = {
      property_type: p.property_type,
      deal_type: p.deal_type || undefined,
      // properties default rooms/floor to 1: treat those defaults as unknown.
      rooms: Number(p.rooms) > 1 ? Number(p.rooms) : undefined,
      area_sqm: Number(p.area_sqm) || undefined,
      area_sotikh: Number(p.area_sotikh) || undefined,
      floor: Number(p.floor) > 1 ? Number(p.floor) : undefined,
      price: usd || undefined,
      currency: usd ? "USD" : undefined,
    };
    if (isLikelySameObject(fields, other)) out.push({ id: p.id, status: p.status, kind: "property" });
  }
  return out.slice(0, 10);
}

export const supabaseIntakeStore: IntakeStore = {
  async getSession(userId) {
    const { data, error } = await supabaseAdmin
      .from("telegram_bot_sessions")
      .select("step, data, media, job_id, expires_at")
      .eq("telegram_user_id", userId)
      .maybeSingle();
    if (error || !data || String(data.step).startsWith("site_")) return null;
    if (Date.parse(data.expires_at) <= Date.now()) {
      await supabaseAdmin.from("telegram_bot_sessions").delete().eq("telegram_user_id", userId);
      return null;
    }
    return {
      step: data.step,
      data: data.data || { lang: "uz" },
      media: Array.isArray(data.media) ? data.media : [],
      job_id: data.job_id || null,
    } as IntakeSession;
  },

  async startSession(userId, step, data, jobId = null) {
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin.from("telegram_bot_sessions").upsert(
      { telegram_user_id: userId, flow: "listing_intake", step, data, media: [], job_id: jobId, updated_at: now, expires_at: expiry() },
      { onConflict: "telegram_user_id" }
    );
    if (error) throw new Error(`session start failed: ${error.message}`);
  },

  async saveSession(userId, step, data) {
    const { error } = await supabaseAdmin
      .from("telegram_bot_sessions")
      .update({ step, data, updated_at: new Date().toISOString(), expires_at: expiry() })
      .eq("telegram_user_id", userId);
    if (error) throw new Error(`session save failed: ${error.message}`);
  },

  async clearSession(userId) {
    await supabaseAdmin.from("telegram_bot_sessions").delete().eq("telegram_user_id", userId);
  },

  async appendMedia(userId, media) {
    const { data, error } = await supabaseAdmin.rpc("listing_intake_append_media", {
      p_user: userId,
      p_media: media,
      p_max: MAX_INTAKE_MEDIA,
    });
    if (error) throw new Error(`append media failed: ${error.message}`);
    return Number(data);
  },

  async findJobByShortcode(shortcode) {
    const { data } = await supabaseAdmin.from("listing_import_jobs").select("id").eq("source_shortcode", shortcode).maybeSingle();
    return data ? { id: data.id } : null;
  },

  async createJob(input: NewJobInput) {
    const { data, error } = await supabaseAdmin.from("listing_import_jobs").insert(input).select("id").single();
    if (error) {
      // Two people sent the same link at the same moment: the unique index decides.
      if (error.code === "23505" && input.source_shortcode) {
        const existing = await supabaseIntakeStore.findJobByShortcode(input.source_shortcode);
        if (existing) return { duplicateOf: existing.id };
      }
      throw new Error(`job insert failed: ${error.message}`);
    }
    return { id: data.id };
  },

  async addJobMedia(jobId, media: IntakeMedia[]) {
    if (!media.length) return { added: 0, duplicateVideoJobs: [] };
    const videoIds = media.filter((m) => m.kind === "video").map((m) => m.file_unique_id);
    let duplicateVideoJobs: string[] = [];
    if (videoIds.length) {
      const { data: dup } = await supabaseAdmin
        .from("listing_import_media")
        .select("job_id")
        .in("telegram_file_unique_id", videoIds)
        .neq("job_id", jobId)
        .limit(20);
      duplicateVideoJobs = Array.from(new Set((dup || []).map((r: any) => r.job_id)));
    }
    const rows = media.map((m, i) => ({
      job_id: jobId,
      kind: m.kind,
      origin: "telegram",
      telegram_file_id: m.file_id,
      telegram_file_unique_id: m.file_unique_id,
      thumb_file_id: m.thumb_file_id || null,
      mime: m.mime || null,
      size_bytes: m.size ?? null,
      duration_sec: m.duration ?? null,
      width: m.width ?? null,
      height: m.height ?? null,
      // User photos are pre-selected for the listing; the admin can change it.
      selected: m.kind === "photo",
      sort_order: i,
    }));
    const { data, error } = await supabaseAdmin
      .from("listing_import_media")
      .upsert(rows, { onConflict: "job_id,telegram_file_unique_id", ignoreDuplicates: true })
      .select("id");
    if (error) throw new Error(`media insert failed: ${error.message}`);
    if (duplicateVideoJobs.length) {
      await supabaseAdmin.from("listing_import_jobs").update({ duplicate_of: duplicateVideoJobs[0] }).eq("id", jobId).is("duplicate_of", null);
    }
    return { added: (data || []).length, duplicateVideoJobs };
  },

  async setJobStatus(jobId, to, from) {
    const { data } = await supabaseAdmin.from("listing_import_jobs").update({ status: to }).eq("id", jobId).in("status", from).select("id");
    return Boolean(data && data.length);
  },

  async saveDraft(jobId, draft: DraftInput) {
    const { error } = await supabaseAdmin.from("listing_import_drafts").upsert(
      {
        job_id: jobId,
        fields: draft.fields,
        confidence: draft.confidence,
        field_sources: draft.field_sources,
        unknown_fields: draft.unknown_fields,
        conflicts: draft.conflicts,
        source_text: draft.source_text ?? null,
        extractor: draft.extractor,
        possible_duplicates: draft.possible_duplicates || [],
      },
      { onConflict: "job_id" }
    );
    if (error) throw new Error(`draft save failed: ${error.message}`);
    const patch: Record<string, unknown> = {};
    if (draft.fingerprint) patch.fingerprint = draft.fingerprint;
    if (draft.duplicate_of) patch.duplicate_of = draft.duplicate_of;
    if (Object.keys(patch).length) await supabaseAdmin.from("listing_import_jobs").update(patch).eq("id", jobId);
  },

  findSimilarJobs: (fields, excludeJobId) => findSimilarObjects(fields, excludeJobId),

  log: (jobId, level, event, message, details) => logImport(jobId, level, event, message, details),
};
