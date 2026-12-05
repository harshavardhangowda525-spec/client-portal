import Link from "next/link";
import { requireAdmin } from "@/lib/session";
import { commandCentre, clientOptions, PIPELINE } from "@/server/growth-engine";
import { Badge, Panel } from "@/components/ui";
import { ActionForm, Submit } from "@/components/forms";
import { Columns } from "@/components/referrals/charts";
import { Aurora, CountUp } from "@/components/growth/motion";
import { PushSetup } from "@/components/growth/push-setup";
import { decideRedemptionAction, adjustCreditsAction } from "@/app/actions/growth-engine";
import { fmtDate, timeAgo } from "@/lib/format";

export const metadata = { title: "Growth Command Centre" };
export const dynamic = "force-dynamic";

const FLAG: Record<string, string> = { self_referral: "Possible self-referral", existing_client: "Already a client", suspicious: "Many enquiries from one link", duplicate: "Duplicate lead" };
const KIND: Record<string, string> = { earn: "Earned", adjust: "Adjusted", expire: "Expired", reverse: "Reversed", redeem: "Redeemed" };

export default async function CommandCentre() {
  const actor = await requireAdmin();
  const [c, clients] = await Promise.all([commandCentre(actor), clientOptions(actor)]);
  const k = c.kpis;
  const kpis: [string, number, string, boolean?][] = [
    ["Referral revenue", k.referral_revenue, "Confirmed payments, net of refunds, from referred clients", true],
    ["Credits available", k.available, "Approved, unexpired credits clients can spend"],
    ["Credits arriving", k.pending, "Waiting for the refund window to pass"],
    ["Credits redeemed", k.redeemed, "Applied to invoices (not cash)"],
    ["Referrals (30 days)", k.leads30, "Enquiries and introductions through partners"],
    ["Converted (30 days)", k.converted30, "Referred leads whose first payment was verified"],
  ];
  const max = Math.max(1, c.pipeline[0].n);
  return (
    <div className="ge">
      <Aurora />
      <header className="ge-head ge-in">
        <div><span className="ge-kicker">Admin · Infinity Growth Engine</span><h1 className="ge-title" style={{ fontSize: "clamp(28px,3.6vw,44px)" }}>Growth Command Centre</h1>
          <p className="small muted" style={{ margin: 0 }}>{c.settings.enabled ? "Engine on" : "Engine paused"} · {k.partners} growth partners · {k.push_devices} devices with notifications{c.pushConfigured ? "" : " (push keys not configured yet)"}</p></div>
        <Link className="btn" href="/admin/growth-engine/campaigns">Campaigns, coupons &amp; tiers</Link>
      </header>

      <div className="ge-stats ge-in i1">{kpis.map(([l, v, def, money]) => (
        <div key={l} className="ge-glass ge-stat" title={def}><div className="v">{money ? <CountUp value={Math.round(v)} prefix="₹" /> : <CountUp value={v} />}</div><div className="l">{l}</div></div>
      ))}</div>

      <div className="ge-grid-2">
        <section className="ge-glass ge-card ge-in i2" aria-labelledby="pipe-h">
          <div><h2 id="pipe-h" className="ge-hd" style={{ fontSize: 18 }}>Referral pipeline</h2><p className="tiny faint" style={{ margin: 0 }}>All-time · each lead counted at every stage it reached</p></div>
          <div className="stack-sm">{c.pipeline.map((p) => (
            <div key={p.name} className="ge-funnel">
              <span className="small">{p.name}</span>
              <span className="bar"><i style={{ width: `${(p.n / max) * 100}%` }} /></span>
              <strong className="small ge-num">{p.n}</strong>
            </div>
          ))}</div>
        </section>
        <section className="ge-glass ge-card ge-in i2" aria-labelledby="rev-h">
          <h2 id="rev-h" className="ge-hd" style={{ fontSize: 18 }}>Referral revenue vs credits</h2>
          <Columns title="Referral revenue and credits earned by month" money series={["Referral revenue", "Credits earned"]}
            data={c.months.map((m) => ({ label: m.month.slice(5) + "/" + m.month.slice(2, 4), values: [m.revenue, m.earned] }))} />
          <p className="tiny faint" style={{ margin: 0 }}>Credits are service discounts (1 credit = ₹1 off), never cash.</p>
        </section>
      </div>

      <section id="redemptions" className="ge-glass ge-card" aria-labelledby="red-h">
        <h2 id="red-h" className="ge-hd" style={{ fontSize: 18 }}>Credits to apply <Badge tone={c.redemptions.length ? "amber" : ""}>{c.redemptions.length}</Badge></h2>
        {c.redemptions.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No requests waiting.</p> : (
          <div className="stack">{c.redemptions.map((r) => {
            const invs = c.invoices.filter((i) => i.client_id === r.client_id);
            return (
              <div key={r.id} className="ge-tier stack-sm">
                <div className="row-between" style={{ flexWrap: "wrap" }}><strong>{r.business_name} · {r.requested.toLocaleString("en-IN")} credits</strong><span className="tiny faint">{timeAgo(r.created_at)}</span></div>
                <span className="small muted">{r.service_name ?? "No service chosen"}{r.note ? ` · “${r.note}”` : ""}</span>
                <ActionForm action={decideRedemptionAction.bind(null, r.id)} toast className="row" >
                  <select name="invoice_id" className="select" style={{ flex: "1 1 240px" }} defaultValue={invs[0]?.id ?? ""} aria-label="Invoice">
                    {invs.length === 0 && <option value="">No issued invoice — issue one first</option>}
                    {invs.map((i) => <option key={i.id} value={i.id}>{i.number} · {i.project_name} · ₹{Number(i.amount).toLocaleString("en-IN")}</option>)}
                  </select>
                  <input name="applied" className="input" type="number" min={1} max={r.requested} defaultValue={r.requested} style={{ width: 130 }} aria-label="Credits to apply" />
                  <input name="decision_note" className="input" placeholder="Note (optional)" maxLength={1000} style={{ flex: "1 1 180px" }} />
                  <Submit className="btn btn-success btn-sm" name="action" value="confirm">Apply to invoice</Submit>
                  <Submit className="btn btn-ghost btn-sm" name="action" value="reject" confirm="Reject this request? The credits go back to the client.">Reject</Submit>
                </ActionForm>
              </div>
            );
          })}<p className="tiny faint" style={{ margin: 0 }}>Credits can cover at most {c.settings.max_bill_percent}% of an invoice; anything above that goes back to the client automatically.</p></div>
        )}
      </section>

      <div className="ge-grid-2">
        <section className="ge-glass ge-card" aria-labelledby="top-h">
          <h2 id="top-h" className="ge-hd" style={{ fontSize: 18 }}>Top growth partners</h2>
          {c.top.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No referrals yet.</p> : (
            <ul className="ge-ledger">{c.top.map((p) => (
              <li key={p.id}><div className="grow"><div className="small" style={{ fontWeight: 600 }}>{p.business_name}</div><div className="tiny faint">{p.referrals} referrals · {p.converted} became clients</div></div>
                <Badge tone={p.growth_tier === "platinum" ? "violet" : p.growth_tier === "gold" ? "amber" : ""}>{p.growth_tier}</Badge><span className="amt">{p.credits.toLocaleString("en-IN")}</span></li>
            ))}</ul>
          )}
        </section>
        <section id="suspicious" className="ge-glass ge-card" aria-labelledby="sus-h">
          <h2 id="sus-h" className="ge-hd" style={{ fontSize: 18 }}>Suspicious activity</h2>
          {c.suspicious.length === 0 && c.reversed.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Nothing flagged.</p> : (
            <ul className="ge-ledger">
              {c.suspicious.map((s) => (
                <li key={s.id}><span className="d" style={{ background: "#FF7AC6" }} aria-hidden="true" /><div className="grow"><Link href={`/admin/referrals/leads/${s.id}`} className="small" style={{ fontWeight: 600 }}>{s.business_name}</Link>
                  <div className="tiny faint">{s.flags.map((f) => FLAG[f] ?? f).join(", ")}{s.referrer ? ` · via ${s.referrer}` : ""} · {fmtDate(s.created_at)}</div></div><Badge tone="red" plain>No credits</Badge></li>
              ))}
              {c.reversed.map((r) => (
                <li key={r.id}><span className="d" style={{ background: "#F2C66D" }} aria-hidden="true" /><div className="grow"><div className="small" style={{ fontWeight: 600 }}>{r.business_name} · {r.amount.toLocaleString("en-IN")} credits reversed</div>
                  <div className="tiny faint">{r.note} · {fmtDate(r.updated_at)}</div></div></li>
              ))}
            </ul>
          )}
        </section>
      </div>

      <div className="ge-grid-2">
        <section className="ge-glass ge-card" aria-labelledby="led-h">
          <h2 id="led-h" className="ge-hd" style={{ fontSize: 18 }}>Recent credit activity</h2>
          {c.recent.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No credit activity yet.</p> : (
            <ul className="ge-ledger">{c.recent.map((e) => (
              <li key={e.id}><div className="grow"><div className="small" style={{ fontWeight: 600 }}>{e.business_name} · {KIND[e.kind]}{e.status === "pending" ? " (pending)" : ""}</div><div className="tiny faint">{e.note ?? ""} · {timeAgo(e.created_at)}</div></div>
                <span className="amt" style={{ color: e.amount > 0 ? "var(--green)" : "var(--text-2)" }}>{e.amount > 0 ? "+" : "−"}{Math.abs(e.amount).toLocaleString("en-IN")}</span></li>
            ))}</ul>
          )}
        </section>
        <div className="stack">
          <Panel title="Adjust a client's credits" sub="Corrections and goodwill credits. Always recorded in the audit log.">
            <ActionForm action={adjustCreditsAction} toast resetOnSuccess className="form-grid">
              <label className="field full"><span className="label">Client</span><select name="client_id" className="select" required defaultValue="">
                <option value="" disabled>Choose a client</option>{clients.map((cl) => <option key={cl.id} value={cl.id}>{cl.business_name}</option>)}</select></label>
              <label className="field"><span className="label">Credits (+ add, − remove)</span><input name="amount" type="number" className="input" required /></label>
              <label className="field"><span className="label">Reason</span><input name="note" className="input" required minLength={3} maxLength={500} /></label>
              <div className="form-actions full"><Submit className="btn btn-sm">Save adjustment</Submit></div>
            </ActionForm>
          </Panel>
          <Panel title="Notifications on this device"><PushSetup publicKey={c.pushConfigured ? process.env.VAPID_PUBLIC_KEY ?? null : null} />
            {!c.pushConfigured && <p className="small muted" style={{ margin: 0 }}>Phone notifications start working once the push keys are added in Vercel. Email and in-portal notices work already.</p>}</Panel>
          <Panel title="Pipeline stages"><p className="tiny faint" style={{ margin: 0 }}>{PIPELINE.join(" → ")}</p></Panel>
        </div>
      </div>
    </div>
  );
}
