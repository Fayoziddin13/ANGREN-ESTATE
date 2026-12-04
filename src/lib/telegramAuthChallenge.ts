import crypto from "crypto";
import { supabaseAdmin } from "./supabaseServer";
import { isSupabaseConfigured } from "./supabase";
import { hashChallengeSecret, isAccountBlocked, resolveCustomerAccountViaRpc } from "./customerAuth";
import { getTelegramUser, isTelegramUserRegistered } from "./telegramServer";
import { mutateAppSetting } from "./appSettingsCas";
import { isMissingSchemaError } from "./monetization/db";

export const TELEGRAM_BOT_USERNAME =
  (process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME || process.env.TELEGRAM_BOT_USERNAME || "angrenestate_bot").replace(
    /^@/,
    ""
  );

export type ChallengePurpose = "telegram_login" | "link_telegram_to_google" | "link_google_to_telegram";

export interface StoredAuthChallenge {
  id: string;
  purpose: ChallengePurpose;
  nonce: string;
  poll_secret_hash: string;
  initiator_account_id: string | null;
  initiator_google_uid: string | null;
  verified_account_id: string | null;
  verified_tg_user_id: number | null;
  status: "pending" | "verified" | "consumed" | "expired";
  expires_at: string;
  created_at: string;
}

interface PendingNonce {
  tg_user_id: number;
  start_param: string;
  expires_at: string;
}

const APP_SETTINGS_CHALLENGES_KEY = "telegram_auth_challenges_store";
const APP_SETTINGS_PENDING_NONCES_KEY = "telegram_pending_nonces_store";
const CHALLENGE_TTL_MS = 10 * 60 * 1000;

function isMissingTableError(err: any): boolean {
  const msg = String(err?.message || "").toLowerCase();
  return (
    err?.code === "42P01" ||
    msg.includes("does not exist") ||
    msg.includes("schema cache") ||
    msg.includes("could not find the table")
  );
}

async function readAppSettingsArray<T>(key: string): Promise<T[]> {
  if (!isSupabaseConfigured) return [];
  try {
    const { data } = await supabaseAdmin.from("app_settings").select("value").eq("key", key).maybeSingle();
    return Array.isArray(data?.value) ? (data.value as T[]) : [];
  } catch {
    return [];
  }
}

/**
 * Atomically change one of the shared challenge/nonce lists (compare-and-swap):
 * two visitors logging in at the same time must not drop each other's entries.
 * `change` returns the new list, or undefined to leave it as it is.
 */
async function mutateAppSettingsArray<T>(key: string, change: (items: T[]) => T[] | undefined): Promise<void> {
  if (!isSupabaseConfigured) return;
  await mutateAppSetting<T[]>(supabaseAdmin, key, (current) => {
    const next = change(Array.isArray(current) ? [...current] : []);
    return next === undefined ? undefined : next.slice(-100);
  });
}

