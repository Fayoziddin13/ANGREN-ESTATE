import { supabaseAdmin } from "@/lib/supabaseServer";
import { getPublicSiteUrl } from "@/lib/siteUrl";
import { hasPromoReferralSchema, monRpc, unwrap } from "./db";
import { MonetizationError } from "./errors";
import { getMonetizationSettings } from "./settings";
import type { Customer } from "./customer";

/**
 * Referral programme (migration 20261207120000).
 *
 *   share link  -> the invited visitor's NEW account is attached once (mon_referral_attach)
 *   qualifying  -> the invited account's listing is APPROVED by moderation (optionally a paid
 *                  listing with a minimum amount) with a Telegram-verified phone that differs
 *                  from the referrer's; then one reward is created as "pending"
 *   admin       -> approves (credited to the balance) or rejects; marks approved rewards paid
 *                  with the payout reference. Opening a link or registering earns nothing.
 *
 * Every rule is enforced in SQL; this module only reads and calls the functions.
 */

export const REFERRAL_CODE_RE = /^[A-Z0-9]{6,12}$/;

export function normalizeReferralCode(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const code = value.trim().toUpperCase().replace(/^REF_/, "");
  return REFERRAL_CODE_RE.test(code) ? code : null;
}

function botUsername(): string {
  return (process.env.NEXT_PUBLIC_TELEGRAM_BOT_USERNAME || process.env.TELEGRAM_BOT_USERNAME || "angrenestate_bot").replace(/^@/, "");
}

export function referralLinks(code: string) {
  return {
    web: `${getPublicSiteUrl()}/?ref=${code}`,
    telegram: `https://t.me/${botUsername()}?start=ref_${code}`,
  };
}

/** The signed-in customer's referral code, links, invited people and balance. */
export async function getReferralSummary(customer: Customer) {
  if (!(await hasPromoReferralSchema())) return { available: false as const };
  const settings = await getMonetizationSettings();
  if (!settings.referral_enabled) return { available: false as const };

  const code = await monRpc<string>("mon_referral_code", { p_account_id: customer.accountId });
  const [invited, rewards, ledger] = await Promise.all([
    supabaseAdmin
      .from("referrals")
      .select("id, status, created_at, qualified_at")
      .eq("referrer_account_id", customer.accountId)
      .order("created_at", { ascending: false })
      .limit(200),
    supabaseAdmin
      .from("referral_rewards")
      .select("id, amount_uzs, status, created_at, decided_at, paid_at")
      .eq("account_id", customer.accountId)
      .order("created_at", { ascending: false })
      .limit(200),
    supabaseAdmin
      .from("referral_ledger")
      .select("balance_after_uzs")
      .eq("account_id", customer.accountId)
      .order("id", { ascending: false })
      .limit(1),
  ]);
  const people = (unwrap(invited) as any[]) || [];
  const rws = (unwrap(rewards) as any[]) || [];
  const sum = (status: string) => rws.filter((r) => r.status === status).reduce((s, r) => s + Number(r.amount_uzs), 0);
  return {
    available: true as const,
    code,
    links: referralLinks(code),
    rules: {
      reward_uzs: settings.referral_reward_uzs,
      qualify: settings.referral_qualify,
      min_paid_uzs: settings.referral_min_paid_uzs,
    },
    stats: {
      invited: people.length,
      qualified: people.filter((p) => p.status === "qualified").length,
      waiting: people.filter((p) => p.status === "registered").length,
      rejected: people.filter((p) => p.status === "rejected").length,
    },
    rewards: {
      pending_uzs: sum("pending"),
      approved_uzs: sum("approved"),
      paid_uzs: sum("paid"),
      balance_uzs: Number((unwrap(ledger) as any[])?.[0]?.balance_after_uzs ?? 0),
    },
    invited: people.slice(0, 50).map((p, i) => ({ n: people.length - i, status: p.status, created_at: p.created_at, qualified_at: p.qualified_at })),
  };
}

/** Attach the signed-in (new) account to the referrer behind the code. Refusals are normal answers. */
export async function attachReferral(customer: Customer, code: string, channel: "web" | "telegram", ipHash: string | null) {
  if (!(await hasPromoReferralSchema())) return { status: "not_eligible", reason: "unavailable" };
  return monRpc<{ status: string; reason?: string }>("mon_referral_attach", {
    p_account_id: customer.accountId,
    p_code: code,
    p_channel: channel,
    p_ip_hash: ipHash,
  });
}

