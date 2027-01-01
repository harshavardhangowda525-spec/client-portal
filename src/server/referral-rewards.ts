import { z } from "zod";
import { withDb, SYSTEM, assertAdmin, audit, asSystem, isUuid, type Actor, type Tx } from "./core";
import { parse } from "./validate";
import { notifyAdmins } from "./notify";
import { acceptedProposalForProject } from "./proposals";
import { AppError } from "@/lib/errors";
import { istToday, istDate } from "@/lib/dates";
import { giftName, monthsText, rupees, type RewardTier } from "@/lib/rewards";

/**
 * The referral offer. A client who refers a business gets a gift that grows with the value of that business's project:
 * it unlocks once the project is paid in full. On top of it:
 *   friend     the referred business gets 1 free upgrade as soon as its first payment is confirmed
 *   milestone  MILESTONE.count referrals paid in full within a year earn MILESTONE.months months of maintenance
 * "First 5 new clients" (EARLY) is only shown; the admin gives it by hand.
 * Gifts live in `referral_gifts`; clients claim them with useGift() in ./seasonal.
 */
export type RewardSettings = { enabled: boolean; starts_on: string; ends_on: string; claim_months: number; early_on: boolean; from: number[]; months: number[] };
const DEFAULT: RewardSettings = { enabled: false, starts_on: "2027-01-01", ends_on: "2027-03-31", claim_months: 6, early_on: false, from: [10_000, 20_000, 40_000, 100_000], months: [0, 1, 2, 3] };
export const MILESTONE = { count: 3, months: 6 };
export const EARLY = { until: "2027-01-10", count: 5, months: 2 };
const GIFTS = [["t1", "upgrades", 1], ["t2", "upgrades", 2], ["t3", "redesign", 1], ["t4", "new_website", 1]] as const;
const BLOCKING_FLAGS = ["self_referral", "existing_client", "suspicious", "duplicate"];

export async function getRewards(tx?: Tx): Promise<RewardSettings> {
  const load = async (t: Tx) => (await t<{ value: Partial<RewardSettings> }[]>`select value from app_settings where key = 'referral_rewards'`)[0]?.value;
  return { ...DEFAULT, ...((tx ? await load(tx) : await withDb(SYSTEM, load)) ?? {}) };
}
export const rewardTiers = (s: RewardSettings): RewardTier[] => GIFTS.map(([key, kind, quantity], i) => ({ key, kind, quantity, from: s.from[i], months: s.months[i] }));
export const tierFor = (s: RewardSettings, value: number) => rewardTiers(s).filter((t) => value >= t.from).pop() ?? null;
const inWindow = (s: RewardSettings, day: string) => day >= s.starts_on && day <= s.ends_on;
export const rewardsLive = (s: RewardSettings, day = istToday()) => s.enabled && inWindow(s, day);
const longDay = (d: string | Date) => new Date(typeof d === "string" ? `${d}T12:00:00+05:30` : d).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

/** The offer in plain words for notifications, emails and texts. */
export function rewardsMessage(s: RewardSettings) {
  const list = rewardTiers(s).map((t) => `${rupees(t.from)}+: ${giftName(t.kind, t.quantity).toLowerCase()}${t.months ? ` + ${monthsText(t.months)}` : ""}`).join("; ");
  return `Refer a business by ${longDay(s.ends_on)} and get a gift for your own website. The bigger their project, the bigger your gift. ${list}. Your gift unlocks once they have paid in full.`;
}

// ---------------------------------------------------------------------------
// Unlocking gifts
// ---------------------------------------------------------------------------
type Paid = { value: number; paymentId: string; on: string };

/**
 * The most valuable project this client has paid for in full, or null. With an accepted proposal the whole proposal
 * total must be paid; without one, the project must be finished and every invoice settled.
 */