export async function createTelegramAuthChallenge(params: {
  purpose: ChallengePurpose;
  initiatorAccountId?: string | null;
  initiatorGoogleUid?: string | null;
}): Promise<{
  challengeId: string;
  pollSecret: string;
  startParam: string;
  deepLink: string;
  expiresAt: string;
}> {
  const challengeId = crypto.randomUUID();
  const nonce = crypto.randomBytes(16).toString("hex"); // 32 hex chars matching ^[A-Za-z0-9_-]{16,64}$
  const pollSecret = crypto.randomBytes(24).toString("hex");
  const pollSecretHash = hashChallengeSecret(pollSecret);
  const now = Date.now();
  const expiresAt = new Date(now + CHALLENGE_TTL_MS).toISOString();
  const createdAt = new Date(now).toISOString();

  const prefix = params.purpose === "telegram_login" ? "login" : "link";
  const startParam = `${prefix}_${nonce}`;
  const deepLink = `https://t.me/${TELEGRAM_BOT_USERNAME}?start=${startParam}`;

  const isUuidAccount = Boolean(
    params.initiatorAccountId && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.initiatorAccountId)
  );
  const isUuidGoogle = Boolean(
    params.initiatorGoogleUid && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(params.initiatorGoogleUid)
  );

  if (isSupabaseConfigured) {
    const { error } = await supabaseAdmin.from("customer_auth_challenges").insert({
      id: challengeId,
      purpose: params.purpose,
      nonce,
      poll_secret_hash: pollSecretHash,
      initiator_account_id: isUuidAccount ? params.initiatorAccountId : null,
      initiator_google_uid: isUuidGoogle ? params.initiatorGoogleUid : null,
      status: "pending",
      expires_at: expiresAt,
      created_at: createdAt,
    });

    if (error && !isMissingTableError(error)) {
      throw new Error(error.message);
    }

    if (error && isMissingTableError(error)) {
      await mutateAppSettingsArray<StoredAuthChallenge>(APP_SETTINGS_CHALLENGES_KEY, (store) => {
        const filtered = store.filter((c) => new Date(c.expires_at).getTime() > now);
        filtered.push({
          id: challengeId,
          purpose: params.purpose,
          nonce,
          poll_secret_hash: pollSecretHash,
          initiator_account_id: params.initiatorAccountId || null,
          initiator_google_uid: params.initiatorGoogleUid || null,
          verified_account_id: null,
          verified_tg_user_id: null,
          status: "pending",
          expires_at: expiresAt,
          created_at: createdAt,
        });
        return filtered;
      });
    }
  }

  return { challengeId, pollSecret, startParam, deepLink, expiresAt };
}

export async function savePendingTelegramNonce(tgUserId: number, startParam: string): Promise<void> {
  if (!isSupabaseConfigured) return;
  const now = Date.now();
  await mutateAppSettingsArray<PendingNonce>(APP_SETTINGS_PENDING_NONCES_KEY, (list) => {
    const filtered = list.filter(
      (item) => item.tg_user_id !== tgUserId && new Date(item.expires_at).getTime() > now
    );
    filtered.push({
      tg_user_id: tgUserId,
      start_param: startParam,
      expires_at: new Date(now + CHALLENGE_TTL_MS).toISOString(),
    });
    return filtered;
  });
}

export async function popPendingTelegramNonce(tgUserId: number): Promise<string | null> {
  if (!isSupabaseConfigured) return null;
  const now = Date.now();
  // Read and remove in one atomic step, so a nonce is handed out at most once.
  let match: PendingNonce | undefined;
  await mutateAppSettingsArray<PendingNonce>(APP_SETTINGS_PENDING_NONCES_KEY, (list) => {
    match = list.find(
      (item) => item.tg_user_id === tgUserId && new Date(item.expires_at).getTime() > now
    );
    if (!list.some((item) => item.tg_user_id === tgUserId || new Date(item.expires_at).getTime() <= now)) {
      return undefined;
    }
    return list.filter((item) => item.tg_user_id !== tgUserId && new Date(item.expires_at).getTime() > now);
  });
  return match?.start_param || null;
}

