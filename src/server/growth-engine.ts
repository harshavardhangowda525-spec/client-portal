import { runInBackground } from "@/lib/platform";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { withDb, SYSTEM, asSystem, assertAdmin, audit, nextNumber, isUuid, type Actor, type Tx } from "./core";
import { parse, optText } from "./validate";
import { notifyAdmins, notifyClientUsers } from "./notify";
import { sendEmail } from "./delivery";
import { AppError, forbidden, notFound } from "@/lib/errors";
import { appUrl, company } from "@/lib/config";
import { istToday, istDate, addDays, daysBetween } from "@/lib/dates";

/**
 * Infinity Growth Engine.
 *
 * Infinity Credits are service-only loyalty credits (1 credit = ₹1 off eligible Infinity services). They are never cash,
 * never transferable and never paid out. Balances are always derived from the append-only credit ledger:
 *  - earn rows are created only from a verified, confirmed, non-credit payment by a referred client;
 *  - they stay "pending" for the configured period (refund window), then become "approved" and expire after N months;
 *  - a refund reverses the earn row (whatever is left of it) and flags admins if part of it was already used;
 *  - a redemption request holds credits FIFO (oldest-expiring first); an admin confirms it against a real invoice,
 *    limited to a share of that bill, which records a confirmed payment with method "credits".
 */

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------
const tierKey = z.enum(["silver", "gold", "platinum"]);
export type TierKey = z.infer<typeof tierKey>;
const settingsSchema = z.object({
  enabled: z.boolean(),
  tiers: z.array(z.object({
    key: tierKey, name: z.string().trim().min(1).max(40), percent: z.coerce.number().min(0).max(50),
    min_referrals: z.coerce.number().int().min(0).max(1000), benefits: z.string().trim().max(300),
  })).length(3),
  cap_per_referral: z.coerce.number().int().min(0).max(1_000_000),
  pending_days: z.coerce.number().int().min(0).max(120),
  expiry_months: z.coerce.number().int().min(1).max(60),
  max_bill_percent: z.coerce.number().int().min(1).max(100),
  welcome: z.object({ enabled: z.boolean(), percent: z.coerce.number().min(1).max(50), max_discount: z.coerce.number().int().min(1).max(1_000_000), days: z.coerce.number().int().min(1).max(60) }),
  offer_messages_per_week: z.coerce.number().int().min(0).max(14),
  approve_messages: z.boolean(),
  follow_ups: z.object({
    no_demo_days: z.coerce.number().int().min(1).max(60), quote_unanswered_days: z.coerce.number().int().min(1).max(60),
    coupon_expiring_days: z.coerce.number().int().min(1).max(30), unused_credits_days: z.coerce.number().int().min(7).max(365),
    expiring_credits_days: z.coerce.number().int().min(1).max(120),
  }),
});
export type GrowthSettings = z.infer<typeof settingsSchema>;

export const DEFAULT_GROWTH: GrowthSettings = {
  enabled: true,
  tiers: [
    { key: "silver", name: "Silver", percent: 5, min_referrals: 0, benefits: "Referral credits on every referred project" },
    { key: "gold", name: "Gold", percent: 7, min_referrals: 3, benefits: "Higher credits and early access to offers" },
    { key: "platinum", name: "Platinum", percent: 10, min_referrals: 10, benefits: "Highest credits, priority support and exclusive offers" },
  ],
  cap_per_referral: 5000, pending_days: 14, expiry_months: 12, max_bill_percent: 50,
  welcome: { enabled: true, percent: 10, max_discount: 10000, days: 10 },
  offer_messages_per_week: 2, approve_messages: false,
  follow_ups: { no_demo_days: 2, quote_unanswered_days: 3, coupon_expiring_days: 2, unused_credits_days: 30, expiring_credits_days: 30 },
};

export async function getGrowthSettings(tx?: Tx): Promise<GrowthSettings> {
  const load = async (t: Tx) => (await t<{ value: Partial<GrowthSettings> }[]>`select value from app_settings where key = 'growth_engine'`)[0]?.value;
  const v = tx ? await load(tx) : await withDb(SYSTEM, load);
  const merged = { ...DEFAULT_GROWTH, ...(v ?? {}) } as GrowthSettings;
  merged.welcome = { ...DEFAULT_GROWTH.welcome, ...(v?.welcome ?? {}) };
  merged.follow_ups = { ...DEFAULT_GROWTH.follow_ups, ...(v?.follow_ups ?? {}) };
  return merged;
}

export async function saveGrowthSettings(actor: Actor, input: unknown) {
  assertAdmin(actor);
  const d = parse(settingsSchema, input);
  const [s, g, p] = d.tiers;
  if (s.key !== "silver" || g.key !== "gold" || p.key !== "platinum") throw new AppError("Tiers must be Silver, Gold and Platinum in that order.");
  if (!(s.min_referrals <= g.min_referrals && g.min_referrals <= p.min_referrals)) throw new AppError("Each tier needs at least as many referrals as the one before it.");
  return withDb(actor, async (tx) => {
    const before = await getGrowthSettings(tx);
    await tx`insert into app_settings (key, value) values ('growth_engine', ${tx.json(d as never)}) on conflict (key) do update set value = excluded.value, updated_at = now()`;
    await audit(tx, actor, "growth.settings_updated", "settings", "growth_engine", null, { enabled: d.enabled, tiers: d.tiers.map((t) => `${t.key}:${t.percent}%/${t.min_referrals}`), cap: d.cap_per_referral });
    // Better referral rewards are news: tell clients automatically.
    const after = await getGrowthSettings(tx);
    if (!after.enabled || !referralOfferImproved(before, after)) return 0;
    const n = await broadcastReferralOffer(tx, { title: "Referral rewards just went up", message: "", audience: "clients", email: false }, after);
    await audit(tx, actor, "referral_offer.announced", "settings", "growth_engine", null, { title: "Referral rewards just went up", message: "", audience: "clients", clients: n, auto: true });
    await smsReady(tx, actor, "Referral rewards just went up");
    return n;
  });
}

/** True when any tier pays a higher percentage, or the welcome offer for referred businesses got better or was switched on. */
export function referralOfferImproved(a: GrowthSettings, b: GrowthSettings) {
  if (!a.enabled) return b.enabled;
  if (b.tiers.some((t) => t.percent > (a.tiers.find((x) => x.key === t.key)?.percent ?? Infinity))) return true;
  if (!b.welcome.enabled) return false;
  return !a.welcome.enabled || b.welcome.percent > a.welcome.percent || b.welcome.max_discount > a.welcome.max_discount;
}

export function tierFor(s: GrowthSettings, successful: number) {
  return [...s.tiers].reverse().find((t) => successful >= t.min_referrals) ?? s.tiers[0];
}
export function nextTier(s: GrowthSettings, current: TierKey) {
  const i = s.tiers.findIndex((t) => t.key === current);
  return i >= 0 && i < s.tiers.length - 1 ? s.tiers[i + 1] : null;
}

// ---------------------------------------------------------------------------
// Pipeline mapping (8 client-facing stages)
// ---------------------------------------------------------------------------
export const PIPELINE = ["New referral", "Qualified", "Demo booked", "Proposal sent", "Negotiation", "Payment verified", "Converted", "Reward approved"] as const;
export function pipelineIndex(l: { stage: string; converted_at: Date | null; paid?: boolean; rewarded?: boolean }) {
  if (l.rewarded) return 7;
  if (l.converted_at) return 6;
  if (l.paid) return 5;
  switch (l.stage) {
    case "qualified": return 1;
    case "call_scheduled": case "call_completed": return 2;
    case "proposal_sent": return 3;
    case "negotiation": case "won": return 4;
    case "lost": case "disqualified": return -1;
    default: return 0;
  }
}

// ---------------------------------------------------------------------------
// Balances
// ---------------------------------------------------------------------------
export type Balance = { available: number; pending: number; held: number; redeemed: number; expiringSoon: number; nextExpiry: Date | null; lifetime: number };

export async function balanceTx(tx: Tx, clientId: string, expiringDays = 30): Promise<Balance> {
  const [b] = await tx<{ available: number; pending: number; held: number; redeemed: number; expiring: number; next: Date | null; lifetime: number }[]>`
    select
      coalesce(sum(remaining) filter (where kind in ('earn', 'adjust') and status = 'approved' and (expires_at is null or expires_at > now())), 0)::int as available,
      coalesce(sum(amount) filter (where kind = 'earn' and status = 'pending'), 0)::int as pending,
      coalesce(-sum(amount) filter (where kind = 'redeem' and status = 'held'), 0)::int as held,
      coalesce(-sum(amount) filter (where kind = 'redeem' and status = 'redeemed'), 0)::int as redeemed,
      coalesce(sum(remaining) filter (where kind in ('earn', 'adjust') and status = 'approved' and expires_at > now() and expires_at <= now() + make_interval(days => ${expiringDays}::int)), 0)::int as expiring,
      min(expires_at) filter (where kind in ('earn', 'adjust') and status = 'approved' and remaining > 0 and expires_at > now()) as next,
      coalesce(sum(amount) filter (where kind = 'earn' and status in ('approved', 'expired')), 0)::int as lifetime
    from credit_ledger where client_id = ${clientId}`;
  return { available: b.available, pending: b.pending, held: b.held, redeemed: b.redeemed, expiringSoon: b.expiring, nextExpiry: b.next, lifetime: b.lifetime };
}

/** Take `amount` credits from the oldest-expiring approved rows, writing one negative row per source row. */
async function consume(tx: Tx, clientId: string, amount: number, row: { kind: "redeem" | "adjust"; status: "held" | "redeemed" | "final"; redemption_id?: string | null; note?: string | null; created_by?: string | null }) {
  const sources = await tx<{ id: string; remaining: number }[]>`
    select id, remaining from credit_ledger where client_id = ${clientId} and kind in ('earn', 'adjust') and status = 'approved' and remaining > 0
      and (expires_at is null or expires_at > now()) order by expires_at nulls last, created_at for update`;
  let left = amount;
  for (const s of sources) {
    if (left <= 0) break;
    const take = Math.min(left, s.remaining);
    await tx`update credit_ledger set remaining = remaining - ${take} where id = ${s.id}`;
    await tx`insert into credit_ledger ${tx({ client_id: clientId, kind: row.kind, status: row.status, amount: -take, earn_id: s.id, redemption_id: row.redemption_id ?? null,
      note: row.note ?? null, created_by: row.created_by ?? null })}`;
    left -= take;
  }
  if (left > 0) throw new AppError("Not enough credits available.");
}

/** Give held credits back to the rows they came from. */
async function releaseHolds(tx: Tx, redemptionId: string) {
  const held = await tx<{ id: string; amount: number; earn_id: string | null }[]>`
    select id, amount, earn_id from credit_ledger where redemption_id = ${redemptionId} and kind = 'redeem' and status = 'held' for update`;
  for (const h of held) {
    if (h.earn_id) await tx`update credit_ledger set remaining = remaining + ${-h.amount} where id = ${h.earn_id} and status = 'approved'`;
    await tx`update credit_ledger set status = 'released' where id = ${h.id}`;
  }
  return held.reduce((s, h) => s - h.amount, 0);
}

// ---------------------------------------------------------------------------
// Earning (from the billing payment hook)
// ---------------------------------------------------------------------------
const BLOCKING_FLAGS = ["self_referral", "existing_client", "suspicious", "duplicate"];

