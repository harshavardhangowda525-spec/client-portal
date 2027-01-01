import { z } from "zod";
import { withDb, SYSTEM, assertAdmin, audit, asSystem, isUuid, type Actor, type Tx } from "./core";
import { parse } from "./validate";
import { notifyAdmins } from "./notify";
import { AppError, notFound } from "@/lib/errors";
import { istToday, istDate } from "@/lib/dates";
import { UPGRADES, giftName } from "@/lib/rewards";

/**
 * Seasonal referral offer (e.g. Christmas & New Year). While it runs, a client who refers a friend gets a GIFT for
 * their own website when that friend becomes a client and pays their first invoice:
 *   friend's project under `premium_from`  → basic gift: `basic_months` months of free maintenance
 *   friend's project at/over `premium_from` → premium gift: `premium_changes` free change requests
 * `theme` turns the portal's seasonal look (snow) on for the same dates. Everything switches off by itself after `ends_on`.
 */
export type Seasonal = {
  enabled: boolean; theme: boolean; title: string; starts_on: string; ends_on: string;
  basic_months: number; premium_changes: number; premium_from: number; claim_months: number;
};
const DEFAULT: Seasonal = {
  enabled: false, theme: false, title: "Christmas gift: refer a friend, unwrap a reward", starts_on: "2026-12-24", ends_on: "2027-01-31",
  basic_months: 2, premium_changes: 5, premium_from: 15000, claim_months: 6,
};

export async function getSeasonal(tx?: Tx): Promise<Seasonal> {
  const load = async (t: Tx) => (await t<{ value: Partial<Seasonal> }[]>`select value from app_settings where key = 'seasonal_offer'`)[0]?.value;
  const v = (tx ? await load(tx) : await withDb(SYSTEM, load)) ?? {};
  return { ...DEFAULT, ...v };
}

const inWindow = (s: Seasonal, day: string) => day >= s.starts_on && day <= s.ends_on;
/** The offer running today (or on `day`), else null. */
export const activeOffer = (s: Seasonal, day = istToday()) => (s.enabled && inWindow(s, day) ? s : null);
/** Whether the seasonal look (snow) is on today. */
export const themeOn = (s: Seasonal, day = istToday()) => s.theme && inWindow(s, day);

/** Safe for any page (signed in or not): is the snow theme on? Never throws. */
export async function seasonalThemeActive() {
  try { return themeOn(await getSeasonal()); } catch { return false; }
}

