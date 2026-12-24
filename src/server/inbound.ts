import { z } from "zod";
import { withDb, assertAdmin, audit, type Actor } from "./core";
import { parse } from "./validate";
import { getGoal, getGrowthSettings, activeSprint, referralOfferSummary, type Goal } from "./growth-engine";
import { ensureReferralLinks } from "./referrals";
import { AppError } from "@/lib/errors";
import { appUrl } from "@/lib/config";
import { istToday, daysBetween } from "@/lib/dates";

/** Admin dashboard: where we are against the client goal, and what the pipeline needs to look like to hit it. */
export async function goalProgress(actor: Actor) {
  assertAdmin(actor);
  const goal = await getGoal();
  return withDb(actor, async (tx) => {
    const [c] = await tx<{ clients: number; this_month: number; leads_open: number; leads_7d: number; calls: number; proposals: number; won: number; closed: number }[]>`
      select (select count(*)::int from client_profiles where not is_sample) as clients,
        (select count(*)::int from client_profiles where not is_sample and created_at >= date_trunc('month', now() at time zone 'Asia/Kolkata') at time zone 'Asia/Kolkata') as this_month,
        (select count(*)::int from leads where stage not in ('won', 'lost', 'disqualified')) as leads_open,
        (select count(*)::int from leads where created_at > now() - interval '7 days') as leads_7d,
        (select count(*)::int from discovery_calls where status = 'scheduled' and starts_at > now()) as calls,
        (select count(*)::int from leads where stage in ('proposal_sent', 'negotiation')) as proposals,
        (select count(*)::int from leads where stage = 'won') as won,
        (select count(*)::int from leads where stage in ('won', 'lost', 'disqualified')) as closed`;
    const channels = await tx<{ channel: string; n: number; won: number }[]>`
      select coalesce(channel, case source when 'client_referral' then 'referral link' when 'direct' then 'website' when 'manual' then 'added by you' else source end) as channel,
        count(*)::int as n, count(*) filter (where stage = 'won')::int as won
      from leads where created_at > now() - interval '60 days' group by 1 order by 2 desc limit 8`;
    const today = istToday();
    const daysLeft = Math.max(0, daysBetween(today, goal.by));
    const remaining = Math.max(0, goal.target - c.clients);
    const weeks = Math.max(1, daysLeft / 7);
    // Until there's enough history, assume 1 in 4 leads becomes a client.
    const rate = c.closed >= 5 && c.won > 0 ? c.won / c.closed : 0.25;
    return {
      goal, ...c, channels, daysLeft, remaining,
      perWeek: Math.ceil((remaining / weeks) * 10) / 10,
      leadsNeeded: Math.max(0, Math.ceil(remaining / rate) - c.leads_open),
      rate, rateAssumed: !(c.closed >= 5 && c.won > 0),
      sprint: activeSprint(goal),
      startUrl: `${appUrl()}/start`,
    };
  });
}

const isoDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "must be a date");
const goalSchema = z.object({
  target: z.coerce.number().int().min(1).max(100000),
  by: isoDay,
  sprint_enabled: z.boolean(),
  sprint_bonus_percent: z.coerce.number().int().min(0).max(20),
  sprint_starts_on: isoDay,
  sprint_ends_on: isoDay,
});

/** Save the goal and the referral sprint. Starting a sprint (or raising its bonus) tells clients straight away. */
export async function saveGoal(actor: Actor, input: unknown) {
  assertAdmin(actor);
  const d = parse(goalSchema, input);
  if (d.sprint_ends_on < d.sprint_starts_on) throw new AppError("The sprint must end on or after the day it starts.");
  if (d.sprint_enabled && d.sprint_bonus_percent < 1) throw new AppError("Set a bonus of at least 1% for the sprint.");
  const before = await getGoal();
  const goal: Goal = { target: d.target, by: d.by, sprint: { enabled: d.sprint_enabled, bonus_percent: d.sprint_bonus_percent, starts_on: d.sprint_starts_on, ends_on: d.sprint_ends_on } };
  await withDb(actor, async (tx) => {
    await tx`insert into app_settings (key, value) values ('growth_goal', ${tx.json(goal as never)})
      on conflict (key) do update set value = excluded.value, updated_at = now()`;
    await audit(tx, actor, "growth_goal.updated", "settings", "growth_goal", null, goal);
  });
  const was = activeSprint(before);
  const now = activeSprint(goal);
  if (now && (await getGrowthSettings()).enabled && (!was || now.bonus_percent > was.bonus_percent || now.ends_on !== was.ends_on)) {
    const { announceReferralOffer } = await import("./growth-engine");
    const n = await announceReferralOffer(actor, { title: `Referral sprint: earn an extra ${now.bonus_percent}% until ${new Date(`${now.ends_on}T12:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "Asia/Kolkata" })}`, message: "", audience: "clients" });
    return { announced: n };
  }
  return { announced: 0 };
}

/** Admin "Referral kit": every client's link, a message to send it to them, and their website badge. */
export async function referralKit(actor: Actor) {
  assertAdmin(actor);
  const s = await getGrowthSettings();
  const goal = await getGoal();
  return withDb(actor, async (tx) => {
    const clients = await tx<{ id: string; business_name: string; owner_name: string; phone: string | null; revoked: boolean; disabled: boolean; visits: number; leads: number; won: number }[]>`
      select c.id, c.business_name, c.owner_name, c.phone, c.portal_access_revoked_at is not null as revoked, coalesce(l.status = 'disabled', false) as disabled,
        (select count(*)::int from referral_visits v where v.link_id = l.id) as visits,
        (select count(*)::int from referral_attributions a where a.referrer_client_id = c.id) as leads,
        (select count(*)::int from referral_attributions a join leads x on x.id = a.lead_id where a.referrer_client_id = c.id and x.stage = 'won') as won
      from client_profiles c left join referral_links l on l.client_id = c.id
      where not c.is_sample order by c.business_name`;
    const links = await ensureReferralLinks(tx, clients.map((c) => c.id), actor.userId);
    const summary = referralOfferSummary(s, activeSprint(goal));
    return clients.map((c) => {
      const token = links.get(c.id);
      const url = token ? `${appUrl()}/r/${token}` : null;
      return {
        ...c, url,
        message: url ? `Hi ${c.owner_name.split(" ")[0]}, thank you for working with us! If you know a business that needs a website, app or automation, share your personal link: ${url} ${s.enabled ? summary : ""}`.trim() : null,
      };
    });
  });
}