/** Called after any payment status change. Idempotent. Never earns from credit payments or unverified online payments. */
export async function onPaymentForCredits(paymentId: string) {
  if (!isUuid(paymentId)) return null;
  const s = await getGrowthSettings();
  return withDb(SYSTEM, async (tx) => {
    const [p] = await tx<{ id: string; status: string; amount: number; method: string; source: string; verified_at: Date | null; client_id: string }[]>`
      select x.id, x.status, x.amount, x.method, x.source, x.verified_at, pr.client_id from payments x join projects pr on pr.id = x.project_id where x.id = ${paymentId}`;
    if (!p || p.method === "credits") return null;
    if (p.status === "refunded") return reverseEarn(tx, paymentId, "The referred client's payment was refunded");
    if (p.status !== "confirmed" || !s.enabled) return null;
    if (p.source !== "manual" && !p.verified_at) return null;
    // The paying client must have come in through a referral (attribution exists, lead not lost/disqualified or flagged).
    const [a] = await tx<{ lead_id: string; referrer_client_id: string; flags: string[]; business_name: string; created_at: Date }[]>`
      select a.lead_id, a.referrer_client_id, l.flags, l.business_name, l.created_at from referral_attributions a join leads l on l.id = a.lead_id
      where l.client_id = ${p.client_id} and l.stage not in ('lost', 'disqualified') order by l.created_at limit 1`;
    if (!a || a.referrer_client_id === p.client_id || a.flags.some((f) => BLOCKING_FLAGS.includes(f))) return null;
    const [ref] = await tx<{ growth_tier: TierKey; portal_access_revoked_at: Date | null }[]>`select growth_tier, portal_access_revoked_at from client_profiles where id = ${a.referrer_client_id}`;
    if (!ref || ref.portal_access_revoked_at) return null;
    const tier = s.tiers.find((t) => t.key === ref.growth_tier) ?? s.tiers[0];
    const [{ used }] = await tx<{ used: number }[]>`select coalesce(sum(amount), 0)::int as used from credit_ledger where lead_id = ${a.lead_id} and kind = 'earn' and status <> 'reversed'`;
    // A referral sent in during a referral sprint earns the sprint bonus on top of the tier rate.
    const bonus = sprintBonusFor(await getGoal(tx), istDate(a.created_at));
    const percent = tier.percent + bonus;
    const amount = Math.min(Math.round((Number(p.amount) * percent) / 100), Math.max(0, s.cap_per_referral - used));
    if (amount < 1) return null;
    const [row] = await tx<{ id: string }[]>`
      insert into credit_ledger ${tx({ client_id: a.referrer_client_id, kind: "earn", status: s.pending_days > 0 ? "pending" : "approved", amount, remaining: amount,
        lead_id: a.lead_id, payment_id: p.id, tier: tier.key, percent, base_amount: p.amount,
        note: `${tier.name} ${tier.percent}%${bonus ? ` + ${bonus}% referral sprint bonus` : ""} of a referred payment by ${a.business_name}`,
        approve_after: new Date(Date.now() + s.pending_days * 86400_000),
        approved_at: s.pending_days > 0 ? null : new Date(),
        expires_at: s.pending_days > 0 ? null : expiryFrom(new Date(), s) })}
      on conflict (payment_id) where kind = 'earn' do nothing returning id`;
    if (!row) return null;
    await notifyClientUsers(tx, null, a.referrer_client_id, { type: "credits_pending", link: "/portal/wallet",
      title: `You earned ${amount.toLocaleString("en-IN")} Infinity Credits`,
      body: s.pending_days > 0 ? `They become available after ${s.pending_days} days, once the payment is final.` : "They're ready to use on your next service." });
    return row.id;
  });
}

const expiryFrom = (from: Date, s: GrowthSettings) => { const d = new Date(from); d.setMonth(d.getMonth() + s.expiry_months); return d; };

async function reverseEarn(tx: Tx, paymentId: string, reason: string) {
  const [e] = await tx<{ id: string; client_id: string; status: string; amount: number; remaining: number }[]>`
    select id, client_id, status, amount, remaining from credit_ledger where payment_id = ${paymentId} and kind = 'earn' for update`;
  if (!e || e.status === "reversed") return null;
  if (e.status === "approved" && e.remaining > 0) {
    await tx`insert into credit_ledger ${tx({ client_id: e.client_id, kind: "reverse", status: "final", amount: -e.remaining, earn_id: e.id, payment_id: null, note: reason })}`;
  }
  // Credits currently held for a pending redemption come back to this row first, then are reversed with it.
  const spent = e.status === "approved" ? e.amount - e.remaining : 0;
  await tx`update credit_ledger set status = 'reversed', remaining = 0, note = left(coalesce(note, '') || ' · Reversed: ' || ${reason}, 500) where id = ${e.id}`;
  if (spent > 0) {
    await notifyAdmins(tx, null, { type: "credits_review", link: "/admin/growth-engine#suspicious",
      title: `${spent.toLocaleString("en-IN")} credits were already used before the referred payment was refunded`, body: "Please review this client's wallet." });
  }
  return e.id;
}

// ---------------------------------------------------------------------------
// Daily: approve, expire, tiers
// ---------------------------------------------------------------------------
export async function approveDueCredits(now = new Date()) {
  const s = await getGrowthSettings();
  return withDb(SYSTEM, async (tx) => {
    const due = await tx<{ id: string; client_id: string; amount: number; payment_id: string | null }[]>`
      update credit_ledger c set status = 'approved', approved_at = ${now}, expires_at = ${expiryFrom(now, s)}
      where c.kind = 'earn' and c.status = 'pending' and c.approve_after <= ${now}
        and (c.payment_id is null or exists (select 1 from payments x where x.id = c.payment_id and x.status = 'confirmed'))
      returning c.id, c.client_id, c.amount, c.payment_id`;
    const byClient = new Map<string, number>();
    for (const d of due) byClient.set(d.client_id, (byClient.get(d.client_id) ?? 0) + d.amount);
    for (const [clientId, amount] of byClient) {
      await notifyClientUsers(tx, null, clientId, { type: "credits_approved", link: "/portal/wallet",
        title: `${amount.toLocaleString("en-IN")} Infinity Credits are ready to use`, body: "Use them on optimisation, maintenance, SEO or upgrades." });
    }
    return due.length;
  });
}

export async function expireCredits(now = new Date()) {
  return withDb(SYSTEM, async (tx) => {
    const rows = await tx<{ id: string; client_id: string; remaining: number }[]>`
      select id, client_id, remaining from credit_ledger where kind in ('earn', 'adjust') and status = 'approved' and expires_at <= ${now} for update`;
    for (const r of rows) {
      if (r.remaining > 0) await tx`insert into credit_ledger ${tx({ client_id: r.client_id, kind: "expire", status: "final", amount: -r.remaining, earn_id: r.id, note: "Credits expired" })}`;
      await tx`update credit_ledger set status = 'expired', remaining = 0 where id = ${r.id}`;
    }
    return rows.length;
  });
}

export async function recomputeTiers() {
  const s = await getGrowthSettings();
  return withDb(SYSTEM, async (tx) => {
    const rows = await tx<{ id: string; growth_tier: TierKey; n: number }[]>`
      select c.id, c.growth_tier, (select count(*)::int from referral_attributions a join leads l on l.id = a.lead_id
        where a.referrer_client_id = c.id and l.converted_at is not null and not (l.flags && ${BLOCKING_FLAGS}::text[])) as n
      from client_profiles c`;
    let changed = 0;
    for (const r of rows) {
      const t = tierFor(s, r.n);
      if (t.key === r.growth_tier) continue;
      await tx`update client_profiles set growth_tier = ${t.key} where id = ${r.id}`;
      changed++;
      const up = s.tiers.findIndex((x) => x.key === t.key) > s.tiers.findIndex((x) => x.key === r.growth_tier);
      if (up) await notifyClientUsers(tx, null, r.id, { type: "tier_up", link: "/portal/referrals", title: `You're now a ${t.name} Growth Partner`, body: `You now earn ${t.percent}% in credits on referred projects.` });
    }
    return changed;
  });
}

// ---------------------------------------------------------------------------
// Client: wallet, partner dashboard, redemptions
// ---------------------------------------------------------------------------
function clientOnly(actor: Actor) {
  if (actor.role !== "client" || !actor.clientId) throw forbidden();
  return actor.clientId;
}

export async function myWallet(actor: Actor) {
  const clientId = clientOnly(actor);
  const s = await getGrowthSettings();
  return withDb(actor, async (tx) => {
    const balance = await balanceTx(tx, clientId, s.follow_ups.expiring_credits_days);
    const history = await tx<{ id: string; kind: string; status: string; amount: number; note: string | null; created_at: Date; approve_after: Date | null; expires_at: Date | null; redemption_id: string | null }[]>`
      select id, kind, status, amount, note, created_at, approve_after, expires_at, redemption_id from credit_ledger
      where client_id = ${clientId} and kind <> 'redeem' order by created_at desc limit 100`;
    const redemptions = await tx<{ id: string; requested: number; applied: number | null; status: string; note: string | null; decision_note: string | null; created_at: Date; service_name: string | null }[]>`
      select r.id, r.requested, r.applied, r.status, r.note, r.decision_note, r.created_at, s.name as service_name
      from credit_redemptions r left join service_catalog s on s.id = r.service_id where r.client_id = ${clientId} order by r.created_at desc limit 50`;
    const services = await tx<{ id: string; name: string; summary: string; category: string; price_label: string | null }[]>`
      select id, name, summary, category, price_label from service_catalog where is_active order by (category = 'care') desc, position, name`;
    return { settings: { maxBillPercent: s.max_bill_percent, pendingDays: s.pending_days, expiryMonths: s.expiry_months }, balance, history, redemptions, services };
  });
}

const redeemSchema = z.object({
  amount: z.coerce.number().int().min(1).max(10_000_000),
  service_id: z.string().optional().nullable().transform((v) => v || null).refine((v) => v === null || isUuid(v), "is not valid"),
  note: optText(1000),
});

export async function requestRedemption(actor: Actor, input: unknown) {
  const clientId = clientOnly(actor);
  const d = parse(redeemSchema, input);
  const s = await getGrowthSettings();
  if (!s.enabled) throw new AppError("Infinity Credits are paused right now.");
  return withDb(actor, async (tx) => {
    const [open] = await tx<{ n: number }[]>`select count(*)::int as n from credit_redemptions where client_id = ${clientId} and status = 'requested'`;
    if (open.n >= 3) throw new AppError("You already have requests waiting. Our team will confirm them shortly.");
    const b = await balanceTx(tx, clientId);
    if (d.amount > b.available) throw new AppError(`You have ${b.available.toLocaleString("en-IN")} credits available.`);
    return asSystem(tx, actor, async () => {
      const [r] = await tx<{ id: string }[]>`insert into credit_redemptions ${tx({ client_id: clientId, service_id: d.service_id, requested: d.amount, note: d.note, created_by: actor.userId })} returning id`;
      await consume(tx, clientId, d.amount, { kind: "redeem", status: "held", redemption_id: r.id, note: "Held for a redemption request", created_by: actor.userId });
      await audit(tx, actor, "credits.redeem_requested", "credit_redemption", r.id, null, { amount: d.amount });
      await notifyAdmins(tx, actor, { type: "credits_redeem", link: "/admin/growth-engine#redemptions", title: `Credits redemption to confirm: ${d.amount.toLocaleString("en-IN")} credits` });
      return r.id;
    });
  });
}

export async function cancelRedemption(actor: Actor, redemptionId: string) {
  const clientId = clientOnly(actor);
  if (!isUuid(redemptionId)) throw notFound();
  await withDb(actor, async (tx) => {
    const [r] = await tx<{ status: string }[]>`select status from credit_redemptions where id = ${redemptionId} and client_id = ${clientId}`;
    if (!r) throw notFound();
    if (r.status !== "requested") throw new AppError("This request has already been handled.");
    await asSystem(tx, actor, async () => {
      await releaseHolds(tx, redemptionId);
      await tx`update credit_redemptions set status = 'cancelled', decided_at = now() where id = ${redemptionId}`;
      await audit(tx, actor, "credits.redeem_cancelled", "credit_redemption", redemptionId, null, {});
    });
  });
}

const decideSchema = z.object({
  action: z.enum(["confirm", "reject"]),
  invoice_id: z.string().optional().nullable().transform((v) => v || null),
  applied: z.coerce.number().int().min(0).optional().nullable(),
  decision_note: optText(1000),
});

