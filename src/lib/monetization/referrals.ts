import { supabaseAdmin } from "@/lib/supabaseServer";
import { getPublicSiteUrl } from "@/lib/siteUrl";
import { audit, hasPromoReferralSchema, hasReferralLinksSchema, monRpc, unwrap } from "./db";
import { MonetizationError } from "./errors";
import { getMonetizationSettings } from "./settings";
import type { Customer } from "./customer";

/**
 * Referral programme (migrations 20261207120000 + 20261207150000).
 *
 * Owner model (2026-12-07):
 *   admin       -> creates a link in «Монетизация → Рефералка» for one customer
 *                  (signed in with Google or Telegram) — mon_referral_issue_code
 *   visitor     -> opens the link (?ref=CODE on the site, ref_CODE in the bot / Mini App)
 *                  and registers with Google, or with Telegram after sharing the phone
 *   counting    -> every such registration is counted for the link owner; with a price
 *                  set, each counted registration earns that price (the link owner gets
 *                  price × count) — mon_referral_attach / mon_referral_qualify_registration
 *   payout      -> the admin pays the balance and records the transfer reference —
 *                  mon_referral_pay_account; a fake registration can be cancelled before payout
 *
 * Only a new account is attached, once; self / circular / same-phone referrals are refused.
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

async function referralsReady(): Promise<boolean> {
  return (await hasPromoReferralSchema()) && (await hasReferralLinksSchema());
}

/** Provider of a referred account: "google", "telegram" (phone verified) or "telegram_unverified". */
function providerOf(identities: any[]): "google" | "telegram" | "telegram_unverified" | "unknown" {
  if (identities.some((i) => i.provider === "telegram" && i.phone_verified)) return "telegram";
  if (identities.some((i) => i.provider === "google")) return "google";
  if (identities.some((i) => i.provider === "telegram")) return "telegram_unverified";
  return "unknown";
}

/** The signed-in customer's link (only if the admin issued one), counts and earnings. */
export async function getReferralSummary(customer: Customer) {
  if (!(await referralsReady())) return { available: false as const };
  const settings = await getMonetizationSettings();
  if (!settings.referral_enabled) return { available: false as const };

  const codeRow = unwrap(
    await supabaseAdmin.from("referral_codes").select("code, is_active").eq("account_id", customer.accountId).maybeSingle()
  ) as { code: string; is_active: boolean } | null;
  if (!codeRow?.is_active) return { available: false as const };

  const [invited, rewards, ledger] = await Promise.all([
    supabaseAdmin.from("referrals").select("id, referred_account_id, status, created_at, qualified_at").eq("referrer_account_id", customer.accountId).limit(5000),
    supabaseAdmin.from("referral_rewards").select("amount_uzs, status").eq("account_id", customer.accountId).limit(5000),
    supabaseAdmin.from("referral_ledger").select("balance_after_uzs").eq("account_id", customer.accountId).order("id", { ascending: false }).limit(1),
  ]);
  const people = (unwrap(invited) as any[]) || [];
  const rws = (unwrap(rewards) as any[]) || [];
  const ids = people.map((p) => p.referred_account_id);
  const identities = ids.length
    ? ((unwrap(await supabaseAdmin.from("customer_identities").select("account_id, provider, phone_verified").in("account_id", ids)) as any[]) || [])
    : [];
  const counted = people.filter((p) => p.status === "qualified");
  const byProvider = (prov: string) =>
    counted.filter((p) => providerOf(identities.filter((i) => i.account_id === p.referred_account_id)) === prov).length;
  const sum = (...statuses: string[]) => rws.filter((r) => statuses.includes(r.status)).reduce((s, r) => s + Number(r.amount_uzs), 0);

  return {
    available: true as const,
    code: codeRow.code,
    links: referralLinks(codeRow.code),
    price_uzs: settings.referral_reward_uzs,
    rule: settings.referral_qualify,
    stats: {
      registered: people.length,
      counted: counted.length,
      counted_google: byProvider("google"),
      counted_telegram: byProvider("telegram"),
      waiting: people.filter((p) => p.status === "registered").length,
      rejected: people.filter((p) => p.status === "rejected").length,
    },
    rewards: {
      earned_uzs: sum("approved", "paid"),
      paid_uzs: sum("paid"),
      pending_uzs: sum("pending"),
      balance_uzs: Number((unwrap(ledger) as any[])?.[0]?.balance_after_uzs ?? 0),
    },
  };
}