const fmtDay = (d: string) => new Date(`${d}T12:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "long", timeZone: "Asia/Kolkata" });

/** The offer in plain words, used in the portal, phone notifications, emails and texts. */
export function offerMessage(s: Seasonal) {
  return `Refer a friend by ${fmtDay(s.ends_on)}. If they choose a Basic website, you get ${s.basic_months} months of free website maintenance. If they choose a Premium website, you get ${s.premium_changes} free website changes. Only for referrals: your gift unlocks when your friend becomes our client.`;
}

// ---------------------------------------------------------------------------
// Unlocking a gift (payment hook)
// ---------------------------------------------------------------------------
const BLOCKING_FLAGS = ["self_referral", "existing_client", "suspicious", "duplicate"];

/** Called after any payment change. Idempotent: one gift per referred client, only for referrals that came in during the offer. */
export async function onPaymentForGift(paymentId: string) {
  if (!isUuid(paymentId)) return null;
  const s = await getSeasonal();
  if (!s.enabled) return null;
  return withDb(SYSTEM, async (tx) => {
    const [p] = await tx<{ id: string; status: string; method: string; source: string; verified_at: Date | null; client_id: string }[]>`
      select x.id, x.status, x.method, x.source, x.verified_at, pr.client_id from payments x join projects pr on pr.id = x.project_id where x.id = ${paymentId}`;
    if (!p) return null;
    if (p.status === "refunded") {
      await tx`update referral_gifts set status = 'cancelled' where payment_id = ${p.id} and tier in ('basic', 'premium') and status = 'available' and used = 0`;
      return null;
    }
    if (p.status !== "confirmed" || p.method === "credits" || (p.source !== "manual" && !p.verified_at)) return null;
    const [a] = await tx<{ lead_id: string; referrer_client_id: string; flags: string[]; business_name: string; created_at: Date }[]>`
      select a.lead_id, a.referrer_client_id, l.flags, l.business_name, l.created_at from referral_attributions a join leads l on l.id = a.lead_id
      where l.client_id = ${p.client_id} and l.stage not in ('lost', 'disqualified') order by l.created_at limit 1`;
    if (!a || a.referrer_client_id === p.client_id || a.flags.some((f) => BLOCKING_FLAGS.includes(f))) return null;
    if (!inWindow(s, istDate(a.created_at))) return null;          // the referral must have come in during the offer
    const [ref] = await tx<{ revoked: boolean }[]>`select portal_access_revoked_at is not null as revoked from client_profiles where id = ${a.referrer_client_id}`;
    if (!ref || ref.revoked) return null;
    // Basic or premium: by the value of the friend's accepted proposal(s).
    const [{ value }] = await tx<{ value: number }[]>`
      select coalesce(max(v.total), 0)::float as value from proposals pr
      join (select distinct on (proposal_id) proposal_id, total, status from proposal_versions order by proposal_id, version_no desc) v on v.proposal_id = pr.id
      where pr.client_id = ${p.client_id} and v.status = 'accepted'`;
    const tier = value >= s.premium_from ? "premium" : "basic";
    const g = giftFor(s, tier);
    const expires = new Date(); expires.setMonth(expires.getMonth() + s.claim_months);
    const [row] = await tx<{ id: string }[]>`
      insert into referral_gifts ${tx({ referrer_client_id: a.referrer_client_id, lead_id: a.lead_id, referred_client_id: p.client_id, payment_id: p.id,
        offer_title: s.title.slice(0, 120), tier, kind: g.kind, quantity: g.quantity, expires_at: expires })}
      on conflict (lead_id, reason) do nothing returning id`;
    if (!row) return null;
    const { notifyClients } = await import("./growth-engine");
    await notifyClients(tx, [a.referrer_client_id], { type: "referral_offer", link: "/portal/offers#gifts",
      title: `You unlocked a gift: ${giftLabel(g.kind, g.quantity)}`,
      body: `Thank you for referring ${a.business_name}! Claim it in your portal before ${expires.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" })}.` });
    await notifyAdmins(tx, null, { type: "referral_gift", title: `Gift unlocked for a referral: ${giftLabel(g.kind, g.quantity)}`, body: `${a.business_name} paid; their referrer gets the gift.`, link: "/admin/growth-engine/inbound#gifts" });
    await audit(tx, null, "referral_gift.unlocked", "referral_gift", row.id, null, { tier, kind: g.kind, quantity: g.quantity, lead: a.lead_id });
    return row.id;
  });
}

const giftFor = (s: Seasonal, tier: "basic" | "premium") => tier === "premium"
  ? { kind: "change_requests" as const, quantity: s.premium_changes }
  : { kind: "maintenance_months" as const, quantity: s.basic_months };
export const giftLabel = giftName;

// ---------------------------------------------------------------------------
// Client: my gifts, claim / request a change
// ---------------------------------------------------------------------------
export type Gift = { id: string; offer_title: string; reason: string; extra_months: number; tier: string; kind: string; quantity: number; used: number; status: string;
  requests: { at: string; text: string }[]; expires_at: Date; claimed_at: Date | null; created_at: Date; friend: string | null };

export async function myGifts(actor: Actor): Promise<Gift[]> {
  if (actor.role !== "client" || !actor.clientId) return [];
  return withDb(actor, async (tx) => {
    await expireGifts(tx);
    return tx<Gift[]>`
      select g.id, g.offer_title, g.reason, g.extra_months, g.tier, g.kind, g.quantity, g.used, g.status, g.requests, g.expires_at, g.claimed_at, g.created_at, null::text as friend
      from referral_gifts g where g.referrer_client_id = ${actor.clientId!} order by g.created_at desc`;
  });
}

async function expireGifts(tx: Tx) {
  await tx`update referral_gifts set status = 'expired' where status = 'available' and expires_at < now()`.catch(() => undefined);
}

const useSchema = z.object({ text: z.string().trim().max(1000).optional().default(""), upgrades: z.array(z.enum(UPGRADES.map((u) => u.key) as [string, ...string[]])).max(20).optional().default([]) });