/** Admin confirms a redemption against an issued invoice (at most max_bill_percent of it) or rejects it (credits come back). */
export async function decideRedemption(actor: Actor, redemptionId: string, input: unknown) {
  assertAdmin(actor);
  if (!isUuid(redemptionId)) throw notFound();
  const d = parse(decideSchema, input);
  const s = await getGrowthSettings();
  await withDb(actor, async (tx) => {
    const [r] = await tx<{ id: string; client_id: string; requested: number; status: string }[]>`select id, client_id, requested, status from credit_redemptions where id = ${redemptionId} for update`;
    if (!r) throw notFound();
    if (r.status !== "requested") throw new AppError("This request has already been handled.");
    if (d.action === "reject") {
      await releaseHolds(tx, r.id);
      await tx`update credit_redemptions set status = 'rejected', decided_by = ${actor.userId}, decided_at = now(), decision_note = ${d.decision_note} where id = ${r.id}`;
      await audit(tx, actor, "credits.redeem_rejected", "credit_redemption", r.id, null, {});
      await notifyClientUsers(tx, actor, r.client_id, { type: "credits_redeem", link: "/portal/wallet", title: "Your credits request wasn't applied — the credits are back in your wallet", body: d.decision_note });
      return;
    }
    if (!d.invoice_id || !isUuid(d.invoice_id)) throw new AppError("Choose the invoice to apply the credits to.");
    const [inv] = await tx<{ id: string; project_id: string; amount: number; status: string; number: string; client_id: string; paid: number; credits: number }[]>`
      select i.id, i.project_id, i.amount, i.status, i.number, p.client_id,
        coalesce((select sum(x.amount) from payments x where x.invoice_id = i.id and x.status = 'confirmed'), 0)::float as paid,
        coalesce((select sum(x.amount) from payments x where x.invoice_id = i.id and x.status = 'confirmed' and x.method = 'credits'), 0)::float as credits
      from invoices i join projects p on p.id = i.project_id where i.id = ${d.invoice_id}`;
    if (!inv || inv.client_id !== r.client_id) throw new AppError("That invoice doesn't belong to this client.");
    if (!["issued", "partially_paid"].includes(inv.status)) throw new AppError("Credits can only be applied to an issued, unpaid invoice.");
    const cap = Math.floor((Number(inv.amount) * s.max_bill_percent) / 100) - Math.ceil(inv.credits);
    const due = Math.floor(Number(inv.amount) - inv.paid);
    const applied = Math.min(d.applied || r.requested, r.requested, cap, due);
    if (applied < 1) throw new AppError(`Credits can cover at most ${s.max_bill_percent}% of this bill, and it has already reached that limit or is paid.`);
    // Swap the hold for a final redemption of exactly the applied amount; the rest goes back to the wallet.
    await releaseHolds(tx, r.id);
    await consume(tx, r.client_id, applied, { kind: "redeem", status: "redeemed", redemption_id: r.id, note: `Applied to invoice ${inv.number}`, created_by: actor.userId });
    const receipt = await nextNumber(tx, "RCPT");
    const [pay] = await tx<{ id: string }[]>`insert into payments ${tx({ project_id: inv.project_id, invoice_id: inv.id, amount: applied, method: "credits", status: "confirmed",
      paid_on: istToday(), reference: `Infinity Credits ${r.id.slice(0, 8)}`, notes: "Infinity Credits redemption (not cash)", source: "manual",
      recorded_by: actor.userId, receipt_number: receipt, confirmed_by: actor.userId, confirmed_at: new Date() })} returning id`;
    const { recomputeInvoice } = await import("./billing");
    await recomputeInvoice(tx, inv.id);
    await tx`update credit_redemptions set status = 'confirmed', applied = ${applied}, invoice_id = ${inv.id}, payment_id = ${pay.id},
      decided_by = ${actor.userId}, decided_at = now(), decision_note = ${d.decision_note} where id = ${r.id}`;
    await audit(tx, actor, "credits.redeemed", "credit_redemption", r.id, inv.project_id, { applied, invoice: inv.number });
    await notifyClientUsers(tx, actor, r.client_id, { type: "credits_redeem", link: `/portal/${inv.project_id}/payments`,
      title: `${applied.toLocaleString("en-IN")} credits applied to invoice ${inv.number}`, body: applied < r.requested ? `The remaining ${(r.requested - applied).toLocaleString("en-IN")} credits are back in your wallet.` : null });
  });
}

const adjustSchema = z.object({ amount: z.coerce.number().int().min(-1_000_000).max(1_000_000).refine((v) => v !== 0, "can't be zero"), note: z.string().trim().min(3).max(500) });

/** Manual correction by an admin (always audited). Positive adjustments expire like earned credits. */
export async function adjustCredits(actor: Actor, clientId: string, input: unknown) {
  assertAdmin(actor);
  if (!isUuid(clientId)) throw notFound();
  const d = parse(adjustSchema, input);
  const s = await getGrowthSettings();
  await withDb(actor, async (tx) => {
    if (d.amount > 0) {
      await tx`insert into credit_ledger ${tx({ client_id: clientId, kind: "adjust", status: "approved", amount: d.amount, remaining: d.amount, note: d.note,
        approved_at: new Date(), expires_at: expiryFrom(new Date(), s), created_by: actor.userId })}`;
    } else {
      await consume(tx, clientId, -d.amount, { kind: "adjust", status: "final", note: d.note, created_by: actor.userId });
    }
    await audit(tx, actor, "credits.adjusted", "client", clientId, null, { amount: d.amount, note: d.note });
  });
}

export async function setReferralPreferences(actor: Actor, input: { show_name?: boolean; offers_on_login?: boolean; offers_opt_out?: boolean; notify_push?: boolean }) {
  const clientId = clientOnly(actor);
  await withDb(actor, (tx) => asSystem(tx, actor, async () => {
    if (input.show_name !== undefined) await tx`update client_profiles set show_name_to_referrals = ${!!input.show_name} where id = ${clientId}`;
    if (input.offers_on_login !== undefined) await tx`update client_profiles set offers_on_login = ${!!input.offers_on_login} where id = ${clientId}`;
    if (input.notify_push !== undefined) await tx`update client_profiles set notify_push = ${!!input.notify_push} where id = ${clientId}`;
    if (input.offers_opt_out !== undefined) {
      await tx`update client_profiles set offers_opt_out = ${!!input.offers_opt_out} where id = ${clientId}`;
      if (input.offers_opt_out) await tx`update campaign_recipients set status = 'opted_out' where client_id = ${clientId} and status = 'active'`;
    }
    await audit(tx, actor, "growth.preferences", "client", clientId, null, input);
  }));
}

/** Growth Partner dashboard: link (auto-created), tier progress, referrals in the 8-stage pipeline and wallet summary. */
export async function myGrowth(actor: Actor) {
  const clientId = clientOnly(actor);
  const s = await getGrowthSettings();
  const { getOrCreateLink, linkUrl } = await import("./referrals");
  const link = await getOrCreateLink(actor).catch(() => null);
  return withDb(actor, async (tx) => {
    const [me] = await tx<{ growth_tier: TierKey; show_name_to_referrals: boolean; offers_on_login: boolean; offers_opt_out: boolean; notify_push: boolean; business_name: string; owner_name: string }[]>`
      select growth_tier, show_name_to_referrals, offers_on_login, offers_opt_out, notify_push, business_name, owner_name from client_profiles where id = ${clientId}`;
    const refs = await asSystem(tx, actor, () => tx<{ id: string; method: string; stage: string; business_name: string; created_at: Date; converted_at: Date | null; flags: string[]; paid: boolean; credits: number; approved: boolean }[]>`
      select l.id, a.method, l.stage, l.business_name, l.created_at, l.converted_at, l.flags,
        exists (select 1 from payments x join projects p on p.id = x.project_id where p.client_id = l.client_id and x.status = 'confirmed' and x.method <> 'credits') as paid,
        coalesce((select sum(c.amount) from credit_ledger c where c.lead_id = l.id and c.kind = 'earn' and c.status <> 'reversed'), 0)::int as credits,
        exists (select 1 from credit_ledger c where c.lead_id = l.id and c.kind = 'earn' and c.status = 'approved') as approved
      from referral_attributions a join leads l on l.id = a.lead_id where a.referrer_client_id = ${clientId} order by l.created_at desc limit 100`);
    const visits = link ? await asSystem(tx, actor, async () => (await tx<{ n: number }[]>`select count(*)::int as n from referral_visits where link_id = ${link.id}`)[0].n) : 0;
    const successful = refs.filter((r) => r.converted_at && !r.flags.some((f) => BLOCKING_FLAGS.includes(f))).length;
    const tier = s.tiers.find((t) => t.key === me.growth_tier) ?? s.tiers[0];
    const next = nextTier(s, tier.key);
    const balance = await balanceTx(tx, clientId, s.follow_ups.expiring_credits_days);
    return {
      enabled: s.enabled, me, tier, next, tiers: s.tiers, successful, toNext: next ? Math.max(0, next.min_referrals - successful) : 0,
      cap: s.cap_per_referral, pendingDays: s.pending_days,
      link: link ? { url: linkUrl(link.token), status: link.expires_at && new Date(link.expires_at) < new Date() ? "expired" : link.status } : null,
      stats: { visits, total: refs.length, successful, earned: refs.reduce((a, r) => a + r.credits, 0) },
      balance,
      referrals: refs.map((r) => ({ id: r.id, name: r.method === "introduction" ? r.business_name : "Enquiry via your link", date: r.created_at, credits: r.credits,
        step: pipelineIndex({ stage: r.stage, converted_at: r.converted_at, paid: r.paid, rewarded: r.approved }), closed: ["lost", "disqualified"].includes(r.stage) })),
    };
  });
}

// ---------------------------------------------------------------------------
// Coupons
// ---------------------------------------------------------------------------
export type Coupon = { id: string; code: string; name: string; kind: string; percent: number | null; amount: number | null; max_discount: number | null; min_purchase: number;
  service_id: string | null; audience: string; client_id: string | null; lead_id: string | null; campaign_id: string | null; starts_at: Date; ends_at: Date | null;
  max_uses: number | null; max_uses_per_client: number; stackable: boolean; is_active: boolean; created_at: Date };

export function discountFor(c: Pick<Coupon, "percent" | "amount" | "max_discount">, purchase: number) {
  const raw = c.percent != null ? (purchase * Number(c.percent)) / 100 : Number(c.amount);
  return Math.max(0, Math.floor(Math.min(raw, c.max_discount ?? Infinity, purchase)));
}

const genCode = (prefix: string) => `${prefix}-${randomBytes(5).toString("base64url").toUpperCase().replace(/[^A-Z0-9]/g, "X").slice(0, 6)}`;

type OfferTerms = { percent: number | string | null; amount: number | null; max_discount: number | null; service?: string | null; ends_at?: Date | string | null; code?: string | null };
/** Plain-language summary of an offer, used in every notification so clients see exactly what they get. */
export function describeOffer(o: OfferTerms) {
  const off = o.percent != null ? `${Number(o.percent)}% off${o.max_discount ? ` (up to ₹${o.max_discount.toLocaleString("en-IN")})` : ""}` : `₹${(o.amount ?? 0).toLocaleString("en-IN")} off`;
  const until = o.ends_at ? ` until ${new Date(o.ends_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}` : "";
  return `${off}${o.service ? ` on ${o.service}` : ""}${until}.${o.code ? ` Use code ${o.code}.` : ""}`;
}

/** Portal + phone notification for every active portal user of these clients. Returns how many clients were told. */
export async function notifyClients(tx: Tx, clientIds: string[], n: { type: string; title: string; body: string; link: string; push?: boolean }) {
  if (!clientIds.length) return 0;
  const users = await tx<{ id: string }[]>`select id from users where client_id = any(${clientIds}::uuid[]) and role = 'client' and disabled_at is null`;
  if (users.length) await tx`insert into notifications ${tx(users.map((u) => ({ user_id: u.id, type: n.type, title: n.title.slice(0, 200), body: n.body.slice(0, 2000), link: n.link,
    push_state: n.push === false ? "none" : "pending" })))}`;
  return clientIds.length;
}

