import { requireAdmin } from "@/lib/session";
import { goalProgress, referralKit } from "@/server/inbound";
import { saveGoalAction } from "@/app/actions/growth-engine";
import { ActionForm, CopyButton, Submit } from "@/components/forms";
import { BadgeSnippet } from "@/components/referrals/badge";
import { Badge, Panel, ProgressBar } from "@/components/ui";
import { company } from "@/lib/config";

export const metadata = { title: "Get more clients" };
export const dynamic = "force-dynamic";

const CHANNELS = [
  ["instagram", "Instagram bio & stories"], ["google", "Google Business profile"], ["whatsapp", "WhatsApp status & groups"],
  ["linkedin", "LinkedIn"], ["facebook", "Facebook"], ["qr", "Printed QR / visiting card"],
] as const;

const telHref = (p: string | null) => { const d = (p ?? "").replace(/\D/g, ""); return d.length === 10 ? `91${d}` : d; };

export default async function Inbound() {
  const actor = await requireAdmin();
  const [g, kit] = await Promise.all([goalProgress(actor), referralKit(actor)]);
  const pct = Math.min(100, Math.round((g.clients / Math.max(1, g.goal.target)) * 100));
  const by = new Date(`${g.goal.by}T12:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
  return (
    <div className="ge">
      <header className="ge-head">
        <div className="stack-sm" style={{ maxWidth: 760 }}>
          <h1 className="ge-title" style={{ fontSize: "clamp(26px,3.2vw,40px)" }}>Get more clients</h1>
          <p className="small muted" style={{ margin: 0 }}>Your goal, your pipeline, and every free tool for bringing in leads: the public enquiry page with the free website check, each client&apos;s referral link and website badge, and the referral sprint.</p>
        </div>
        <span className="ge-chip">{g.remaining ? `${g.remaining} to go · ${g.daysLeft} days left` : "Goal reached 🎉"}</span>
      </header>

      <Panel title={`${g.clients} of ${g.goal.target} clients by ${by}`} sub={g.remaining ? `You need about ${g.perWeek} new client${g.perWeek === 1 ? "" : "s"} a week. At ${Math.round(g.rate * 100)}% of leads becoming clients${g.rateAssumed ? " (an assumption until more leads close)" : ""}, that's about ${g.leadsNeeded} more lead${g.leadsNeeded === 1 ? "" : "s"} on top of the ${g.leads_open} open now.` : "You hit the goal. Raise it below."}>
        <ProgressBar value={pct} label="Progress to client goal" />
        <div className="grid grid-3" style={{ marginTop: 14 }}>
          <div><span className="tiny faint">New clients this month</span><div className="stat-value">{g.this_month}</div></div>
          <div><span className="tiny faint">New leads (7 days)</span><div className="stat-value">{g.leads_7d}</div></div>
          <div><span className="tiny faint">Calls booked · proposals out</span><div className="stat-value">{g.calls} · {g.proposals}</div></div>
        </div>
        {g.channels.length > 0 && <div className="row" style={{ flexWrap: "wrap", gap: 6, marginTop: 12 }}>
          <span className="tiny faint">Leads by source (60 days):</span>
          {g.channels.map((c) => <Badge key={c.channel} plain>{c.channel}: {c.n}{c.won ? ` (${c.won} won)` : ""}</Badge>)}</div>}
      </Panel>

      <div className="ge-grid-2">
        <Panel title="Your public enquiry page" sub="Anyone can enquire here or run the free website check, no referral needed. Put it everywhere; each link below tags the lead with where it came from.">
          <div className="stack-sm">
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}><code className="small" style={{ wordBreak: "break-all", flex: "1 1 240px" }}>{g.startUrl}</code>
              <CopyButton text={g.startUrl} label="Copy" /><a className="btn btn-sm" href="/start" target="_blank" rel="noopener">Open</a></div>
            {CHANNELS.map(([k, label]) => (
              <div key={k} className="row" style={{ gap: 8, justifyContent: "space-between" }}>
                <span className="small">{label}</span><CopyButton text={`${g.startUrl}?src=${k}`} label="Copy link" /></div>
            ))}
          </div>
        </Panel>

        <Panel title="Goal & referral sprint" sub={g.sprint ? `A sprint is live: +${g.sprint.bonus_percent}% on referrals sent in until ${g.sprint.ends_on}.` : "A sprint adds a bonus to referral credits for a limited time. Starting one tells every client right away (portal, phone, and a ready-made text)."}>
          <ActionForm action={saveGoalAction} className="form-grid" toast>
            <label className="field"><span className="label">Client goal</span><input name="target" type="number" min={1} className="input" defaultValue={g.goal.target} required /></label>
            <label className="field"><span className="label">By</span><input name="by" type="date" className="input" defaultValue={g.goal.by} required /></label>
            <label className="check full"><input type="checkbox" name="sprint_enabled" defaultChecked={g.goal.sprint.enabled} /> <span>Run a referral sprint</span></label>
            <label className="field"><span className="label">Extra credits (%)</span><input name="sprint_bonus_percent" type="number" min={0} max={20} className="input" defaultValue={g.goal.sprint.bonus_percent} /></label>
            <span />
            <label className="field"><span className="label">Starts</span><input name="sprint_starts_on" type="date" className="input" defaultValue={g.goal.sprint.starts_on} /></label>
            <label className="field"><span className="label">Ends</span><input name="sprint_ends_on" type="date" className="input" defaultValue={g.goal.sprint.ends_on} /></label>
            <div className="form-actions full"><Submit>Save</Submit></div>
            <p className="tiny faint full" style={{ margin: 0 }}>The bonus applies to referrals whose enquiry arrives during the sprint, and is paid when they pay, within your per-referral cap.</p>
          </ActionForm>
        </Panel>
      </div>

      <Panel title="Referral kit" sub="Every client has a link now, even those who never open the portal. Send it to them from your phone, and ask clients whose website you built to add the badge to their footer: every visitor becomes a possible referral.">
        <div className="list">
          {kit.map((c) => (
            <details key={c.id} className="list-item" style={{ display: "block" }}>
              <summary className="row" style={{ cursor: "pointer", gap: 10, flexWrap: "wrap" }}>
                <strong className="grow">{c.business_name}</strong>
                <span className="tiny faint">{c.visits} visit{c.visits === 1 ? "" : "s"} · {c.leads} lead{c.leads === 1 ? "" : "s"} · {c.won} won</span>
                {c.disabled ? <Badge tone="amber" plain>link turned off</Badge> : c.revoked ? <Badge tone="amber" plain>no portal access</Badge> : null}
              </summary>
              {c.url && c.message ? (
                <div className="stack-sm" style={{ marginTop: 10 }}>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}><code className="small" style={{ wordBreak: "break-all", flex: "1 1 240px" }}>{c.url}</code><CopyButton text={c.url} label="Copy link" /></div>
                  <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                    {c.phone && <a className="btn btn-sm btn-primary" href={`sms:+${telHref(c.phone)}?&body=${encodeURIComponent(c.message)}`}>Text it to {c.owner_name.split(" ")[0]}</a>}
                    {c.phone && <a className="btn btn-sm" href={`https://wa.me/${telHref(c.phone)}?text=${encodeURIComponent(c.message)}`} target="_blank" rel="noopener noreferrer">WhatsApp it</a>}
                    <CopyButton text={c.message} label="Copy message" />
                  </div>
                  <span className="tiny faint">Website badge for {c.business_name}</span>
                  <BadgeSnippet url={c.url} company={company().name} />
                </div>
              ) : <p className="small muted" style={{ marginBottom: 0 }}>No link: {c.disabled ? "it was turned off." : "this client has no portal access."}</p>}
            </details>
          ))}
        </div>
      </Panel>
    </div>
  );
}