/** Change-request gift: send one change (uses one). Upgrade gift: choose the upgrades. Any other gift: ask to start it. */
export async function useGift(actor: Actor, giftId: string, input: unknown) {
  if (actor.role !== "client" || !actor.clientId) throw new AppError("Only clients can claim gifts.");
  if (!isUuid(giftId)) throw notFound();
  const d = parse(useSchema, input);
  return withDb(actor, async (tx) => {
    const [g] = await tx<{ id: string; kind: string; quantity: number; used: number; status: string; expires_at: Date; extra_months: number }[]>`
      select id, kind, quantity, used, status, expires_at, extra_months from referral_gifts where id = ${giftId} and referrer_client_id = ${actor.clientId!}`;
    if (!g) throw notFound("Gift not found.");
    if (g.status !== "available" || new Date(g.expires_at) < new Date()) throw new AppError("This gift can't be used any more.");
    const isChange = g.kind === "change_requests";
    if (isChange && d.text.length < 5) throw new AppError("Tell us what you'd like changed on your website.");
    const used = isChange ? g.used + 1 : g.quantity;
    const status = isChange ? (used >= g.quantity ? "used" : "available") : "claimed";
    const picked = UPGRADES.filter((u) => d.upgrades.includes(u.key)).map((u) => u.name);
    if (g.kind === "upgrades" && picked.length !== g.quantity) throw new AppError(`Choose ${g.quantity} upgrade${g.quantity === 1 ? "" : "s"}.`);
    const text = g.kind === "upgrades" ? [picked.join(" and "), d.text].filter(Boolean).join(": ") : d.text || (isChange ? "" : g.kind === "maintenance_months" ? "Start my free maintenance" : `Start my gift: ${giftName(g.kind, g.quantity)}`);
    const entry = { at: new Date().toISOString(), text };
    await asSystem(tx, actor, async () => {
      await tx`update referral_gifts set used = ${used}, status = ${status}, claimed_at = coalesce(claimed_at, now()),
        requests = requests || ${tx.json([entry] as never)}::jsonb where id = ${g.id}`;
      const [c] = await tx<{ business_name: string }[]>`select business_name from client_profiles where id = ${actor.clientId!}`;
      await notifyAdmins(tx, null, { type: "referral_gift",
        title: isChange ? `${c?.business_name}: change request from their referral gift (${used}/${g.quantity})` : `${c?.business_name} claimed their gift: ${giftName(g.kind, g.quantity)}${g.extra_months ? ` + ${giftName("maintenance_months", g.extra_months)}` : ""}`,
        body: entry.text.slice(0, 500), link: "/admin/growth-engine/inbound#gifts" });
      await audit(tx, actor, isChange ? "referral_gift.change_requested" : "referral_gift.claimed", "referral_gift", g.id, null, { used, text: entry.text.slice(0, 500) });
    });
    return isChange ? `Change request sent. ${g.quantity - used} left.` : g.kind === "maintenance_months" ? "Done! We'll be in touch to start your free maintenance." : "Done! We have your request and will be in touch.";
  });
}

// ---------------------------------------------------------------------------
// Admin
// ---------------------------------------------------------------------------
const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date");
const settingsSchema = z.object({
  enabled: z.boolean(), theme: z.boolean(), title: z.string().trim().min(3).max(120),
  starts_on: isoDay, ends_on: isoDay,
  basic_months: z.coerce.number().int().min(1).max(24), premium_changes: z.coerce.number().int().min(1).max(50),
  premium_from: z.coerce.number().int().min(0).max(100_000_000), claim_months: z.coerce.number().int().min(1).max(24),
});

export async function saveSeasonal(actor: Actor, input: unknown) {
  assertAdmin(actor);
  const d = parse(settingsSchema, input);
  if (d.ends_on < d.starts_on) throw new AppError("The offer must end on or after the day it starts.");
  await withDb(actor, async (tx) => {
    await tx`insert into app_settings (key, value) values ('seasonal_offer', ${tx.json(d as never)}) on conflict (key) do update set value = excluded.value, updated_at = now()`;
    await audit(tx, actor, "seasonal_offer.updated", "settings", "seasonal_offer", null, d);
  });
}