/** Check a code for a client (or a prospect's lead) and a purchase. Throws a user-safe reason when it can't be used. */
export async function validateCouponTx(tx: Tx, rawCode: string, who: { clientId?: string | null; leadId?: string | null }, purchase: number, serviceId?: string | null) {
  const code = String(rawCode ?? "").trim().toUpperCase();
  if (!/^[A-Z0-9-]{4,40}$/.test(code)) throw new AppError("That code isn't valid.");
  const [c] = await tx<Coupon[]>`select * from coupons where code = ${code}`;
  if (!c || !c.is_active) throw new AppError("That code isn't valid.");
  const now = new Date();
  if (new Date(c.starts_at) > now) throw new AppError("That offer hasn't started yet.");
  if (c.ends_at && new Date(c.ends_at) <= now) throw new AppError("That offer has expired.");
  if (purchase < c.min_purchase) throw new AppError(`This offer needs a purchase of at least ₹${c.min_purchase.toLocaleString("en-IN")}.`);
  if (c.service_id && serviceId && c.service_id !== serviceId) throw new AppError("This offer is for a different service.");
  if (c.audience === "single_client" && c.client_id !== who.clientId) throw new AppError("That code isn't valid.");
  if (c.audience === "single_lead") {
    const [l] = await tx<{ client_id: string | null }[]>`select client_id from leads where id = ${c.lead_id}`;
    const ok = (who.leadId && who.leadId === c.lead_id) || (who.clientId && l?.client_id === who.clientId);
    if (!ok) throw new AppError("That code isn't valid.");
  }
  if (c.audience === "prospects" && who.clientId) {
    const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from payments x join projects p on p.id = x.project_id where p.client_id = ${who.clientId} and x.status = 'confirmed'`;
    if (n > 0) throw new AppError("This offer is for new clients.");
  }
  if (c.audience === "clients" && !who.clientId) throw new AppError("This offer is for existing clients.");
  if (c.campaign_id && who.clientId) {
    const [r] = await tx<{ status: string }[]>`select status from campaign_recipients where campaign_id = ${c.campaign_id} and client_id = ${who.clientId}`;
    if (!r || r.status !== "active") throw new AppError("That offer isn't available on your account.");
  }
  const [{ total, mine }] = await tx<{ total: number; mine: number }[]>`
    select count(*)::int as total, count(*) filter (where ${who.clientId ? tx`client_id = ${who.clientId}` : tx`lead_id = ${who.leadId ?? null}`})::int as mine
    from coupon_redemptions where coupon_id = ${c.id}`;
  if (c.max_uses && total >= c.max_uses) throw new AppError("That offer has been fully used.");
  if (mine >= c.max_uses_per_client) throw new AppError("You've already used this offer.");
  const discount = discountFor(c, purchase);
  if (discount < 1) throw new AppError("This offer doesn't reduce this amount.");
  return { coupon: c, discount };
}

/** Apply a coupon to a draft invoice (reduces the invoice before it's issued). One coupon per invoice — offers don't stack. */
export async function applyCouponToInvoice(actor: Actor, invoiceId: string, code: string) {
  assertAdmin(actor);
  if (!isUuid(invoiceId)) throw notFound();
  return withDb(actor, async (tx) => {
    const [inv] = await tx<{ id: string; amount: number; status: string; project_id: string; client_id: string; number: string }[]>`
      select i.id, i.amount, i.status, i.project_id, p.client_id, i.number from invoices i join projects p on p.id = i.project_id where i.id = ${invoiceId} for update`;
    if (!inv) throw notFound();
    if (inv.status !== "draft") throw new AppError("Coupons can only be applied to a draft invoice, before it's issued.");
    const [used] = await tx`select 1 from coupon_redemptions where invoice_id = ${inv.id}`;
    if (used) throw new AppError("This invoice already has an offer applied. Offers can't be combined.");
    const { coupon, discount } = await validateCouponTx(tx, code, { clientId: inv.client_id }, Number(inv.amount));
    if (discount >= Number(inv.amount)) throw new AppError("The discount can't cover the whole invoice.");
    await tx`update invoices set amount = amount - ${discount}, description = left(coalesce(description || E'\n', '') || ${`Offer ${coupon.code}: −₹${discount.toLocaleString("en-IN")}`}, 5000) where id = ${inv.id}`;
    await tx`insert into coupon_redemptions ${tx({ coupon_id: coupon.id, client_id: inv.client_id, invoice_id: inv.id, purchase: inv.amount, discount, applied_by: actor.userId })}`;
    if (coupon.campaign_id) await tx`update campaign_recipients set status = 'redeemed' where campaign_id = ${coupon.campaign_id} and client_id = ${inv.client_id}`;
    await audit(tx, actor, "coupon.applied", "invoice", inv.id, inv.project_id, { code: coupon.code, discount });
    return { discount, code: coupon.code };
  });
}

/** Client-side preview of a code (never applies anything). */
export async function checkCoupon(actor: Actor, code: string, purchase: number) {
  const clientId = clientOnly(actor);
  return withDb(actor, (tx) => asSystem(tx, actor, async () => {
    const { coupon, discount } = await validateCouponTx(tx, code, { clientId }, Math.max(1, Math.min(purchase || 0, 100_000_000)));
    return { code: coupon.code, name: coupon.name, discount, ends_at: coupon.ends_at };
  }));
}

const couponSchema = z.object({
  code: z.string().trim().toUpperCase().regex(/^[A-Z0-9-]{4,40}$/, "use 4–40 letters, numbers or dashes").optional().or(z.literal("").transform(() => undefined)),
  name: z.string().trim().min(1).max(120),
  kind: z.enum(["referral", "service", "loyalty", "limited"]),
  discount_type: z.enum(["percent", "amount"]),
  value: z.coerce.number().positive().max(10_000_000),
  max_discount: z.coerce.number().int().positive().optional().or(z.literal("").transform(() => undefined)),
  min_purchase: z.coerce.number().int().min(0).default(0),
  service_id: z.string().optional().transform((v) => v || null),
  audience: z.enum(["everyone", "clients", "prospects", "single_client"]),
  client_id: z.string().optional().transform((v) => v || null),
  ends_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal("").transform(() => undefined)),
  max_uses: z.coerce.number().int().positive().optional().or(z.literal("").transform(() => undefined)),
  notify: z.boolean().default(false),
});

export async function createCoupon(actor: Actor, input: unknown) {
  assertAdmin(actor);
  const d = parse(couponSchema, input);
  if (d.discount_type === "percent" && d.value > 100) throw new AppError("A percentage can't be more than 100.");
  if (d.audience === "single_client" && (!d.client_id || !isUuid(d.client_id))) throw new AppError("Choose the client for this code.");
  if (d.service_id && !isUuid(d.service_id)) throw new AppError("Choose a valid service.");
  return withDb(actor, async (tx) => {
    const code = d.code ?? genCode("INF");
    const [dup] = await tx`select 1 from coupons where code = ${code}`;
    if (dup) throw new AppError("That code already exists.");
    const [c] = await tx<{ id: string }[]>`insert into coupons ${tx({ code, name: d.name, kind: d.kind,
      percent: d.discount_type === "percent" ? d.value : null, amount: d.discount_type === "amount" ? Math.round(d.value) : null,
      max_discount: d.max_discount ?? null, min_purchase: d.min_purchase, service_id: d.service_id, audience: d.audience,
      client_id: d.audience === "single_client" ? d.client_id : null, ends_at: d.ends_on ? new Date(`${d.ends_on}T23:59:59+05:30`) : null,
      max_uses: d.max_uses ?? null, created_by: actor.userId })} returning id`;
    // Tell the clients who can use it, straight away (portal + phone). Prospect-only codes reach nobody here.
    let notified = 0;
    if (d.notify && d.audience !== "prospects") {
      const s = await getGrowthSettings(tx);
      if (s.enabled) {
        const people = d.audience === "single_client"
          ? (await audienceClients(tx, "clients")).filter((p) => p.id === d.client_id)
          : await audienceClients(tx, "clients");
        const [svc] = d.service_id ? await tx<{ name: string }[]>`select name from service_catalog where id = ${d.service_id}` : [];
        const terms = describeOffer({ percent: d.discount_type === "percent" ? d.value : null, amount: d.discount_type === "amount" ? Math.round(d.value) : null,
          max_discount: d.max_discount ?? null, service: svc?.name, ends_at: d.ends_on ? new Date(`${d.ends_on}T23:59:59+05:30`) : null, code });
        const min = d.min_purchase > 0 ? ` On purchases of ₹${d.min_purchase.toLocaleString("en-IN")} or more.` : "";
        notified = await notifyClients(tx, people.map((p) => p.id), { type: "offer", title: `New offer: ${d.name}`, body: `${terms}${min}`, link: "/portal/offers" });
      }
    }
    if (d.audience !== "prospects") await smsReady(tx, actor, d.name);
    await audit(tx, actor, "coupon.created", "coupon", c.id, null, { code, kind: d.kind, notified });
    return { code, notified };
  });
}

export async function setCouponActive(actor: Actor, couponId: string, active: boolean) {
  assertAdmin(actor);
  if (!isUuid(couponId)) throw notFound();
  await withDb(actor, async (tx) => {
    await tx`update coupons set is_active = ${active} where id = ${couponId}`;
    await audit(tx, actor, active ? "coupon.enabled" : "coupon.disabled", "coupon", couponId, null, {});
  });
}

/** Welcome offer for a new prospect (one per lead). Returns null when disabled or the lead is flagged. */
export async function welcomeCouponForLead(tx: Tx, leadId: string) {
  const s = await getGrowthSettings(tx);
  if (!s.enabled || !s.welcome.enabled) return null;
  const [l] = await tx<{ flags: string[] }[]>`select flags from leads where id = ${leadId}`;
  if (!l || l.flags.some((f) => BLOCKING_FLAGS.includes(f))) return null;
  const [existing] = await tx<{ code: string; ends_at: Date }[]>`select code, ends_at from coupons where lead_id = ${leadId} and kind = 'welcome'`;
  if (existing) return existing;
  const ends = new Date(Date.now() + s.welcome.days * 86400_000);
  for (let i = 0; i < 5; i++) {
    const code = genCode("WELCOME");
    const [c] = await tx<{ code: string; ends_at: Date }[]>`insert into coupons ${tx({ code, name: `Welcome offer: ${s.welcome.percent}% off your first project`, kind: "welcome",
      percent: s.welcome.percent, max_discount: s.welcome.max_discount, audience: "single_lead", lead_id: leadId, ends_at: ends, max_uses: 1 })}
      on conflict do nothing returning code, ends_at`;
    if (c) return c;
  }
  return null;
}

export async function listCoupons(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, (tx) => tx<(Coupon & { uses: number; discount_total: number; client_name: string | null })[]>`
    select c.*, (select count(*)::int from coupon_redemptions r where r.coupon_id = c.id) as uses,
      (select coalesce(sum(r.discount), 0)::float from coupon_redemptions r where r.coupon_id = c.id) as discount_total,
      cp.business_name as client_name
    from coupons c left join client_profiles cp on cp.id = c.client_id where c.kind <> 'welcome' or c.created_at > now() - interval '60 days'
    order by c.created_at desc limit 300`);
}

// ---------------------------------------------------------------------------
// Offer campaigns (10-day offers with reminders)
// ---------------------------------------------------------------------------
const campaignSchema = z.object({
  name: z.string().trim().min(1).max(120),
  audience: z.enum(["clients", "website_without_seo", "gold_platinum"]),
  starts_on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  duration_days: z.coerce.number().int().min(1).max(60).default(10),
  reminder_days: z.array(z.coerce.number().int().min(1).max(60)).default([1, 5, 8, 9]),
  channels: z.array(z.enum(["portal", "email", "push"])).min(1).default(["portal", "email", "push"]),
  title: z.string().trim().min(1).max(120),
  message: z.string().trim().min(1).max(1000),
  require_approval: z.boolean().default(false),
  discount_type: z.enum(["percent", "amount"]),
  value: z.coerce.number().positive().max(10_000_000),
  max_discount: z.coerce.number().int().positive().optional().or(z.literal("").transform(() => undefined)),
  service_id: z.string().optional().transform((v) => v || null),
});

/** Clients an offer goes to. `sms`: anyone with a phone number (finished projects included); otherwise clients with portal access. */
async function audienceClients(tx: Tx, audience: string, sms = false) {
  const base = sms
    ? tx`not c.offers_opt_out and not c.is_sample and length(regexp_replace(coalesce(c.phone, ''), '[^0-9]', '', 'g')) >= 10`
    : tx`c.portal_access_revoked_at is null and not c.offers_opt_out and not c.is_sample
    and exists (select 1 from users u where u.client_id = c.id and u.role = 'client' and u.disabled_at is null)`;
  if (audience === "gold_platinum") return tx<{ id: string }[]>`select c.id from client_profiles c where ${base} and c.growth_tier in ('gold', 'platinum')`;
  if (audience === "website_without_seo") return tx<{ id: string }[]>`select c.id from client_profiles c where ${base}
    and exists (select 1 from projects p where p.client_id = c.id and p.project_type in ('website', 'ecommerce'))
    and not exists (select 1 from projects p where p.client_id = c.id and (p.name ilike '%seo%' or p.project_type = 'maintenance'))`;
  return tx<{ id: string }[]>`select c.id from client_profiles c where ${base}`;
}

export async function createCampaign(actor: Actor, input: unknown) {
  assertAdmin(actor);
  const d = parse(campaignSchema, input);
  if (d.discount_type === "percent" && d.value > 100) throw new AppError("A percentage can't be more than 100.");
  if (d.starts_on < istToday()) throw new AppError("The campaign can't start in the past.");
  if (d.service_id && !isUuid(d.service_id)) throw new AppError("Choose a valid service.");
  const days = [...new Set(d.reminder_days.filter((x) => x <= d.duration_days))].sort((a, b) => a - b);
  return withDb(actor, async (tx) => {
    const [c] = await tx<{ id: string }[]>`insert into offer_campaigns ${tx({ name: d.name, audience: d.audience, starts_on: d.starts_on, duration_days: d.duration_days,
      reminder_days: days, channels: d.channels, title: d.title, message: d.message, require_approval: d.require_approval, created_by: actor.userId })} returning id`;
    const ends = new Date(`${addDays(d.starts_on, d.duration_days - 1)}T23:59:59+05:30`);
    const code = genCode("OFFER");
    const [cp] = await tx<{ id: string }[]>`insert into coupons ${tx({ code, name: d.title, kind: "limited",
      percent: d.discount_type === "percent" ? d.value : null, amount: d.discount_type === "amount" ? Math.round(d.value) : null,
      max_discount: d.max_discount ?? null, service_id: d.service_id, audience: "clients", campaign_id: c.id,
      starts_at: new Date(`${d.starts_on}T00:00:00+05:30`), ends_at: ends, created_by: actor.userId })} returning id`;
    const people = await audienceClients(tx, d.audience);
    if (people.length) await tx`insert into campaign_recipients ${tx(people.map((p) => ({ campaign_id: c.id, client_id: p.id, coupon_id: cp.id })))} on conflict do nothing`;
    // Starting today: announce it now instead of waiting for tomorrow's daily run.
    let announced = 0, queued = 0;
    const s = await getGrowthSettings(tx);
    if (s.enabled && d.starts_on <= istToday()) {
      const r = await processCampaign(tx, { id: c.id, title: d.title, message: d.message, channels: d.channels, duration_days: d.duration_days, starts_on: d.starts_on,
        reminder_days: days, require_approval: d.require_approval, audience: d.audience }, s, new Date());
      announced = r.sent; queued = r.queued;
      if (queued) await notifyAdmins(tx, actor, { type: "offer_approval", link: "/admin/growth-engine/campaigns", title: `${queued} offer messages are waiting for your approval` });
    }
    if (d.starts_on <= istToday()) await smsReady(tx, actor, d.title);
    await audit(tx, actor, "campaign.created", "offer_campaign", c.id, null, { audience: d.audience, recipients: people.length, code, announced });
    return { id: c.id, recipients: people.length, code, announced, queued };
  });
}

export async function cancelCampaign(actor: Actor, campaignId: string) {
  assertAdmin(actor);
  if (!isUuid(campaignId)) throw notFound();
  await withDb(actor, async (tx) => {
    await tx`update offer_campaigns set status = 'cancelled' where id = ${campaignId} and status in ('draft', 'active')`;
    await tx`update coupons set is_active = false where campaign_id = ${campaignId}`;
    await tx`update campaign_recipients set status = 'expired' where campaign_id = ${campaignId} and status = 'active'`;
    await audit(tx, actor, "campaign.cancelled", "offer_campaign", campaignId, null, {});
  });
}

type CampaignRow = { id: string; title: string; message: string; channels: string[]; duration_days: number; starts_on: string; reminder_days: number[]; require_approval: boolean; audience: string };
type CampaignCoupon = { code: string; percent: number | null; amount: number | null; max_discount: number | null; ends_at: Date | null; service: string | null };

const campaignCoupon = async (tx: Tx, campaignId: string) =>
  (await tx<CampaignCoupon[]>`select cp.code, cp.percent::float, cp.amount, cp.max_discount, cp.ends_at, s.name as service
    from coupons cp left join service_catalog s on s.id = cp.service_id where cp.campaign_id = ${campaignId} and cp.is_active limit 1`)[0] ?? null;

/** A client's message for one campaign day. `launch` is the first time this client hears about the offer, whatever the day. */
async function sendCampaignMessage(tx: Tx, c: Omit<CampaignRow, "reminder_days" | "require_approval" | "audience">, clientId: string, day: number, coupon: CampaignCoupon | null, launch = false) {
  const left = c.duration_days - day + 1;
  const urgency = left <= 1 ? "Last day" : left === 2 ? "2 days left" : null;
  const title = launch ? (urgency ? `New offer, ${urgency.toLowerCase()}: ${c.title}` : `New offer: ${c.title}`)
    : day === 1 ? c.title : urgency ? `${urgency}: ${c.title}` : `Reminder: ${c.title}`;
  const body = coupon ? `${c.message} ${describeOffer(coupon)}` : c.message;
  if (c.channels.includes("portal") || c.channels.includes("push")) {
    await notifyClients(tx, [clientId], { type: "offer", title, body, link: "/portal/offers", push: c.channels.includes("push") });
  }
  if (c.channels.includes("email")) {
    const [cl] = await tx<{ email: string; owner_name: string }[]>`select email, owner_name from client_profiles where id = ${clientId}`;
    if (cl?.email) {
      const text = `Hi ${cl.owner_name.split(" ")[0]},\n\n${body}\n\nSee the offer: ${appUrl()}/portal/offers\n\nDon't want offer emails? Turn them off here: ${appUrl()}/portal/offers#preferences\n\n${company().name}`;
      // Delivery is logged in message_deliveries; failures don't stop the run.
      runInBackground(sendEmail({ to: cl.email, subject: title, text, purpose: "offer" }));
    }
  }
}