/** Bot: /start ref_<code> before the visitor has an account. */
export async function captureTelegramReferral(telegramUserId: number, code: string): Promise<boolean> {
  if (!(await hasPromoReferralSchema())) return false;
  try {
    return await monRpc<boolean>("mon_referral_capture_telegram", { p_telegram_user_id: telegramUserId, p_code: code });
  } catch {
    return false;
  }
}

/** Bot: after the contact is shared and the account exists, attach the remembered code. */
export async function attachPendingTelegramReferral(telegramUserId: number, accountId: string) {
  if (!(await hasPromoReferralSchema())) return null;
  try {
    return await monRpc<{ status: string; reason?: string }>("mon_referral_attach_pending_telegram", {
      p_telegram_user_id: telegramUserId,
      p_account_id: accountId,
    });
  } catch (err) {
    console.warn("[referrals] pending Telegram referral not attached:", (err as Error)?.message);
    return null;
  }
}

// ------------------------------------------------------------------ admin

async function accountNames(ids: string[]) {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return new Map<string, any>();
  const rows = unwrap(
    await supabaseAdmin
      .from("customer_accounts")
      .select("id, display_name, status, customer_identities(provider, phone_e164, telegram_username, email)")
      .in("id", unique)
  ) as any[];
  return new Map(rows.map((r) => [r.id, r]));
}

function person(acc: any) {
  if (!acc) return null;
  const ids = acc.customer_identities || [];
  return {
    id: acc.id,
    name: acc.display_name || null,
    status: acc.status,
    phone: ids.find((i: any) => i.phone_e164)?.phone_e164 || null,
    telegram: ids.find((i: any) => i.telegram_username)?.telegram_username || null,
    email: ids.find((i: any) => i.email)?.email || null,
  };
}

export async function adminReferralOverview() {
  if (!(await hasPromoReferralSchema())) throw new MonetizationError("referrals_unavailable");
  const [refsRes, rewardsRes] = await Promise.all([
    supabaseAdmin
      .from("referrals")
      .select("id, referrer_account_id, referred_account_id, code, channel, status, status_reason, qualifying_submission_id, created_at, qualified_at")
      .order("created_at", { ascending: false })
      .limit(500),
    supabaseAdmin
      .from("referral_rewards")
      .select("id, referral_id, account_id, amount_uzs, status, rule_snapshot, decided_by, decided_at, decision_note, paid_by, paid_at, payout_ref, created_at")
      .order("created_at", { ascending: false })
      .limit(500),
  ]);
  const refs = unwrap(refsRes) as any[];
  const rewards = unwrap(rewardsRes) as any[];
  const names = await accountNames([...refs.flatMap((r) => [r.referrer_account_id, r.referred_account_id]), ...rewards.map((r) => r.account_id)]);
  const sum = (status: string) => rewards.filter((r) => r.status === status).reduce((s, r) => s + Number(r.amount_uzs), 0);
  return {
    stats: {
      referrals: refs.length,
      registered: refs.filter((r) => r.status === "registered").length,
      qualified: refs.filter((r) => r.status === "qualified").length,
      rejected: refs.filter((r) => r.status === "rejected").length,
      pending_uzs: sum("pending"),
      approved_unpaid_uzs: sum("approved"),
      paid_uzs: sum("paid"),
    },
    referrals: refs.map((r) => ({
      ...r,
      referrer: person(names.get(r.referrer_account_id)),
      referred: person(names.get(r.referred_account_id)),
      reward: rewards.find((w) => w.referral_id === r.id) || null,
    })),
    rewards: rewards.map((w) => ({ ...w, referrer: person(names.get(w.account_id)) })),
  };
}

export async function decideReferralReward(rewardId: string, action: string, note: string | null, payoutRef: string | null, actorId: string) {
  if (!["approve", "reject", "pay"].includes(action)) throw new MonetizationError("invalid_action");
  if (action === "reject" && !note) throw new MonetizationError("reason_required");
  if (action === "pay" && !payoutRef) throw new MonetizationError("reference_required");
  return monRpc<{ reward_id: string; status: string }>("mon_referral_decide_reward", {
    p_reward_id: rewardId,
    p_action: action,
    p_note: note,
    p_payout_ref: payoutRef ? payoutRef.slice(0, 120) : null,
    p_actor_id: actorId,
  });
}
