import Link from "next/link";
import { requireAdmin } from "@/lib/session";
import { listCampaigns, listRewards, REWARD_STATUS, REWARD_TYPES } from "@/server/rewards";
import { Badge, Empty, Panel } from "@/components/ui";
import { fmtDate } from "@/lib/format";
import { RewardDecision } from "./editors";

export const metadata = { title: "Referral rewards" };

export default async function RewardsPage() {
  const actor = await requireAdmin();
  const [campaigns, rewards] = await Promise.all([listCampaigns(actor), listRewards(actor)]);
  return (
    <div className="stack" style={{ gap: 18 }}>
      <div className="glass panel small" role="status" style={{ borderColor: "rgba(61,139,255,.45)" }}>
        Referral rewards are now <strong>Infinity Credits</strong> (service credits, never cash). New referrals earn credits automatically after a verified payment. Set tiers and limits in <Link href="/admin/growth-engine/campaigns">Offers &amp; credits setup</Link> and approve spending in the <Link href="/admin/growth-engine">Growth engine</Link>. This page keeps older rewards as history.
      </div>
      <Panel title="Earlier rewards" sub="Rewards created before Infinity Credits. You can still decide any that were waiting.">
        {rewards.length === 0 ? <Empty icon="gift" title="No earlier rewards">Nothing to settle from the old reward scheme.</Empty> : (
          <div className="table-wrap"><table className="table table-cards">
            <thead><tr><th>Referrer</th><th>Referred business</th><th>Reward</th><th>Since</th><th>Status</th><th>Action</th></tr></thead>
            <tbody>{rewards.map((w) => (
              <tr key={w.id}>
                <td data-label="Referrer">{w.referrer}</td>
                <td data-label="Referred"><Link href={`/admin/referrals/leads/${w.lead_id}`}>{w.referred}</Link>{w.duplicate && <> <Badge tone="red" plain>Possible duplicate</Badge></>}</td>
                <td data-label="Reward">{w.reward_text}<div className="tiny faint">{w.campaign}</div></td>
                <td data-label="Since">{fmtDate(w.created_at)}</td>
                <td data-label="Status"><Badge tone={w.status === "issued" || w.status === "approved" ? "green" : w.status === "eligible" ? "amber" : w.status === "rejected" ? "red" : ""} plain>{REWARD_STATUS[w.status]}</Badge>
                  {w.decision_note && <div className="tiny faint">{w.decision_note}</div>}{w.fulfilment_note && <div className="tiny faint">{w.fulfilment_note}</div>}</td>
                <td data-label="">{["eligible", "approved"].includes(w.status) ? <RewardDecision id={w.id} status={w.status} /> : "—"}</td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Panel>
      <Panel title="Earlier reward campaigns" sub="Retired. They no longer create rewards.">
        {campaigns.length === 0 ? <Empty icon="gift" title="No earlier campaigns">Referral offers now live in Offers &amp; credits setup.</Empty> : (
          <div className="list">{campaigns.map((c) => (
            <div key={c.id} className="list-item">
              <div className="grow"><div style={{ fontWeight: 500 }}>{c.name}</div>
                <div className="small faint">{c.reward_text} · {REWARD_TYPES[c.reward_type]} · {fmtDate(c.starts_on)} – {c.ends_on ? fmtDate(c.ends_on) : "no end date"} · {c.rewards} rewards</div></div>
              <Badge plain>Retired</Badge>
            </div>
          ))}</div>
        )}
      </Panel>
    </div>
  );
}