/**
 * Today's messages for one active campaign. Every recipient hears about the offer once as soon as possible (the launch
 * message: on day 1, or the first run after they joined or after a missed run), then gets reminders on the reminder days
 * within the weekly limit. Opted-out clients get nothing. Idempotent per (campaign, client, day).
 */
async function processCampaign(tx: Tx, c: CampaignRow, s: GrowthSettings, now: Date) {
  const out = { sent: 0, skipped: 0, queued: 0 };
  const day = daysBetween(c.starts_on, istToday(now)) + 1;
  if (day < 1 || day > c.duration_days) return out;
  const coupon = await campaignCoupon(tx, c.id);
  // Clients who joined (or became eligible) after the campaign was created get the offer too.
  const [cp] = await tx<{ id: string }[]>`select id from coupons where campaign_id = ${c.id} and is_active limit 1`;
  const people = cp ? await audienceClients(tx, c.audience) : [];
  if (people.length) await tx`insert into campaign_recipients ${tx(people.map((p) => ({ campaign_id: c.id, client_id: p.id, coupon_id: cp.id })))} on conflict do nothing`;
  const reminderDay = c.reminder_days.includes(day);
  const recips = await tx<{ client_id: string; offers_opt_out: boolean; recent: number; told: boolean }[]>`
    select r.client_id, cl.offers_opt_out,
      (select count(*)::int from campaign_messages m where m.client_id = r.client_id and m.status = 'sent' and m.created_at > ${now}::timestamptz - interval '7 days') as recent,
      exists (select 1 from campaign_messages m where m.campaign_id = r.campaign_id and m.client_id = r.client_id) as told
    from campaign_recipients r join client_profiles cl on cl.id = r.client_id where r.campaign_id = ${c.id} and r.status = 'active'`;
  for (const r of recips) {
    const launch = !r.told;
    if (!launch && !reminderDay) continue;
    // A new offer is always announced once; only the reminders count against the weekly limit.
    const capped = !launch && r.recent >= s.offer_messages_per_week;
    const status = r.offers_opt_out || capped ? "skipped" : c.require_approval || s.approve_messages ? "pending_approval" : "sent";
    const reason = r.offers_opt_out ? "opted out" : capped ? "weekly limit reached" : launch ? "launch" : null;
    const [m] = await tx<{ id: string }[]>`insert into campaign_messages (campaign_id, client_id, day, status, reason) values (${c.id}, ${r.client_id}, ${day}, ${status}, ${reason})
      on conflict do nothing returning id`;
    if (!m) continue;
    if (status === "sent") { await sendCampaignMessage(tx, c, r.client_id, day, coupon, launch && day > 1); out.sent++; }
    else if (status === "pending_approval") out.queued++;
    else out.skipped++;
  }
  return out;
}