async function paidInFull(tx: Tx, clientId: string): Promise<Paid | null> {
  const projects = await tx<{ id: string; status: string; paid: number; invoiced: number; open: number; last_id: string | null; last_on: string | null }[]>`
    select p.id, p.status,
      coalesce((select sum(x.amount) from payments x where x.project_id = p.id and x.status = 'confirmed' and (x.source = 'manual' or x.verified_at is not null)), 0)::float as paid,
      coalesce((select sum(i.amount) from invoices i where i.project_id = p.id and i.status not in ('draft', 'void')), 0)::float as invoiced,
      (select count(*) from invoices i where i.project_id = p.id and i.status in ('issued', 'partially_paid'))::int as open,
      l.id as last_id, l.day as last_on
    from projects p left join lateral (select x.id, to_char(coalesce(x.paid_on, (x.created_at at time zone 'Asia/Kolkata')::date), 'YYYY-MM-DD') as day from payments x
      where x.project_id = p.id and x.status = 'confirmed' order by coalesce(x.paid_on, x.created_at::date) desc, x.created_at desc limit 1) l on true
    where p.client_id = ${clientId} and p.status not in ('cancelled', 'declined')`;
  let best: Paid | null = null;
  for (const p of projects) {
    if (!p.last_id || !p.last_on || p.open > 0) continue;
    const accepted = await acceptedProposalForProject(tx, p.id);
    if (!accepted && p.status !== "completed") continue;
    const value = accepted ? Number(accepted.total) : p.invoiced;
    if (value > 0 && p.paid + 0.005 >= value && (!best || value > best.value)) best = { value, paymentId: p.last_id, on: p.last_on };
  }
  return best;
}

export async function onPaymentForRewards(paymentId: string) {
  if (!isUuid(paymentId)) return;
  const [x] = await withDb(SYSTEM, (tx) => tx<{ client_id: string }[]>`select p.client_id from payments x join projects p on p.id = x.project_id where x.id = ${paymentId}`);
  if (x) await syncRewards(x.client_id);
}
export async function onProjectForRewards(projectId: string) {
  const [x] = await withDb(SYSTEM, (tx) => tx<{ client_id: string }[]>`select client_id from projects where id = ${projectId}`);
  if (x) await syncRewards(x.client_id);
}

/** Bring the gifts that depend on this (referred) client's payments up to date. Safe to run any number of times. */
export async function syncRewards(clientId: string) {
  const s = await getRewards();
  if (!s.enabled) return;
  await withDb(SYSTEM, async (tx) => {
    const [a] = await tx<{ lead_id: string; referrer: string; flags: string[]; business_name: string; created_at: Date; revoked: boolean }[]>`
      select a.lead_id, a.referrer_client_id as referrer, l.flags, l.business_name, l.created_at, c.portal_access_revoked_at is not null as revoked
      from referral_attributions a join leads l on l.id = a.lead_id join client_profiles c on c.id = a.referrer_client_id
      where l.client_id = ${clientId} and l.stage not in ('lost', 'disqualified') order by l.created_at limit 1`;
    if (!a || a.referrer === clientId || a.flags.some((f) => BLOCKING_FLAGS.includes(f)) || istDate(a.created_at) < s.starts_on) return;
    const during = inWindow(s, istDate(a.created_at));   // referrals after the end date only count towards the yearly milestone
    // One referrer at a time: two payments arriving together must not both count as the third referral.
    await tx`select pg_advisory_xact_lock(hashtext(${`rewards:${a.referrer}`}))`;
    const base = { lead: a.lead_id, business: a.business_name, claimMonths: s.claim_months };

    const [first] = await tx<{ id: string }[]>`select x.id from payments x join projects p on p.id = x.project_id where p.client_id = ${clientId} and x.status = 'confirmed'
      and x.method <> 'credits' and (x.source = 'manual' or x.verified_at is not null) order by x.created_at limit 1`;
    if (during) await setGiftState(tx, { ...base, reason: "friend", holder: clientId, friend: clientId, title: "Welcome gift", tier: "extra", kind: "upgrades", quantity: 1, months: 0 }, first?.id ?? null);

    if (a.revoked) return;
    const paid = await paidInFull(tx, clientId);
    const t = paid && tierFor(s, paid.value);
    if (during) await setGiftState(tx, { ...base, reason: "referral", holder: a.referrer, friend: clientId, title: "Referral gift", tier: t?.key ?? "t1", kind: t?.kind ?? "upgrades", quantity: t?.quantity ?? 1, months: t?.months ?? 0 }, t ? paid.paymentId : null);

    // Milestone: referrals of this referrer paid in full in the year the offer started.
    const year = s.starts_on.slice(0, 4);
    const friends = await tx<{ client_id: string; lead_id: string }[]>`
      select distinct on (l.client_id) l.client_id, l.id as lead_id from referral_attributions r join leads l on l.id = r.lead_id
      where r.referrer_client_id = ${a.referrer} and l.client_id is not null and l.client_id <> ${a.referrer} and l.stage not in ('lost', 'disqualified')
        and not (l.flags && ${BLOCKING_FLAGS}::text[]) and (l.created_at at time zone 'Asia/Kolkata')::date >= ${s.starts_on}::date order by l.client_id, l.created_at`;
    let done = 0;
    for (const f of friends) if ((await paidInFull(tx, f.client_id))?.on.startsWith(year)) done++;
    const title = `${MILESTONE.count} referrals in ${year}`;
    const [had] = await tx<{ lead_id: string }[]>`select lead_id from referral_gifts where referrer_client_id = ${a.referrer} and reason = 'milestone' and offer_title = ${title}`;
    if (done >= MILESTONE.count || had)
      await setGiftState(tx, { ...base, lead: had?.lead_id ?? a.lead_id, reason: "milestone", holder: a.referrer, friend: null, title, tier: "extra", kind: "maintenance_months", quantity: MILESTONE.months, months: 0 },
        done >= MILESTONE.count ? (paid?.paymentId ?? first?.id ?? null) : null, done >= MILESTONE.count);
  });
}