export async function completeTelegramChallengeFromBot(params: {
  startParam: string;
  tgUserId: number;
  tgUsername?: string | null;
  displayName?: string | null;
  phone?: string | null;
}): Promise<{ ok: boolean; reason?: string; purpose?: ChallengePurpose }> {
  const cleaned = params.startParam.trim();
  const match = cleaned.match(/^(login|link)_([A-Za-z0-9_-]{16,64})$/);
  if (!match) return { ok: false, reason: "INVALID_PARAM" };

  const prefix = match[1];
  const nonce = match[2];
  const nowIso = new Date().toISOString();

  // Require verified Telegram phone registration before completing any challenge
  const reg = await isTelegramUserRegistered(params.tgUserId);
  const sub = reg.user || (await getTelegramUser(params.tgUserId));
  const verifiedPhone = params.phone || sub?.phone || null;
  if (!reg.is_registered || !verifiedPhone) {
    return { ok: false, reason: "PHONE_VERIFICATION_REQUIRED" };
  }
  if (isAccountBlocked((sub as any)?.status)) {
    return { ok: false, reason: "ACCOUNT_BLOCKED" };
  }

  let challenge: StoredAuthChallenge | null = null;
  let useAppSettings = false;

  if (isSupabaseConfigured) {
    const { data, error } = await supabaseAdmin
      .from("customer_auth_challenges")
      .select("*")
      .eq("nonce", nonce)
      .maybeSingle();

    if (error && isMissingTableError(error)) {
      useAppSettings = true;
      const store = await readAppSettingsArray<StoredAuthChallenge>(APP_SETTINGS_CHALLENGES_KEY);
      challenge = store.find((c) => c.nonce === nonce) || null;
    } else if (data) {
      challenge = data as StoredAuthChallenge;
    }
  }

  if (!challenge) return { ok: false, reason: "CHALLENGE_NOT_FOUND" };
  if (challenge.status !== "pending") return { ok: false, reason: "CHALLENGE_ALREADY_USED" };
  if (new Date(challenge.expires_at).getTime() <= Date.now()) {
    return { ok: false, reason: "CHALLENGE_EXPIRED" };
  }

  const expectedPrefix = challenge.purpose === "telegram_login" ? "login" : "link";
  if (prefix !== expectedPrefix) return { ok: false, reason: "PURPOSE_MISMATCH" };

  let verifiedAccountId: string | null = null;

  if (challenge.purpose === "link_telegram_to_google" && challenge.initiator_account_id) {
    // Explicit identity linking: attach Telegram identity to Google-initiated account ONLY
    const { data: linkData, error: linkErr } = await supabaseAdmin.rpc("mon_link_customer_identity", {
      p_account_id: challenge.initiator_account_id,
      p_provider: "telegram",
      p_subject: String(params.tgUserId),
      p_email: null,
      p_phone_e164: verifiedPhone,
      p_phone_verified: true,
      p_telegram_username: params.tgUsername || null,
      p_actor_id: `tg:${params.tgUserId}`,
    });
    if (linkErr) {
      const msg = String(linkErr.message || "");
      if (msg.includes("identity_already_linked_other_account")) {
        return { ok: false, reason: "IDENTITY_ALREADY_LINKED_OTHER_ACCOUNT" };
      }
      if (msg.includes("account_blocked")) {
        return { ok: false, reason: "ACCOUNT_BLOCKED" };
      }
      if (isMissingSchemaError(linkErr)) {
        // Phase 2 linking schema not deployed (challenge created before the downgrade check).
        return { ok: false, reason: "LINK_UNAVAILABLE" };
      }
      console.error("[TelegramAuthChallenge] mon_link_customer_identity failed:", linkErr.code, msg);
      return { ok: false, reason: "LINK_FAILED" };
    }
    const row = Array.isArray(linkData) ? linkData[0] : linkData;
    verifiedAccountId = row?.account_id ? String(row.account_id) : challenge.initiator_account_id;
  } else {
    const resolved = await resolveCustomerAccountViaRpc({
      provider: "telegram",
      subject: String(params.tgUserId),
      phoneE164: verifiedPhone,
      phoneVerified: true,
      telegramUsername: params.tgUsername || null,
      displayName: params.displayName || null,
    });
    if (resolved?.status === "blocked") {
      return { ok: false, reason: "ACCOUNT_BLOCKED" };
    }
    verifiedAccountId = resolved?.accountId || null;
  }

  if (useAppSettings) {
    // Only a still-pending challenge can be verified (atomic pending -> verified).
    let transitioned = false;
    await mutateAppSettingsArray<StoredAuthChallenge>(APP_SETTINGS_CHALLENGES_KEY, (store) => {
      transitioned = false;
      const updated = store.map((c) => {
        if (c.nonce !== nonce || c.status !== "pending") return c;
        transitioned = true;
        return {
          ...c,
          status: "verified" as const,
          verified_account_id: verifiedAccountId,
          verified_tg_user_id: params.tgUserId,
        };
      });
      return transitioned ? updated : undefined;
    });
    if (!transitioned) return { ok: false, reason: "CHALLENGE_ALREADY_USED" };
  } else {
    await supabaseAdmin
      .from("customer_auth_challenges")
      .update({
        status: "verified",
        verified_account_id: verifiedAccountId,
        verified_tg_user_id: params.tgUserId,
      })
      .eq("id", challenge.id)
      .eq("status", "pending");
  }

  void nowIso;
  return { ok: true, purpose: challenge.purpose };
}