/** Daily: send due campaign messages (launches and reminders), end finished campaigns. Idempotent per (campaign, client, day). */
export async function runCampaigns(now = new Date()) {
  const s = await getGrowthSettings();
  const today = istToday(now);
  return withDb(SYSTEM, async (tx) => {
    let sent = 0, skipped = 0, queued = 0, ended = 0;
    const camps = await tx<CampaignRow[]>`
      select id, title, message, channels, duration_days, starts_on::text, reminder_days, require_approval, audience from offer_campaigns where status = 'active' and starts_on <= ${today}`;
    for (const c of camps) {
      const day = daysBetween(c.starts_on, today) + 1;
      if (day > c.duration_days) {
        await tx`update offer_campaigns set status = 'ended' where id = ${c.id}`;
        await tx`update coupons set is_active = false where campaign_id = ${c.id}`;
        await tx`update campaign_recipients set status = 'expired' where campaign_id = ${c.id} and status = 'active'`;
        ended++;
        continue;
      }
      if (!s.enabled) continue;
      // A campaign scheduled for later starts today: remind admins to text it (once; day 1 runs once).
      if (day === 1) {
        const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from campaign_messages where campaign_id = ${c.id}`;
        if (n === 0) await smsReady(tx, null, c.title);
      }
      const r = await processCampaign(tx, c, s, now);
      sent += r.sent; skipped += r.skipped; queued += r.queued;
    }
    if (queued) await notifyAdmins(tx, null, { type: "offer_approval", link: "/admin/growth-engine/campaigns", title: `${queued} offer messages are waiting for your approval` });
    return { sent, skipped, queued, ended };
  });
}

// ---------------------------------------------------------------------------
// Referral offer announcements (portal + phone, optional email)
// ---------------------------------------------------------------------------
/** What a client gets for referring, in one sentence, from the live settings. */
export function referralOfferSummary(s: GrowthSettings, sprint: Sprint | null = null) {
  const [silver, gold, platinum] = s.tiers;
  const friend = s.welcome.enabled ? ` The business you refer gets ${s.welcome.percent}% off their first project (up to ₹${s.welcome.max_discount.toLocaleString("en-IN")}).` : "";
  const extra = sprint ? ` Limited time: refer a business by ${fmtDay(sprint.ends_on)} and earn an extra ${sprint.bonus_percent}% (${silver.percent + sprint.bonus_percent}%, ${gold.percent + sprint.bonus_percent}% or ${platinum.percent + sprint.bonus_percent}%).` : "";
  return `Refer a business and earn ${silver.percent}% of what they pay back as Infinity Credits (${gold.name} ${gold.percent}%, ${platinum.name} ${platinum.percent}%).${extra}${friend}`;
}
const fmtDay = (d: string) => new Date(`${d}T12:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "long", timeZone: "Asia/Kolkata" });

// ---------------------------------------------------------------------------
// Client goal and referral sprint (app_settings 'growth_goal')
// ---------------------------------------------------------------------------
export type Sprint = { enabled: boolean; bonus_percent: number; starts_on: string; ends_on: string };
export type Goal = { target: number; by: string; sprint: Sprint };
const DEFAULT_GOAL: Goal = { target: 32, by: "2027-01-31", sprint: { enabled: false, bonus_percent: 5, starts_on: istToday(), ends_on: "2027-01-31" } };

export async function getGoal(tx?: Tx): Promise<Goal> {
  const load = async (t: Tx) => (await t<{ value: Partial<Goal> }[]>`select value from app_settings where key = 'growth_goal'`)[0]?.value;
  const v = (tx ? await load(tx) : await withDb(SYSTEM, load)) ?? {};
  return { ...DEFAULT_GOAL, ...v, sprint: { ...DEFAULT_GOAL.sprint, ...(v.sprint ?? {}) } };
}

/** The sprint running on this IST date, or null. */
export function activeSprint(g: Goal, day = istToday()): Sprint | null {
  const sp = g.sprint;
  return sp.enabled && sp.bonus_percent > 0 && day >= sp.starts_on && day <= sp.ends_on ? sp : null;
}
/** Bonus % for a referral that came in on this IST date (0 outside a sprint). */
export function sprintBonusFor(g: Goal, leadDay: string) {
  return activeSprint(g, leadDay)?.bonus_percent ?? 0;
}

const announceSchema = z.object({
  title: z.string().trim().min(1).max(120),
  message: z.string().trim().max(1000).optional().default(""),
  audience: z.enum(["clients", "gold_platinum"]).default("clients"),
  email: z.boolean().default(false),
  summary: z.boolean().default(true),     // false: send the message as written, without the credits terms
});

export async function broadcastReferralOffer(tx: Tx, d: z.input<typeof announceSchema>, s: GrowthSettings) {
  const people = await audienceClients(tx, d.audience ?? "clients");
  const body = [d.message, d.summary === false ? "" : referralOfferSummary(s, activeSprint(await getGoal(tx)))].filter(Boolean).join(" ");
  const n = await notifyClients(tx, people.map((p) => p.id), { type: "referral_offer", title: d.title, body, link: "/portal/referrals" });
  if (d.email) await emailReferralOffer(tx, people.map((p) => p.id), d.title, body);
  return n;
}

/** Email a referral offer to these clients. Awaited, so a serverless request can't end before the emails are sent. */
export async function emailReferralOffer(tx: Tx, clientIds: string[], title: string, body: string) {
  if (!clientIds.length) return 0;
  const rows = await tx<{ email: string; owner_name: string }[]>`select email, owner_name from client_profiles where id = any(${clientIds}::uuid[]) and email is not null`;
  await Promise.allSettled(rows.map((cl) => sendEmail({ to: cl.email, subject: title, purpose: "referral_offer",
    text: `Hi ${cl.owner_name.split(" ")[0]},\n\n${body}\n\nShare your referral link: ${appUrl()}/portal/referrals\n\nDon't want offer emails? Turn them off here: ${appUrl()}/portal/offers#preferences\n\n${company().name}` })));
  return rows.length;
}

/** Client ids an offer announcement goes to (portal / email audience). */
export async function referralAudience(tx: Tx, audience = "clients") {
  return (await audienceClients(tx, audience)).map((p) => p.id);
}

/** Admin: tell clients about a referral offer right now. Opted-out, revoked and sample clients are never messaged. */
export async function announceReferralOffer(actor: Actor, input: unknown) {
  assertAdmin(actor);
  const d = parse(announceSchema, input);
  const s = await getGrowthSettings();
  if (!s.enabled) throw new AppError("Turn the growth engine on first.");
  return withDb(actor, async (tx) => {
    const n = await broadcastReferralOffer(tx, d, s);
    await audit(tx, actor, "referral_offer.announced", "settings", "growth_engine", null, { title: d.title, message: d.message, audience: d.audience, clients: n, email: d.email, summary: d.summary });
    await smsReady(tx, actor, d.title);
    return n;
  });
}

/** Referral offer announcements sent so far (newest first), from the audit log. */
export async function listReferralAnnouncements(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, (tx) => tx<{ id: string; created_at: Date; data: { title?: string; clients?: number; audience?: string; auto?: boolean } }[]>`
    select id::text, created_at, data from audit_logs where action = 'referral_offer.announced' order by created_at desc limit 10`);
}

// ---------------------------------------------------------------------------
// Offers by SMS, sent from the admin's own phone (no gateway, no cost)
// ---------------------------------------------------------------------------
export type SmsRecipient = { client_id: string; business_name: string; owner_name: string; phone: string; text: string; sent_at: Date | null };
export type SmsOffer = { key: string; kind: "campaign" | "coupon" | "referral"; title: string; ends_at: Date | null; recipients: SmsRecipient[] };

const SMS_KEY = /^(camp|coupon|ref):[0-9a-z-]{1,40}$/;
const STOP = "Reply STOP to stop offer messages.";

/** Tell every admin (portal + phone) that a new offer is waiting to be texted to clients. */
export async function smsReady(tx: Tx, _actor: Actor | null, title: string) {
  // Includes the admin who created the offer: the reminder is meant to reach their phone.
  await notifyAdmins(tx, null, { type: "offer_sms", link: "/admin/growth-engine/sms", title: `Text “${title.slice(0, 80)}” to your clients`, body: "Open Text offers on your phone and tap Send SMS for each client." });
}

/** Every live offer with the clients who should get it by SMS, the ready-to-send text, and who has been texted already. */
export async function smsOutbox(actor: Actor): Promise<SmsOffer[]> {
  assertAdmin(actor);
  const s = await getGrowthSettings();
  if (!s.enabled) return [];
  return withDb(actor, async (tx) => {
    const firm = company().name;
    const first = (n: string) => n.trim().split(/\s+/)[0] || "there";
    const offers: { key: string; kind: SmsOffer["kind"]; title: string; ends_at: Date | null; ids: string[]; text: (c: { owner_name: string; client_id: string }, link: string | null) => string }[] = [];

    const camps = await tx<{ id: string; title: string; message: string; audience: string }[]>`
      select id, title, message, audience from offer_campaigns where status = 'active' and starts_on <= ${istToday()} order by starts_on desc`;
    for (const c of camps) {
      const cp = await campaignCoupon(tx, c.id);
      if (!cp) continue;
      const redeemed = new Set((await tx<{ client_id: string }[]>`select client_id from campaign_recipients where campaign_id = ${c.id} and status <> 'active'`).map((r) => r.client_id));
      const ids = (await audienceClients(tx, c.audience, true)).map((p) => p.id).filter((id) => !redeemed.has(id));
      offers.push({ key: `camp:${c.id}`, kind: "campaign", title: c.title, ends_at: cp.ends_at, ids,
        text: (r) => `Hi ${first(r.owner_name)}, ${c.title} from ${firm}: ${c.message} ${describeOffer(cp)} ${STOP}` });
    }

    const coupons = await tx<{ id: string; name: string; audience: string; client_id: string | null; code: string; percent: number | null; amount: number | null; max_discount: number | null; min_purchase: number; ends_at: Date | null; service: string | null }[]>`
      select c.id, c.name, c.audience, c.client_id, c.code, c.percent::float, c.amount, c.max_discount, c.min_purchase, c.ends_at, s.name as service
      from coupons c left join service_catalog s on s.id = c.service_id
      where c.is_active and c.campaign_id is null and c.kind <> 'welcome' and c.audience in ('everyone', 'clients', 'single_client')
        and c.starts_at <= now() and (c.ends_at is null or c.ends_at > now()) and (c.max_uses is null or c.max_uses > (select count(*) from coupon_redemptions r where r.coupon_id = c.id))
      order by c.created_at desc limit 20`;
    const everyone = coupons.length ? (await audienceClients(tx, "clients", true)).map((p) => p.id) : [];
    for (const c of coupons) {
      const ids = c.audience === "single_client" ? everyone.filter((id) => id === c.client_id) : everyone;
      const min = c.min_purchase > 0 ? ` On purchases of ₹${c.min_purchase.toLocaleString("en-IN")} or more.` : "";
      offers.push({ key: `coupon:${c.id}`, kind: "coupon", title: c.name, ends_at: c.ends_at, ids,
        text: (r) => `Hi ${first(r.owner_name)}, a new offer from ${firm}: ${c.name}. ${describeOffer(c)}${min} ${STOP}` });
    }

    const refs = await tx<{ id: string; data: { title?: string; message?: string; audience?: string; summary?: boolean; seasonal?: boolean; rewards?: boolean } }[]>`
      select id::text, data from audit_logs where action = 'referral_offer.announced' and created_at > now() - interval '30 days' order by created_at desc limit 5`;
    const sprint = activeSprint(await getGoal(tx));
    const XS = await import("./seasonal"), RR = await import("./referral-rewards");
    const xmasOn = !!XS.activeOffer(await XS.getSeasonal(tx)), rewardsOn = RR.rewardsLive(await RR.getRewards(tx));
    for (const a of refs) {
      if ((a.data.seasonal && !xmasOn) || (a.data.rewards && !rewardsOn)) continue;   // that offer is over: don't text it
      const ids = (await audienceClients(tx, a.data.audience === "gold_platinum" ? "gold_platinum" : "clients", true)).map((p) => p.id);
      const body = [a.data.message, a.data.summary === false ? "" : referralOfferSummary(s, sprint)].filter(Boolean).join(" ");
      const title = a.data.title ?? "Referral offer";
      offers.push({ key: `ref:${a.id}`, kind: "referral", title, ends_at: null, ids,
        text: (r, link) => `Hi ${first(r.owner_name)}, ${title} from ${firm}. ${body}${link ? ` Your personal referral link to share: ${link}` : ""} ${STOP}` });
    }

    const all = [...new Set(offers.flatMap((o) => o.ids))];
    if (!all.length) return offers.map((o) => ({ key: o.key, kind: o.kind, title: o.title, ends_at: o.ends_at, recipients: [] }));
    // Referral texts must carry the client's own link, so anyone without one gets it now.
    const refIds = [...new Set(offers.filter((o) => o.kind === "referral").flatMap((o) => o.ids))];
    const links = await (await import("./referrals")).ensureReferralLinks(tx, refIds, actor.userId);
    const people = (await tx<{ client_id: string; business_name: string; owner_name: string; phone: string; link: string | null }[]>`
      select c.id as client_id, c.business_name, c.owner_name, c.phone,
        (select l.token from referral_links l where l.client_id = c.id and l.status = 'active' and (l.expires_at is null or l.expires_at > now())) as link
      from client_profiles c where c.id = any(${all}::uuid[]) order by c.business_name`).map((p) => ({ ...p, link: p.link ?? links.get(p.client_id) ?? null }));
    const sent = await tx<{ dedupe_key: string; created_at: Date }[]>`select dedupe_key, created_at from follow_up_log where kind = 'offer_sms' and client_id = any(${all}::uuid[])`;
    const sentAt = new Map(sent.map((r) => [r.dedupe_key, r.created_at]));
    return offers.map((o) => {
      const ids = new Set(o.ids);
      const recipients = people.filter((p) => ids.has(p.client_id)).map((p) => ({
        client_id: p.client_id, business_name: p.business_name, owner_name: p.owner_name, phone: p.phone,
        text: o.text(p, p.link ? `${appUrl()}/r/${p.link}` : null), sent_at: sentAt.get(`sms:${o.key}:${p.client_id}`) ?? null,
      }));
      recipients.sort((a, b) => Number(!!a.sent_at) - Number(!!b.sent_at));
      return { key: o.key, kind: o.kind, title: o.title, ends_at: o.ends_at, recipients };
    });
  });
}

/** How many SMS are still to be sent (admin menu badge). */
export async function smsPendingCount(actor: Actor) {
  const out = await smsOutbox(actor);
  return out.reduce((n, o) => n + o.recipients.filter((r) => !r.sent_at).length, 0);
}

/** Record (or undo) that the admin texted this offer to this client. */
export async function markSmsSent(actor: Actor, key: string, clientId: string, sent: boolean) {
  assertAdmin(actor);
  if (!SMS_KEY.test(key) || !isUuid(clientId)) throw notFound();
  const dedupe = `sms:${key}:${clientId}`;
  await withDb(actor, async (tx) => {
    if (sent) await tx`insert into follow_up_log ${tx({ dedupe_key: dedupe, kind: "offer_sms", client_id: clientId, status: "sent", detail: key })} on conflict (dedupe_key) do nothing`;
    else await tx`delete from follow_up_log where dedupe_key = ${dedupe}`;
  });
}

/** The client replied STOP: no more offers by any channel. */
export async function smsOptOut(actor: Actor, clientId: string) {
  assertAdmin(actor);
  if (!isUuid(clientId)) throw notFound();
  await withDb(actor, async (tx) => {
    await tx`update client_profiles set offers_opt_out = true where id = ${clientId}`;
    await tx`update campaign_recipients set status = 'opted_out' where client_id = ${clientId} and status = 'active'`;
    await audit(tx, actor, "client.offers_opted_out", "client", clientId, null, { via: "sms_stop" });
  });
}

/** Admin approves queued campaign messages for a day (sends them now). */
export async function approveCampaignMessages(actor: Actor, campaignId: string) {
  assertAdmin(actor);
  if (!isUuid(campaignId)) throw notFound();
  return withDb(actor, async (tx) => {
    const [c] = await tx<{ id: string; title: string; message: string; channels: string[]; duration_days: number; starts_on: string; status: string }[]>`
      select id, title, message, channels, duration_days, starts_on::text, status from offer_campaigns where id = ${campaignId}`;
    if (!c || c.status !== "active") throw new AppError("This campaign isn't active.");
    const coupon = await campaignCoupon(tx, c.id);
    const due = await tx<{ id: string; client_id: string; day: number; reason: string | null }[]>`
      update campaign_messages m set status = 'sent' from campaign_recipients r
      where m.campaign_id = ${c.id} and m.status = 'pending_approval' and r.campaign_id = m.campaign_id and r.client_id = m.client_id and r.status = 'active'
      returning m.id, m.client_id, m.day, m.reason`;
    for (const m of due) await sendCampaignMessage(tx, c, m.client_id, m.day, coupon, m.reason === "launch" && m.day > 1);
    await audit(tx, actor, "campaign.messages_approved", "offer_campaign", c.id, null, { count: due.length });
    return due.length;
  });
}

export async function listCampaigns(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, (tx) => tx<{ id: string; name: string; audience: string; starts_on: string; duration_days: number; reminder_days: number[]; channels: string[]; title: string;
    message: string; status: string; require_approval: boolean; code: string | null; percent: number | null; amount: number | null; recipients: number; redeemed: number; opted_out: number; sent: number; pending: number }[]>`
    select c.id, c.name, c.audience, c.starts_on::text, c.duration_days, c.reminder_days, c.channels, c.title, c.message, c.status, c.require_approval,
      cp.code, cp.percent::float, cp.amount,
      (select count(*)::int from campaign_recipients r where r.campaign_id = c.id) as recipients,
      (select count(*)::int from campaign_recipients r where r.campaign_id = c.id and r.status = 'redeemed') as redeemed,
      (select count(*)::int from campaign_recipients r where r.campaign_id = c.id and r.status = 'opted_out') as opted_out,
      (select count(*)::int from campaign_messages m where m.campaign_id = c.id and m.status = 'sent') as sent,
      (select count(*)::int from campaign_messages m where m.campaign_id = c.id and m.status = 'pending_approval') as pending
    from offer_campaigns c left join coupons cp on cp.campaign_id = c.id order by c.created_at desc limit 100`);
}

/** Offers shown first when a client signs in: active campaign offers addressed to them and open client offers. */
export async function myOffers(actor: Actor) {
  const clientId = clientOnly(actor);
  const s = await getGrowthSettings();
  return withDb(actor, async (tx) => {
    const [me] = await tx<{ offers_on_login: boolean; offers_opt_out: boolean; growth_tier: TierKey; owner_name: string }[]>`
      select offers_on_login, offers_opt_out, growth_tier, owner_name from client_profiles where id = ${clientId}`;
    const campaigns = await tx<{ id: string; title: string; message: string; starts_on: string; duration_days: number; code: string | null; percent: number | null; amount: number | null; max_discount: number | null; ends_at: Date | null; status: string; service: string | null }[]>`
      select c.id, c.title, c.message, c.starts_on::text, c.duration_days, cp.code, cp.percent::float, cp.amount, cp.max_discount, cp.ends_at, r.status, s.name as service
      from campaign_recipients r join offer_campaigns c on c.id = r.campaign_id left join coupons cp on cp.id = r.coupon_id left join service_catalog s on s.id = cp.service_id
      where r.client_id = ${clientId} and c.status = 'active' and r.status in ('active', 'redeemed') and c.starts_on <= ${istToday()} order by c.starts_on desc`;
    const open = await tx<{ id: string; name: string; code: string; percent: number | null; amount: number | null; max_discount: number | null; ends_at: Date | null; service: string | null }[]>`
      select c.id, c.name, c.code, c.percent::float, c.amount, c.max_discount, c.ends_at, s.name as service from coupons c left join service_catalog s on s.id = c.service_id
      where c.is_active and c.campaign_id is null and c.kind <> 'welcome' and (c.audience in ('everyone', 'clients') or c.client_id = ${clientId})
        and c.starts_at <= now() and (c.ends_at is null or c.ends_at > now()) order by c.ends_at nulls last limit 12`;
    const balance = await balanceTx(tx, clientId, s.follow_ups.expiring_credits_days);
    const tier = s.tiers.find((t) => t.key === me.growth_tier) ?? s.tiers[0];
    return { enabled: s.enabled, me, tier, campaigns, open, balance };
  });
}

const OFFER_TYPES = ["offer", "referral_offer"];
const MESSAGE_TYPES = ["offer", "referral_offer", "credits_pending", "credits_approved", "credits_redeem", "credits_unused", "credits_expiring", "tier_up", "referral_update", "referral_success", "reward_eligible"];

/** Offer & rewards inbox: the client's own growth notifications (newest first). */
export async function myOfferMessages(actor: Actor, limit = 40) {
  clientOnly(actor);
  return withDb(actor, (tx) => tx<{ id: string; type: string; title: string; body: string | null; link: string | null; read_at: Date | null; created_at: Date }[]>`
    select id, type, title, body, link, read_at, created_at from notifications where user_id = ${actor.userId} and type = any(${MESSAGE_TYPES}::text[])
    order by created_at desc limit ${limit}`);
}

/** The client has seen their offers: clear the "new offer" badge and banner. */
export async function markOffersSeen(actor: Actor, only?: "referral_offer") {
  clientOnly(actor);
  const types = only ? [only] : OFFER_TYPES;
  await withDb(actor, (tx) => tx`update notifications set read_at = now() where user_id = ${actor.userId} and read_at is null and type = any(${types}::text[])`);
}

/** Unread offer and referral-offer notifications, for the portal's badge and banner. */
export async function unreadOffers(actor: Actor) {
  if (actor.role !== "client") return { count: 0, latest: null };
  const rows = await withDb(actor, (tx) => tx<{ id: string; type: string; title: string; body: string | null; link: string | null; n: number }[]>`
    select id, type, title, body, link, count(*) over ()::int as n from notifications
    where user_id = ${actor.userId} and read_at is null and type = any(${OFFER_TYPES}::text[]) order by created_at desc limit 1`);
  return { count: rows[0]?.n ?? 0, latest: rows[0] ? { id: rows[0].id, type: rows[0].type, title: rows[0].title, body: rows[0].body, link: rows[0].link ?? "/portal/offers" } : null };
}

/** True when a signing-in client should land on the offers page first. */
export async function showOffersOnLogin(userId: string) {
  const s = await getGrowthSettings();
  if (!s.enabled || !isUuid(userId)) return false;
  const [r] = await withDb(SYSTEM, (tx) => tx<{ show: boolean }[]>`
    select c.offers_on_login and (
      exists (select 1 from campaign_recipients r join offer_campaigns o on o.id = r.campaign_id where r.client_id = c.id and r.status = 'active' and o.status = 'active' and o.starts_on <= ${istToday()})
      or exists (select 1 from credit_ledger l where l.client_id = c.id and ((l.kind in ('earn', 'adjust') and l.status = 'approved' and l.remaining > 0 and l.expires_at > now()) or (l.kind = 'earn' and l.status = 'pending')))
      or exists (select 1 from coupons k where k.is_active and k.campaign_id is null and k.kind <> 'welcome' and (k.audience in ('everyone', 'clients') or k.client_id = c.id) and k.starts_at <= now() and (k.ends_at is null or k.ends_at > now()))
    ) as show
    from users u join client_profiles c on c.id = u.client_id where u.id = ${userId} and u.role = 'client'`);
  return !!r?.show;
}

// ---------------------------------------------------------------------------
// Follow-ups (consented, deduplicated, limited)
// ---------------------------------------------------------------------------
async function once(tx: Tx, key: string, row: { kind: string; client_id?: string | null; lead_id?: string | null; status: string; detail?: string | null }) {
  const [r] = await tx<{ id: string }[]>`insert into follow_up_log ${tx({ dedupe_key: key, kind: row.kind, client_id: row.client_id ?? null, lead_id: row.lead_id ?? null, status: row.status, detail: row.detail ?? null })}
    on conflict (dedupe_key) do nothing returning id`;
  return !!r;
}

export async function runFollowUps(now = new Date()) {
  const s = await getGrowthSettings();
  if (!s.enabled) return { skipped: "disabled" };
  const f = s.follow_ups;
  const out = { quotes: 0, unusedCredits: 0, expiringCredits: 0, welcomeExpiring: 0, noDemo: 0 };
  const emails: { to: string; subject: string; text: string }[] = [];
  await withDb(SYSTEM, async (tx) => {
    // Quote sent but not answered → one gentle portal/push reminder to the client per proposal version.
    const quotes = await tx<{ id: string; client_id: string; proposal_id: string; title: string }[]>`
      select v.id, v.client_id, v.proposal_id, pr.title from proposal_versions v join proposals pr on pr.id = v.proposal_id
      where v.status in ('sent', 'viewed') and v.sent_at < ${now}::timestamptz - make_interval(days => ${f.quote_unanswered_days}::int) and v.valid_until >= ${istToday(now)}`;
    for (const q of quotes) {
      if (!(await once(tx, `quote:${q.id}`, { kind: "quote_unanswered", client_id: q.client_id, status: "sent" }))) continue;
      await notifyClientUsers(tx, null, q.client_id, { type: "proposal_reminder", link: `/portal/proposals/${q.proposal_id}`, title: `Your proposal “${q.title}” is waiting for you`, body: "Reply with any questions — we're happy to adjust it." });
      out.quotes++;
    }
    // Approved credits unused for a while → monthly nudge.
    const unused = await tx<{ client_id: string; available: number }[]>`
      select c.client_id, sum(c.remaining)::int as available from credit_ledger c
      where c.kind in ('earn', 'adjust') and c.status = 'approved' and c.remaining > 0 and c.expires_at > ${now} and c.approved_at < ${now}::timestamptz - make_interval(days => ${f.unused_credits_days}::int)
        and not exists (select 1 from credit_redemptions r where r.client_id = c.client_id and r.created_at > ${now}::timestamptz - make_interval(days => ${f.unused_credits_days}::int))
      group by c.client_id`;
    for (const u of unused) {
      if (!(await once(tx, `unused:${u.client_id}:${istToday(now).slice(0, 7)}`, { kind: "unused_credits", client_id: u.client_id, status: "sent" }))) continue;
      await notifyClientUsers(tx, null, u.client_id, { type: "credits_unused", link: "/portal/wallet", title: `You have ${u.available.toLocaleString("en-IN")} Infinity Credits to use`, body: "Put them towards optimisation, maintenance, SEO or an upgrade." });
      out.unusedCredits++;
    }
    // Credits expiring soon → one reminder per earn row.
    const expiring = await tx<{ id: string; client_id: string; remaining: number; expires_at: Date }[]>`
      select id, client_id, remaining, expires_at from credit_ledger where kind in ('earn', 'adjust') and status = 'approved' and remaining > 0
        and expires_at > ${now} and expires_at <= ${now}::timestamptz + make_interval(days => ${f.expiring_credits_days}::int)`;
    for (const e of expiring) {
      if (!(await once(tx, `expiring:${e.id}`, { kind: "expiring_credits", client_id: e.client_id, status: "sent" }))) continue;
      await notifyClientUsers(tx, null, e.client_id, { type: "credits_expiring", link: "/portal/wallet", title: `${e.remaining.toLocaleString("en-IN")} credits expire on ${new Date(e.expires_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}`, body: "Use them before they expire." });
      out.expiringCredits++;
    }
    // Welcome offer about to expire → one email to the prospect, who submitted the enquiry and agreed to be contacted.
    const welcome = await tx<{ id: string; code: string; ends_at: Date; lead_id: string; email: string | null; contact_name: string | null }[]>`
      select c.id, c.code, c.ends_at, c.lead_id, l.email, l.contact_name from coupons c join leads l on l.id = c.lead_id
      where c.kind = 'welcome' and c.is_active and c.ends_at > ${now} and c.ends_at <= ${now}::timestamptz + make_interval(days => ${f.coupon_expiring_days}::int)
        and l.contact_consent_at is not null and l.stage not in ('won', 'lost', 'disqualified')
        and not exists (select 1 from coupon_redemptions r where r.coupon_id = c.id)`;
    for (const w of welcome) {
      if (!w.email || !(await once(tx, `welcome-expiring:${w.id}`, { kind: "welcome_expiring", lead_id: w.lead_id, status: "sent" }))) continue;
      emails.push({ to: w.email, subject: `Your welcome offer ends soon`, text: `Hi ${(w.contact_name ?? "there").split(" ")[0]},\n\nA quick reminder: your welcome offer (${s.welcome.percent}% off your first project, up to ₹${s.welcome.max_discount.toLocaleString("en-IN")}) ends on ${new Date(w.ends_at).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}. Your code: ${w.code}\n\nReply to this email if you'd like to talk.\n\n${company().name}` });
      out.welcomeExpiring++;
    }
    // Qualified referral with no demo booked → task for the team (never an automatic message to the prospect).
    const noDemo = await tx<{ id: string }[]>`
      select l.id from leads l join referral_attributions a on a.lead_id = l.id
      where l.stage in ('enquiry_submitted', 'qualified') and l.created_at < ${now}::timestamptz - make_interval(days => ${f.no_demo_days}::int)
        and not exists (select 1 from discovery_calls d where d.lead_id = l.id)`;
    for (const l of noDemo) if (await once(tx, `no-demo:${l.id}`, { kind: "no_demo", lead_id: l.id, status: "sent", detail: "task" })) out.noDemo++;
    if (out.noDemo) await notifyAdmins(tx, null, { type: "follow_up", link: "/admin/referrals/leads", title: `${out.noDemo} referred leads haven't booked a demo yet` });
  });
  for (const e of emails) await sendEmail({ ...e, purpose: "growth_follow_up" }).catch(() => undefined);
  return out;
}

// ---------------------------------------------------------------------------
// Web push
// ---------------------------------------------------------------------------
export const pushConfigured = () => !!(process.env.VAPID_PUBLIC_KEY && process.env.VAPID_PRIVATE_KEY);
export const vapidPublicKey = () => process.env.VAPID_PUBLIC_KEY ?? null;

const subSchema = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith("https://"), "must be https"),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }),
});