type Wanted = { lead: string; business: string; claimMonths: number; reason: "referral" | "friend" | "milestone"; holder: string; friend: string | null; title: string; tier: string; kind: string; quantity: number; months: number };

/** Earned: create the gift (or bring it back after a refund). Not earned any more: withdraw it if it hasn't been used. */
async function setGiftState(tx: Tx, w: Wanted, paymentId: string | null, earned = !!paymentId) {
  if (!earned) {
    const gone = await tx<{ id: string }[]>`update referral_gifts set status = 'cancelled', auto_cancelled = true
      where lead_id = ${w.lead} and reason = ${w.reason} and tier in ('t1', 't2', 't3', 't4', 'extra') and status = 'available' and used = 0 returning id`;
    for (const g of gone) await audit(tx, null, "referral_gift.withdrawn", "referral_gift", g.id, null, { reason: w.reason, lead: w.lead });
    return;
  }
  const expires = new Date(); expires.setMonth(expires.getMonth() + w.claimMonths);
  const [g] = await tx<{ id: string }[]>`
    insert into referral_gifts ${tx({ referrer_client_id: w.holder, lead_id: w.lead, referred_client_id: w.friend, payment_id: paymentId, offer_title: w.title, reason: w.reason,
      tier: w.tier, kind: w.kind, quantity: w.quantity, extra_months: w.months, expires_at: expires })}
    on conflict (lead_id, reason) do update set status = 'available', auto_cancelled = false, payment_id = excluded.payment_id, tier = excluded.tier, kind = excluded.kind,
      quantity = excluded.quantity, extra_months = excluded.extra_months, expires_at = excluded.expires_at where referral_gifts.auto_cancelled
    returning id`;
  if (!g) return;
  const what = giftName(w.kind, w.quantity) + (w.months ? ` + ${monthsText(w.months)}` : "");
  const by = `Claim it in your portal before ${longDay(expires)}.`;
  const body = w.reason === "friend" ? `Welcome! Because a client of ours recommended us to you, you get a free upgrade with your project. ${by}`
    : w.reason === "milestone" ? `Thank you for sending us ${MILESTONE.count} clients this year! ${by}` : `Thank you for your referral! ${by}`;
  const { notifyClients } = await import("./growth-engine");
  await notifyClients(tx, [w.holder], { type: "referral_offer", link: "/portal/offers", title: `You unlocked a gift: ${what}`, body });
  await notifyAdmins(tx, null, { type: "referral_gift", title: `Gift unlocked: ${what}`, link: "/admin/growth-engine/inbound#gifts",
    body: w.reason === "friend" ? `${w.business} made its first payment and gets its welcome gift.` : w.reason === "milestone" ? `${MILESTONE.count} of this client's referrals have paid in full.` : `${w.business} paid in full; the client who referred them gets the gift.` });
  await audit(tx, null, "referral_gift.unlocked", "referral_gift", g.id, null, { reason: w.reason, tier: w.tier, kind: w.kind, quantity: w.quantity, months: w.months, lead: w.lead });
}