export async function checkAndConsumeTelegramChallenge(
  challengeId: string,
  pollSecret: string
): Promise<{
  status: "pending" | "completed" | "expired" | "not_found" | "blocked";
  tgUserId?: number;
  accountId?: string | null;
  purpose?: ChallengePurpose;
}> {
  if (!challengeId || !pollSecret) return { status: "not_found" };
  const secretHash = hashChallengeSecret(pollSecret);

  let challenge: StoredAuthChallenge | null = null;
  let useAppSettings = false;

  if (isSupabaseConfigured) {
    const { data, error } = await supabaseAdmin
      .from("customer_auth_challenges")
      .select("*")
      .eq("id", challengeId)
      .maybeSingle();

    if (error && isMissingTableError(error)) {
      useAppSettings = true;
      const store = await readAppSettingsArray<StoredAuthChallenge>(APP_SETTINGS_CHALLENGES_KEY);
      challenge = store.find((c) => c.id === challengeId) || null;
    } else if (data) {
      challenge = data as StoredAuthChallenge;
    }
  }

  if (!challenge) return { status: "not_found" };

  // Constant-time poll secret hash comparison
  const a = Buffer.from(challenge.poll_secret_hash);
  const b = Buffer.from(secretHash);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { status: "not_found" };
  }

  if (new Date(challenge.expires_at).getTime() <= Date.now() && challenge.status === "pending") {
    return { status: "expired" };
  }

  if (challenge.status === "pending") {
    return { status: "pending", purpose: challenge.purpose };
  }

  if (challenge.status !== "verified" || !challenge.verified_tg_user_id) {
    return { status: "expired" };
  }

  const reg = await isTelegramUserRegistered(challenge.verified_tg_user_id);
  if (!reg.is_registered || isAccountBlocked((reg.user as any)?.status)) {
    return { status: "blocked" };
  }

  // Mark consumed atomically so a replay of pollSecret cannot mint a second cookie
  if (useAppSettings) {
    // Atomic verified -> consumed, so a replayed poll secret cannot mint a second cookie.
    let consumed = false;
    await mutateAppSettingsArray<StoredAuthChallenge>(APP_SETTINGS_CHALLENGES_KEY, (store) => {
      consumed = false;
      const updated = store.map((c) => {
        if (c.id !== challengeId || c.status !== "verified") return c;
        consumed = true;
        return { ...c, status: "consumed" as const };
      });
      return consumed ? updated : undefined;
    });
    if (!consumed) return { status: "expired" };
  } else {
    const { data: updatedRow } = await supabaseAdmin
      .from("customer_auth_challenges")
      .update({ status: "consumed" })
      .eq("id", challengeId)
      .eq("status", "verified")
      .select("id")
      .maybeSingle();
    if (!updatedRow) {
      return { status: "expired" };
    }
  }

  return {
    status: "completed",
    tgUserId: Number(challenge.verified_tg_user_id),
    accountId: challenge.verified_account_id || `tg_${challenge.verified_tg_user_id}`,
    purpose: challenge.purpose,
  };
}