export async function savePushSubscription(actor: Actor, input: unknown, userAgent?: string | null) {
  const d = parse(subSchema, input);
  await withDb(actor, (tx) => asSystem(tx, actor, async () => {
    const [{ n }] = await tx<{ n: number }[]>`select count(*)::int as n from push_subscriptions where user_id = ${actor.userId}`;
    if (n >= 10) await tx`delete from push_subscriptions where id in (select id from push_subscriptions where user_id = ${actor.userId} order by coalesce(last_used_at, created_at) limit ${n - 9})`;
    await tx`insert into push_subscriptions ${tx({ user_id: actor.userId, endpoint: d.endpoint, p256dh: d.keys.p256dh, auth: d.keys.auth, user_agent: (userAgent ?? "").slice(0, 300) || null })}
      on conflict (endpoint) do update set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth, failures = 0`;
  }));
}

export async function removePushSubscription(actor: Actor, endpoint: string) {
  await withDb(actor, (tx) => asSystem(tx, actor, () => tx`delete from push_subscriptions where user_id = ${actor.userId} and endpoint = ${String(endpoint).slice(0, 1000)}`));
}

export async function pushStatus(actor: Actor) {
  const [r] = await withDb(actor, (tx) => tx<{ n: number }[]>`select count(*)::int as n from push_subscriptions where user_id = ${actor.userId}`);
  return { configured: pushConfigured(), publicKey: vapidPublicKey(), devices: r.n };
}