// ---------------------------------------------------------------------------
// Client pages
// ---------------------------------------------------------------------------
export const REFERRAL_STEPS = ["Introduced", "Talking", "Started", "Paid in full", "Gift unlocked"] as const;

/** For client pages: the running offer and the client's own referral link (created if needed), or null. */
export async function clientRewards(actor: Actor) {
  if (actor.role !== "client" || !actor.clientId) return null;
  const s = await getRewards();
  if (!rewardsLive(s)) return null;
  let link: string | null = null;
  try {
    const { getOrCreateLink, linkUrl } = await import("./referrals");
    const l = await getOrCreateLink(actor);
    if (l.status === "active" && (!l.expires_at || new Date(l.expires_at) > new Date())) link = linkUrl(l.token);
  } catch { /* no link (access revoked or read-only view): the offer still shows */ }
  return { tiers: rewardTiers(s), endsOn: longDay(s.ends_on), link, early: s.early_on && istToday() <= EARLY.until };
}

/** The client's referrals and how far each one is. Only progress: never the friend's details (same rule as Growth Partner). */
export async function myReferralSteps(actor: Actor) {
  if (actor.role !== "client" || !actor.clientId) return [];
  return withDb(actor, (tx) => asSystem(tx, actor, async () => {
    const rows = await tx<{ id: string; method: string; business_name: string; stage: string; client_id: string | null; paid: boolean; gift: boolean }[]>`
      select l.id, a.method, l.business_name, l.stage, l.client_id,
        exists (select 1 from payments x join projects p on p.id = x.project_id where p.client_id = l.client_id and x.status = 'confirmed') as paid,
        exists (select 1 from referral_gifts g where g.lead_id = l.id and g.reason = 'referral' and g.status <> 'cancelled') as gift
      from referral_attributions a join leads l on l.id = a.lead_id where a.referrer_client_id = ${actor.clientId!} order by l.created_at desc limit 3`;
    const out: { id: string; name: string; step: number; closed: boolean }[] = [];
    for (const r of rows) {
      const step = r.gift ? 4 : r.paid && r.client_id && (await paidInFull(tx, r.client_id)) ? 3 : r.paid ? 2 : r.stage === "enquiry_submitted" ? 0 : 1;
      out.push({ id: r.id, name: r.method === "introduction" ? r.business_name : "Enquiry via your link", step, closed: ["lost", "disqualified"].includes(r.stage) });
    }
    return out;
  }));
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date");
const schema = z.object({
  enabled: z.boolean(), early_on: z.boolean(), starts_on: isoDay, ends_on: isoDay, claim_months: z.coerce.number().int().min(1).max(24),
  from: z.array(z.coerce.number().int().min(0).max(100_000_000)).length(4), months: z.array(z.coerce.number().int().min(0).max(24)).length(4),
});
export async function saveRewards(actor: Actor, input: unknown) {
  assertAdmin(actor);
  const d = parse(schema, input);
  if (d.ends_on < d.starts_on) throw new AppError("The offer must end on or after the day it starts.");
  if (d.from.some((v, i) => i > 0 && v <= d.from[i - 1])) throw new AppError("Each project value must be higher than the one before it.");
  await withDb(actor, async (tx) => {
    await tx`insert into app_settings (key, value) values ('referral_rewards', ${tx.json(d as never)}) on conflict (key) do update set value = excluded.value, updated_at = now()`;
    await audit(tx, actor, "referral_rewards.updated", "settings", "referral_rewards", null, d);
  });
}

/** Tell every client about the offer: portal, phone notification, email, and a ready-made text in Text offers. */
export async function announceRewards(actor: Actor) {
  assertAdmin(actor);
  const s = await getRewards();
  if (!rewardsLive(s)) throw new AppError("Turn the offer on (and check its dates) first.");
  const GE = await import("./growth-engine");
  const g = await GE.getGrowthSettings();
  return withDb(actor, async (tx) => {
    const d = { title: "Refer a business, unlock a gift", message: rewardsMessage(s), audience: "clients" as const, email: true, summary: false };
    const n = await GE.broadcastReferralOffer(tx, d, g);
    await audit(tx, actor, "referral_offer.announced", "settings", "referral_rewards", null, { ...d, clients: n, rewards: true });
    await GE.smsReady(tx, actor, d.title);
    return n;
  });
}