/** Tell every client about the running offer: portal, phone notification, email, and a ready-made text in Text offers. */
export async function announceSeasonal(actor: Actor | null) {
  if (actor) assertAdmin(actor);
  const s = await getSeasonal();
  if (!activeOffer(s)) throw new AppError("Turn the offer on (and check its dates) first.");
  const GE = await import("./growth-engine");
  const g = await GE.getGrowthSettings();
  return withDb(actor ?? SYSTEM, async (tx) => {
    const d = { title: s.title, message: offerMessage(s), audience: "clients" as const, email: true, summary: false };
    const n = await GE.broadcastReferralOffer(tx, d, g);
    await audit(tx, actor, "referral_offer.announced", "settings", "seasonal_offer", null, { ...d, clients: n, seasonal: true, auto: !actor });
    await GE.smsReady(tx, actor, s.title);
    return n;
  });
}

/** Daily job: announce a running offer once if nobody has yet. */
export async function announceSeasonalIfDue() {
  const s = await getSeasonal();
  if (!activeOffer(s)) return 0;
  const [done] = await withDb(SYSTEM, (tx) => tx`select 1 from audit_logs where action = 'referral_offer.announced' and data->>'seasonal' = 'true' and data->>'title' = ${s.title} limit 1`);
  return done ? 0 : announceSeasonal(null);
}

export async function adminGifts(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, async (tx) => {
    await expireGifts(tx);
    return tx<(Gift & { referrer: string; friend: string | null; lead_id: string })[]>`
      select g.*, c.business_name as referrer, l.business_name as friend from referral_gifts g
      join client_profiles c on c.id = g.referrer_client_id join leads l on l.id = g.lead_id order by g.created_at desc limit 200`;
  });
}

/** Admin: switch a gift between basic and premium, mark it used, or cancel it. */
export async function setGift(actor: Actor, giftId: string, op: string) {
  assertAdmin(actor);
  if (!isUuid(giftId) || !["basic", "premium", "used", "cancel"].includes(op)) throw notFound();
  const s = await getSeasonal();
  await withDb(actor, async (tx) => {
    const [g] = await tx<{ id: string; used: number; status: string; tier: string }[]>`select id, used, status, tier from referral_gifts where id = ${giftId}`;
    if (!g) throw notFound("Gift not found.");
    if (op === "basic" || op === "premium") {
      if (!["basic", "premium"].includes(g.tier)) throw new AppError("Only Christmas gifts can be switched.");
      if (g.used > 0 || g.status !== "available") throw new AppError("This gift has already been used, so it can't be switched.");
      const x = giftFor(s, op);
      await tx`update referral_gifts set tier = ${op}, kind = ${x.kind}, quantity = ${x.quantity} where id = ${g.id}`;
    } else if (op === "used") await tx`update referral_gifts set status = 'used' where id = ${g.id}`;
    else await tx`update referral_gifts set status = 'cancelled' where id = ${g.id}`;
    await audit(tx, actor, "referral_gift.updated", "referral_gift", g.id, null, { op });
  });
}

/** For client pages: the running offer and the client's own referral link (created if needed), or null. */
export async function clientOffer(actor: Actor) {
  if (actor.role !== "client" || !actor.clientId) return null;
  const offer = activeOffer(await getSeasonal());
  if (!offer) return null;
  let link: string | null = null;
  try {
    const { getOrCreateLink } = await import("./referrals");
    const { appUrl } = await import("@/lib/config");
    const l = await getOrCreateLink(actor);
    if (l.status === "active" && (!l.expires_at || new Date(l.expires_at) > new Date())) link = `${appUrl()}/r/${l.token}`;
  } catch { /* no link (e.g. access revoked or read-only view): the card still shows the offer */ }
  return { offer, link };
}

/** Email the running offer to every client (no portal notification): for when the announcement's emails didn't go out. */
export async function emailSeasonal() {
  const s = await getSeasonal();
  if (!activeOffer(s)) return 0;
  const GE = await import("./growth-engine");
  return withDb(SYSTEM, async (tx) => {
    const n = await GE.emailReferralOffer(tx, await GE.referralAudience(tx), s.title, offerMessage(s));
    await audit(tx, null, "seasonal_offer.emailed", "settings", "seasonal_offer", null, { clients: n });
    return n;
  });
}