/** Attach the signed-in (new) account to the link owner; counts it at once when registered. */
export async function attachReferral(customer: Customer, code: string, channel: "web" | "telegram", ipHash: string | null) {
  if (!(await referralsReady())) return { status: "not_eligible", reason: "unavailable" };
  return monRpc<{ status: string; reason?: string }>("mon_referral_attach", {
    p_account_id: customer.accountId,
    p_code: code,
    p_channel: channel,
    p_ip_hash: ipHash,
  });
}

/** Bot: /start ref_<code> before the visitor has an account. */
export async function captureTelegramReferral(telegramUserId: number, code: string): Promise<boolean> {
  if (!(await referralsReady())) return false;
  try {
    return await monRpc<boolean>("mon_referral_capture_telegram", { p_telegram_user_id: telegramUserId, p_code: code });
  } catch {
    return false;
  }
}

/** Bot: after the contact is shared and the account exists, attach the remembered code. */
export async function attachPendingTelegramReferral(telegramUserId: number, accountId: string) {
  if (!(await referralsReady())) return null;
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

/**
 * A Telegram visitor who came through a link counts once the phone is shared with the bot
 * (called from the bot webhook after the contact message).
 */
export async function qualifyReferralRegistration(accountId: string) {
  if (!(await referralsReady())) return null;
  try {
    return await monRpc<{ status: string }>("mon_referral_qualify_registration", { p_account_id: accountId });
  } catch (err) {
    console.warn("[referrals] registration not counted:", (err as Error)?.message);
    return null;
  }
}

// ------------------------------------------------------------------ admin

async function accountMap(ids: string[]) {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return new Map<string, any>();
  const rows = unwrap(
    await supabaseAdmin
      .from("customer_accounts")
      .select("id, display_name, status, customer_identities(provider, phone_e164, phone_verified, telegram_username, email)")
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
    provider: providerOf(ids),
  };
}

/** Everything the admin «Рефералка» section shows: links with counts and money, all registrations. */
export async function adminReferralOverview() {
  if (!(await referralsReady())) throw new MonetizationError("referrals_unavailable");
  const settings = await getMonetizationSettings();
  const [codesRes, refsRes, rewardsRes] = await Promise.all([
    supabaseAdmin.from("referral_codes").select("account_id, code, is_active, issued_by, note, created_at, updated_at").order("created_at", { ascending: false }).limit(1000),
    supabaseAdmin
      .from("referrals")
      .select("id, referrer_account_id, referred_account_id, code, channel, status, status_reason, created_at, qualified_at")
      .order("created_at", { ascending: false })
      .limit(5000),
    supabaseAdmin.from("referral_rewards").select("id, referral_id, account_id, amount_uzs, status, payout_ref, paid_at, decision_note, created_at").limit(5000),
  ]);
  const codes = unwrap(codesRes) as any[];
  const refs = unwrap(refsRes) as any[];
  const rewards = unwrap(rewardsRes) as any[];
  const names = await accountMap([...codes.map((c) => c.account_id), ...refs.flatMap((r) => [r.referrer_account_id, r.referred_account_id])]);

  const links = codes.map((c) => {
    const mine = refs.filter((r) => r.referrer_account_id === c.account_id);
    const counted = mine.filter((r) => r.status === "qualified");
    const providers = counted.map((r) => person(names.get(r.referred_account_id))?.provider);
    const rws = rewards.filter((w) => w.account_id === c.account_id);
    const sum = (...st: string[]) => rws.filter((w) => st.includes(w.status)).reduce((s, w) => s + Number(w.amount_uzs), 0);
    return {
      ...c,
      owner: person(names.get(c.account_id)),
      links: referralLinks(c.code),
      registered: mine.length,
      counted: counted.length,
      counted_google: providers.filter((p) => p === "google").length,
      counted_telegram: providers.filter((p) => p === "telegram").length,
      waiting: mine.filter((r) => r.status === "registered").length,
      rejected: mine.filter((r) => r.status === "rejected").length,
      earned_uzs: sum("approved", "paid"),
      paid_uzs: sum("paid"),
      balance_uzs: sum("approved"),
      pending_uzs: sum("pending"),
    };
  });

  return {
    settings: {
      enabled: Boolean(settings.referral_enabled),
      price_uzs: settings.referral_reward_uzs,
      rule: settings.referral_qualify,
    },
    stats: {
      links: codes.length,
      active_links: codes.filter((c) => c.is_active).length,
      registered: refs.length,
      counted: refs.filter((r) => r.status === "qualified").length,
      waiting: refs.filter((r) => r.status === "registered").length,
      rejected: refs.filter((r) => r.status === "rejected").length,
      to_pay_uzs: rewards.filter((w) => w.status === "approved").reduce((s, w) => s + Number(w.amount_uzs), 0),
      paid_uzs: rewards.filter((w) => w.status === "paid").reduce((s, w) => s + Number(w.amount_uzs), 0),
    },
    links,
    referrals: refs.map((r) => ({
      ...r,
      referrer: person(names.get(r.referrer_account_id)),
      referred: person(names.get(r.referred_account_id)),
      reward: rewards.find((w) => w.referral_id === r.id) || null,
    })),
  };
}

export async function issueReferralCode(accountId: string, note: string | null, actorId: string) {
  if (!(await referralsReady())) throw new MonetizationError("referrals_unavailable");
  return monRpc("mon_referral_issue_code", { p_account_id: accountId, p_note: note ? note.slice(0, 200) : null, p_actor_id: actorId });
}

export async function setReferralCodeActive(accountId: string, active: boolean, actorId: string) {
  if (!(await referralsReady())) throw new MonetizationError("referrals_unavailable");
  return monRpc("mon_referral_set_code_active", { p_account_id: accountId, p_active: active, p_actor_id: actorId });
}

/** How many registrations / money entries belong to one link owner (any status). */
async function referralHistoryCount(accountId: string): Promise<number> {
  const [refs, rewards, ledger] = await Promise.all([
    supabaseAdmin.from("referrals").select("id", { count: "exact", head: true }).eq("referrer_account_id", accountId),
    supabaseAdmin.from("referral_rewards").select("id", { count: "exact", head: true }).eq("account_id", accountId),
    supabaseAdmin.from("referral_ledger").select("id", { count: "exact", head: true }).eq("account_id", accountId),
  ]);
  for (const r of [refs, rewards, ledger]) if (r.error) throw new MonetizationError("internal", r.error.message);
  return (refs.count || 0) + (rewards.count || 0) + (ledger.count || 0);
}

/**
 * Delete a referral link the admin created by mistake. Only a link nobody registered through
 * (no referral, reward or ledger entry for its owner) can be deleted; a used link keeps its
 * history and can only be switched off. The link is switched off first, so no new registration
 * can attach while it is being deleted; if one did attach meanwhile, it is switched back and
 * the deletion is refused.
 */
export async function deleteReferralCode(accountId: string, actorId: string) {
  if (!(await referralsReady())) throw new MonetizationError("referrals_unavailable");
  const row = unwrap(
    await supabaseAdmin.from("referral_codes").select("account_id, code, is_active, note").eq("account_id", accountId).maybeSingle()
  ) as { account_id: string; code: string; is_active: boolean; note: string | null } | null;
  if (!row) throw new MonetizationError("not_found");
  if ((await referralHistoryCount(accountId)) > 0) throw new MonetizationError("referral_link_in_use");

  if (row.is_active) await monRpc("mon_referral_set_code_active", { p_account_id: accountId, p_active: false, p_actor_id: actorId });
  if ((await referralHistoryCount(accountId)) > 0) {
    if (row.is_active) await monRpc("mon_referral_set_code_active", { p_account_id: accountId, p_active: true, p_actor_id: actorId });
    throw new MonetizationError("referral_link_in_use");
  }
  unwrap(await supabaseAdmin.from("referral_codes").delete().eq("account_id", accountId).eq("code", row.code));
  await audit({ actorType: "admin", actorId, action: "referral_code.deleted", entity: "referral_code", entityId: row.code, before: row });
  return { deleted: true, code: row.code };
}

/** Pay the whole balance of one link owner (price × counted registrations not yet paid). */
export async function payReferralAccount(accountId: string, payoutRef: string, actorId: string) {
  if (!(await referralsReady())) throw new MonetizationError("referrals_unavailable");
  if (!payoutRef) throw new MonetizationError("reference_required");
  return monRpc<{ paid_rewards: number; paid_uzs: number; balance_uzs: number }>("mon_referral_pay_account", {
    p_account_id: accountId,
    p_payout_ref: payoutRef.slice(0, 120),
    p_actor_id: actorId,
  });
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