export async function sendTestPush(actor: Actor) {
  await withDb(SYSTEM, (tx) => tx`insert into notifications (user_id, type, title, body, link, push_state)
    values (${actor.userId}, 'test', 'Test notification', 'Notifications are working on this device.', ${actor.role === "admin" ? "/admin" : "/portal"}, 'pending')`);
}

/** Send pending notifications as web push. Safe to call often; each notification is attempted once. */
export async function flushPush(limit = 200) {
  const rows = await withDb(SYSTEM, (tx) => tx<{ id: string; user_id: string; title: string; body: string | null; link: string | null; allowed: boolean }[]>`
    update notifications n set push_state = 'skipped'
    where n.id in (select id from notifications where push_state = 'pending' order by created_at limit ${limit} for update skip locked)
    returning n.id, n.user_id, n.title, n.body, n.link,
      coalesce((select cp.notify_push from users u join client_profiles cp on cp.id = u.client_id where u.id = n.user_id), true) as allowed`);
  if (!rows.length || !pushConfigured()) return { sent: 0, attempted: rows.length };
  const webpush = (await import("web-push")).default;
  webpush.setVapidDetails(process.env.VAPID_SUBJECT || `mailto:${process.env.SMTP_FROM?.match(/[^<\s]+@[^>\s]+/)?.[0] ?? "admin@example.com"}`, process.env.VAPID_PUBLIC_KEY!, process.env.VAPID_PRIVATE_KEY!);
  const userIds = [...new Set(rows.filter((r) => r.allowed).map((r) => r.user_id))];
  if (!userIds.length) return { sent: 0, attempted: rows.length };
  const subs = await withDb(SYSTEM, (tx) => tx<{ id: string; user_id: string; endpoint: string; p256dh: string; auth: string }[]>`
    select id, user_id, endpoint, p256dh, auth from push_subscriptions where user_id = any(${userIds}::uuid[])`);
  let sent = 0;
  const gone: string[] = [], failed: string[] = [], ok: string[] = [], delivered: string[] = [];
  for (const r of rows) {
    if (!r.allowed) continue;
    const payload = JSON.stringify({ title: r.title, body: r.body ?? "", url: r.link && r.link.startsWith("/") ? r.link : "/", tag: r.id });
    let any = false;
    for (const s of subs.filter((x) => x.user_id === r.user_id)) {
      try {
        await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 86400, urgency: "normal" });
        any = true; ok.push(s.id);
      } catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        (code === 404 || code === 410 ? gone : failed).push(s.id);
      }
    }
    if (any) { sent++; delivered.push(r.id); }
  }
  await withDb(SYSTEM, async (tx) => {
    if (delivered.length) await tx`update notifications set push_state = 'sent' where id = any(${delivered}::uuid[])`;
    if (gone.length) await tx`delete from push_subscriptions where id = any(${gone}::uuid[])`;
    if (failed.length) {
      await tx`update push_subscriptions set failures = failures + 1 where id = any(${failed}::uuid[])`;
      await tx`delete from push_subscriptions where failures >= 5`;
    }
    if (ok.length) await tx`update push_subscriptions set last_used_at = now(), failures = 0 where id = any(${[...new Set(ok)]}::uuid[])`;
  });
  return { sent, attempted: rows.length };
}

// ---------------------------------------------------------------------------
// Admin: Growth Command Centre
// ---------------------------------------------------------------------------
export async function commandCentre(actor: Actor) {
  assertAdmin(actor);
  const s = await getGrowthSettings();
  return withDb(actor, async (tx) => {
    const [k] = await tx<{ available: number; pending: number; held: number; redeemed: number; expired: number; clients: number; partners: number; leads30: number; converted30: number; referral_revenue: number; coupon_discount: number; coupon_uses: number; push_devices: number }[]>`
      select
        coalesce((select sum(remaining) from credit_ledger where kind in ('earn', 'adjust') and status = 'approved' and expires_at > now()), 0)::int as available,
        coalesce((select sum(amount) from credit_ledger where kind = 'earn' and status = 'pending'), 0)::int as pending,
        coalesce((select -sum(amount) from credit_ledger where kind = 'redeem' and status = 'held'), 0)::int as held,
        coalesce((select -sum(amount) from credit_ledger where kind = 'redeem' and status = 'redeemed'), 0)::int as redeemed,
        coalesce((select -sum(amount) from credit_ledger where kind = 'expire'), 0)::int as expired,
        (select count(*)::int from client_profiles where not is_sample) as clients,
        (select count(distinct referrer_client_id)::int from referral_attributions) as partners,
        (select count(*)::int from leads l join referral_attributions a on a.lead_id = l.id where l.created_at > now() - interval '30 days') as leads30,
        (select count(*)::int from leads l join referral_attributions a on a.lead_id = l.id where l.converted_at > now() - interval '30 days') as converted30,
        coalesce((select sum(case when x.status = 'confirmed' then x.amount else -x.amount end) from payments x join projects p on p.id = x.project_id
          where x.status in ('confirmed', 'refunded') and x.method <> 'credits' and exists (select 1 from leads l join referral_attributions a on a.lead_id = l.id where l.client_id = p.client_id)), 0)::float as referral_revenue,
        coalesce((select sum(discount) from coupon_redemptions), 0)::float as coupon_discount,
        (select count(*)::int from coupon_redemptions) as coupon_uses,
        (select count(*)::int from push_subscriptions) as push_devices`;
    const tiers = await tx<{ growth_tier: string; n: number }[]>`select growth_tier, count(*)::int as n from client_profiles where not is_sample group by 1`;
    const funnel = await tx<{ stage: string; converted: boolean; n: number }[]>`
      select l.stage, l.converted_at is not null as converted, count(*)::int as n from leads l join referral_attributions a on a.lead_id = l.id group by 1, 2`;
    const pipeline = PIPELINE.map((name, i) => ({ name, n: 0, i }));
    for (const f of funnel) { const idx = pipelineIndex({ stage: f.stage, converted_at: f.converted ? new Date() : null }); if (idx >= 0) for (let j = 0; j <= idx; j++) pipeline[j].n += f.n; }
    const [{ rewarded }] = await tx<{ rewarded: number }[]>`select count(distinct lead_id)::int as rewarded from credit_ledger where kind = 'earn' and status = 'approved'`;
    pipeline[7].n = rewarded;
    const redemptions = await tx<{ id: string; client_id: string; business_name: string; requested: number; note: string | null; service_name: string | null; created_at: Date; available: number }[]>`
      select r.id, r.client_id, c.business_name, r.requested, r.note, s.name as service_name, r.created_at, 0 as available
      from credit_redemptions r join client_profiles c on c.id = r.client_id left join service_catalog s on s.id = r.service_id
      where r.status = 'requested' order by r.created_at`;
    const invoices = redemptions.length ? await tx<{ id: string; client_id: string; number: string; amount: number; status: string; project_name: string }[]>`
      select i.id, p.client_id, i.number, i.amount::float, i.status, p.name as project_name from invoices i join projects p on p.id = i.project_id
      where i.status in ('issued', 'partially_paid') and p.client_id = any(${[...new Set(redemptions.map((r) => r.client_id))]}::uuid[]) order by i.created_at desc` : [];
    const suspicious = await tx<{ id: string; business_name: string; flags: string[]; referrer: string | null; created_at: Date }[]>`
      select l.id, l.business_name, l.flags, c.business_name as referrer, l.created_at from leads l
      left join referral_attributions a on a.lead_id = l.id left join client_profiles c on c.id = a.referrer_client_id
      where l.source = 'client_referral' and cardinality(l.flags) > 0 order by l.created_at desc limit 20`;
    const reversed = await tx<{ id: string; business_name: string; amount: number; note: string | null; updated_at: Date }[]>`
      select e.id, c.business_name, e.amount, e.note, e.updated_at from credit_ledger e join client_profiles c on c.id = e.client_id
      where e.kind = 'earn' and e.status = 'reversed' order by e.updated_at desc limit 10`;
    const top = await tx<{ id: string; business_name: string; growth_tier: string; referrals: number; converted: number; credits: number }[]>`
      select c.id, c.business_name, c.growth_tier, count(a.id)::int as referrals, count(l.converted_at)::int as converted,
        coalesce((select sum(e.amount) from credit_ledger e where e.client_id = c.id and e.kind = 'earn' and e.status <> 'reversed'), 0)::int as credits
      from client_profiles c join referral_attributions a on a.referrer_client_id = c.id join leads l on l.id = a.lead_id
      group by c.id order by converted desc, referrals desc limit 8`;
    const recent = await tx<{ id: string; business_name: string; kind: string; status: string; amount: number; note: string | null; created_at: Date }[]>`
      select e.id, c.business_name, e.kind, e.status, e.amount, e.note, e.created_at from credit_ledger e join client_profiles c on c.id = e.client_id
      where e.kind <> 'redeem' or e.status = 'redeemed' order by e.created_at desc limit 15`;
    const months = await tx<{ month: string; revenue: number; earned: number; redeemed: number }[]>`
      with m as (select d::date as start, (d + interval '1 month')::date as stop from generate_series(date_trunc('month', now() at time zone 'Asia/Kolkata') - interval '5 months', date_trunc('month', now() at time zone 'Asia/Kolkata'), interval '1 month') d)
      select to_char(m.start, 'YYYY-MM') as month,
        coalesce((select sum(case when x.status = 'confirmed' then x.amount else -x.amount end) from payments x join projects p on p.id = x.project_id
          where x.status in ('confirmed', 'refunded') and x.method <> 'credits' and coalesce(x.paid_on, x.created_at::date) >= m.start and coalesce(x.paid_on, x.created_at::date) < m.stop
          and exists (select 1 from leads l join referral_attributions a on a.lead_id = l.id where l.client_id = p.client_id)), 0)::float as revenue,
        coalesce((select sum(amount) from credit_ledger where kind = 'earn' and status <> 'reversed' and created_at >= m.start and created_at < m.stop), 0)::int as earned,
        coalesce((select -sum(amount) from credit_ledger where kind = 'redeem' and status = 'redeemed' and created_at >= m.start and created_at < m.stop), 0)::int as redeemed
      from m order by m.start`;
    return { settings: s, kpis: k, tiers, pipeline, months, redemptions, invoices, suspicious, reversed, top, recent, pushConfigured: pushConfigured() };
  });
}

/** Draft invoices an offer code can still be applied to. */
export async function draftInvoices(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, (tx) => tx<{ id: string; number: string; title: string; amount: number; business_name: string }[]>`
    select i.id, i.number, i.title, i.amount::float, c.business_name from invoices i join projects p on p.id = i.project_id join client_profiles c on c.id = p.client_id
    where i.status = 'draft' and not exists (select 1 from coupon_redemptions r where r.invoice_id = i.id) order by i.created_at desc limit 100`);
}

/** Client list for admin forms (single-client coupons, adjustments). */
export async function clientOptions(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, (tx) => tx<{ id: string; business_name: string; growth_tier: string }[]>`select id, business_name, growth_tier from client_profiles where not is_sample order by business_name`);
}

/** Daily growth job (called from the maintenance cron). */
export async function runGrowthJob(now = new Date()) {
  const out: Record<string, unknown> = {};
  const step = async (name: string, fn: () => Promise<unknown>) => { try { out[name] = await fn(); } catch (e) { console.error(`[growth ${name}]`, e); out[name] = "failed"; } };
  await step("approved", () => approveDueCredits(now));
  await step("expired", () => expireCredits(now));
  await step("tiers", () => recomputeTiers());
  await step("campaigns", () => runCampaigns(now));
  await step("followUps", () => runFollowUps(now));
  await step("seasonalOffer", async () => (await import("./seasonal")).announceSeasonalIfDue());
  await step("push", () => flushPush(1000));
  return out;
}
