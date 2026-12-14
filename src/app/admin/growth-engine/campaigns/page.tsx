import Link from "next/link";
import { requireAdmin } from "@/lib/session";
import { getGrowthSettings, listCampaigns, listCoupons, clientOptions, draftInvoices, listReferralAnnouncements, referralOfferSummary } from "@/server/growth-engine";
import { listServices } from "@/server/marketplace";
import { Badge, Panel } from "@/components/ui";
import { ActionForm, ActionButton, Submit } from "@/components/forms";
import { ReminderDays } from "@/components/growth/reminder-days";
import { createCampaignAction, announceReferralOfferAction, cancelCampaignAction, approveCampaignMessagesAction, createCouponAction, setCouponActiveAction, applyCouponAction, saveGrowthSettingsAction } from "@/app/actions/growth-engine";
import { fmtDate } from "@/lib/format";
import { istToday } from "@/lib/dates";

export const metadata = { title: "Offers & credits setup" };
export const dynamic = "force-dynamic";

const AUD: Record<string, string> = { clients: "All active clients", website_without_seo: "Website clients without SEO", gold_platinum: "Gold & Platinum partners" };
const off = (c: { percent: number | null; amount: number | null }) => (c.percent != null ? `${Number(c.percent)}%` : `₹${(c.amount ?? 0).toLocaleString("en-IN")}`);

export default async function CampaignsPage() {
  const actor = await requireAdmin();
  const [s, camps, coupons, clients, services, drafts, announced] = await Promise.all([getGrowthSettings(), listCampaigns(actor), listCoupons(actor), clientOptions(actor), listServices(actor), draftInvoices(actor), listReferralAnnouncements(actor)]);
  return (
    <div className="ge">
      <header className="ge-head">
        <div><Link href="/admin/growth-engine" className="small faint">← Command Centre</Link><h1 className="ge-title" style={{ fontSize: "clamp(26px,3.2vw,40px)" }}>Campaigns, coupons &amp; tiers</h1></div>
      </header>

      <section className="ge-glass ge-card" aria-labelledby="ref-offer">
          <h2 id="ref-offer" className="ge-hd" style={{ fontSize: 18 }}>Announce a referral offer</h2>
          <p className="small muted" style={{ margin: 0 }}>Tell clients about your referral rewards now, as a portal notification and a phone notification. Your current terms are added automatically: “{referralOfferSummary(s)}”</p>
          <ActionForm action={announceReferralOfferAction} toast resetOnSuccess className="form-grid">
            <label className="field full"><span className="label">Title clients see</span><input name="title" className="input" required maxLength={120} placeholder="Refer a friend this month, earn credits" /></label>
            <label className="field full"><span className="label">Message (optional)</span><textarea name="message" className="textarea" maxLength={1000} placeholder="Know a business that needs a website or app? Share your link." /></label>
            <label className="field"><span className="label">Who gets it</span><select name="audience" className="select" defaultValue="clients">
              <option value="clients">All active clients</option><option value="gold_platinum">Gold &amp; Platinum partners</option></select></label>
            <label className="check" style={{ alignSelf: "end" }}><input type="checkbox" name="email" /> <span>Also email them</span></label>
            <div className="form-actions full"><Submit>Send now</Submit></div>
          </ActionForm>
          <p className="tiny faint" style={{ margin: 0 }}>Clients who opted out of offers never get these. When you raise a tier&apos;s credit percentage or improve the welcome offer in the settings below, clients are told automatically.</p>
          {announced.length > 0 && <ul className="ge-ledger">{announced.map((a) => (
            <li key={a.id}><div className="grow"><div className="small" style={{ fontWeight: 600 }}>{a.data.title ?? "Referral offer"}</div>
              <div className="tiny faint">{fmtDate(a.created_at)} · {a.data.clients ?? 0} client{a.data.clients === 1 ? "" : "s"}{a.data.auto ? " · automatic (rewards went up)" : ""}</div></div></li>
          ))}</ul>}
      </section>

      <div className="ge-grid-2">
        <section className="ge-glass ge-card" aria-labelledby="new-camp">
          <h2 id="new-camp" className="ge-hd" style={{ fontSize: 18 }}>New offer campaign</h2>
          <ActionForm action={createCampaignAction} toast resetOnSuccess className="form-grid">
            <label className="field"><span className="label">Campaign name (internal)</span><input name="name" className="input" required maxLength={120} placeholder="December SEO week" /></label>
            <label className="field"><span className="label">Who gets it</span><select name="audience" className="select" defaultValue="clients">
              {Object.entries(AUD).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
            <label className="field full"><span className="label">Title clients see</span><input name="title" className="input" required maxLength={120} placeholder="SEO setup for your website" /></label>
            <label className="field full"><span className="label">Message</span><textarea name="message" className="textarea" required maxLength={1000} placeholder="20% off a full SEO setup for the next 10 days." /></label>
            <label className="field"><span className="label">Discount type</span><select name="discount_type" className="select" defaultValue="percent"><option value="percent">Percent</option><option value="amount">Fixed ₹</option></select></label>
            <label className="field"><span className="label">Value</span><input name="value" type="number" min={1} step="0.01" className="input" required /></label>
            <label className="field"><span className="label">Max discount ₹ (optional)</span><input name="max_discount" type="number" min={1} className="input" /></label>
            <label className="field"><span className="label">Service (optional)</span><select name="service_id" className="select" defaultValue="">
              <option value="">Any eligible service</option>{services.filter((x) => x.is_active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label className="field"><span className="label">Starts</span><input name="starts_on" type="date" className="input" required defaultValue={istToday()} min={istToday()} /></label>
            <div className="field full"><ReminderDays /></div>
            <fieldset className="field full" style={{ border: 0, padding: 0, margin: 0 }}><legend className="label">Send through</legend>
              <div className="row" style={{ flexWrap: "wrap", gap: 14 }}>
                <label className="check"><input type="checkbox" name="channels[]" value="portal" defaultChecked /> <span>In portal</span></label>
                <label className="check"><input type="checkbox" name="channels[]" value="push" defaultChecked /> <span>Phone notification</span></label>
                <label className="check"><input type="checkbox" name="channels[]" value="email" defaultChecked /> <span>Email</span></label>
              </div></fieldset>
            <label className="check full"><input type="checkbox" name="require_approval" defaultChecked={s.approve_messages} /> <span>I approve each day&apos;s messages before they go out</span></label>
            <p className="tiny faint full" style={{ margin: 0 }}>A unique code is created and switches off automatically on the last day. A campaign starting today is announced to every client straight away, and clients who join later hear about it on the next daily run. Offers can&apos;t be combined; clients who opted out never receive messages. Reminders are limited to {s.offer_messages_per_week} offer messages per client per week. WhatsApp comes later.</p>
            <div className="form-actions full"><Submit>Create campaign</Submit></div>
          </ActionForm>
        </section>

        <section className="ge-glass ge-card" aria-labelledby="camps">
          <h2 id="camps" className="ge-hd" style={{ fontSize: 18 }}>Campaigns</h2>
          {camps.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No campaigns yet.</p> : (
            <div className="stack">{camps.map((c) => (
              <div key={c.id} className="ge-tier stack-sm">
                <div className="row-between" style={{ flexWrap: "wrap" }}><strong>{c.title}</strong><Badge tone={c.status === "active" ? "green" : c.status === "cancelled" ? "red" : ""}>{c.status}</Badge></div>
                <span className="small muted">{c.name} · {AUD[c.audience] ?? c.audience} · {off(c)} off · code {c.code ?? "—"}</span>
                <span className="tiny faint">From {fmtDate(c.starts_on)} for {c.duration_days} days · reminders on days {c.reminder_days.join(", ")} · {c.channels.join(", ")}</span>
                <span className="small">{c.recipients} clients · {c.sent} messages sent · {c.redeemed} used · {c.opted_out} opted out{c.pending ? ` · ${c.pending} waiting for approval` : ""}</span>
                {c.status === "active" && <div className="row" style={{ gap: 8 }}>
                  {c.pending > 0 && <ActionButton action={approveCampaignMessagesAction.bind(null, c.id)} className="btn btn-sm btn-primary">Approve &amp; send {c.pending}</ActionButton>}
                  <ActionButton action={cancelCampaignAction.bind(null, c.id)} className="btn btn-sm btn-ghost" confirm="Cancel this campaign? Its code stops working immediately.">Cancel</ActionButton></div>}
              </div>
            ))}</div>
          )}
        </section>
      </div>

      <div className="ge-grid-2">
        <section className="ge-glass ge-card" aria-labelledby="new-coupon">
          <h2 id="new-coupon" className="ge-hd" style={{ fontSize: 18 }}>New coupon</h2>
          <ActionForm action={createCouponAction} toast resetOnSuccess className="form-grid">
            <label className="field"><span className="label">Name</span><input name="name" className="input" required maxLength={120} /></label>
            <label className="field"><span className="label">Code (optional)</span><input name="code" className="input" maxLength={40} pattern="[A-Za-z0-9-]{4,40}" placeholder="Auto-generated" /></label>
            <label className="field"><span className="label">Type</span><select name="kind" className="select" defaultValue="service">
              <option value="service">Service-specific</option><option value="loyalty">Loyalty</option><option value="referral">Referral</option><option value="limited">Limited-time</option></select></label>
            <label className="field"><span className="label">Who can use it</span><select name="audience" className="select" defaultValue="clients">
              <option value="clients">Existing clients</option><option value="prospects">New clients only</option><option value="everyone">Everyone</option><option value="single_client">One client</option></select></label>
            <label className="field full"><span className="label">Client (for “one client”)</span><select name="client_id" className="select" defaultValue=""><option value="">—</option>{clients.map((c) => <option key={c.id} value={c.id}>{c.business_name}</option>)}</select></label>
            <label className="field"><span className="label">Discount type</span><select name="discount_type" className="select" defaultValue="percent"><option value="percent">Percent</option><option value="amount">Fixed ₹</option></select></label>
            <label className="field"><span className="label">Value</span><input name="value" type="number" min={1} step="0.01" className="input" required /></label>
            <label className="field"><span className="label">Max discount ₹</span><input name="max_discount" type="number" min={1} className="input" /></label>
            <label className="field"><span className="label">Minimum purchase ₹</span><input name="min_purchase" type="number" min={0} className="input" defaultValue={0} /></label>
            <label className="field"><span className="label">Service (optional)</span><select name="service_id" className="select" defaultValue=""><option value="">Any</option>{services.filter((x) => x.is_active).map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</select></label>
            <label className="field"><span className="label">Ends on (optional)</span><input name="ends_on" type="date" className="input" min={istToday()} /></label>
            <label className="field"><span className="label">Total uses (optional)</span><input name="max_uses" type="number" min={1} className="input" /></label>
            <label className="check full"><input type="checkbox" name="notify" defaultChecked /> <span>Notify the clients who can use it now (portal and phone; not for “New clients only”)</span></label>
            <div className="form-actions full"><Submit>Create coupon</Submit></div>
          </ActionForm>
          <hr style={{ border: 0, borderTop: "1px solid var(--ge-bd)", width: "100%" }} />
          <h3 className="ge-hd" style={{ fontSize: 16 }}>Apply a code to a draft invoice</h3>
          <ActionForm action={applyCouponAction} toast resetOnSuccess className="row" >
            <input name="code" className="input" required placeholder="Code" style={{ flex: "1 1 140px", textTransform: "uppercase" }} />
            <select name="invoice_id" className="select" required defaultValue="" style={{ flex: "2 1 220px" }} aria-label="Draft invoice">
              <option value="" disabled>{drafts.length ? "Choose a draft invoice" : "No draft invoices"}</option>
              {drafts.map((d) => <option key={d.id} value={d.id}>{d.number} · {d.business_name} · {d.title} · ₹{d.amount.toLocaleString("en-IN")}</option>)}</select>
            <Submit className="btn btn-sm">Apply</Submit>
          </ActionForm>
          <p className="tiny faint" style={{ margin: 0 }}>Reduces the draft invoice before it&apos;s issued. One offer per invoice; credits can still be used on top, up to {s.max_bill_percent}% of the bill.</p>
        </section>

        <section className="ge-glass ge-card" aria-labelledby="coupons">
          <h2 id="coupons" className="ge-hd" style={{ fontSize: 18 }}>Coupons</h2>
          {coupons.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No coupons yet.</p> : (
            <ul className="ge-ledger">{coupons.map((c) => {
              const ended = c.ends_at && new Date(c.ends_at) < new Date();
              return (
                <li key={c.id}><div className="grow"><div className="small" style={{ fontWeight: 600 }}><code>{c.code}</code> · {c.name}</div>
                  <div className="tiny faint">{c.kind} · {off(c)} off{c.max_discount ? ` (max ₹${c.max_discount.toLocaleString("en-IN")})` : ""} · {c.uses} uses{c.max_uses ? ` of ${c.max_uses}` : ""}{c.client_name ? ` · ${c.client_name}` : ""}{c.ends_at ? ` · ends ${fmtDate(c.ends_at)}` : ""}</div></div>
                  <Badge tone={c.is_active && !ended ? "green" : ""}>{ended ? "ended" : c.is_active ? "on" : "off"}</Badge>
                  {!ended && !c.campaign_id && <ActionButton action={setCouponActiveAction.bind(null, c.id, !c.is_active)} className="btn btn-sm btn-ghost">{c.is_active ? "Turn off" : "Turn on"}</ActionButton>}</li>
              );
            })}</ul>
          )}
        </section>
      </div>

      <Panel title="Growth engine settings" sub="Tiers, credit rules, welcome offer and follow-ups">
        <ActionForm action={saveGrowthSettingsAction} toast className="stack">
          <label className="check"><input type="checkbox" name="enabled" defaultChecked={s.enabled} /> <span>Growth engine on (credits, offers and reminders)</span></label>
          <div className="ge-tiers">{s.tiers.map((t) => (
            <fieldset key={t.key} className="ge-tier stack-sm" style={{ margin: 0 }}>
              <legend className="small" style={{ fontWeight: 700 }}>{t.name}</legend>
              <input type="hidden" name={`${t.key}_name`} value={t.name} />
              <label className="field"><span className="label">Credits % of payment</span><input name={`${t.key}_percent`} type="number" step="0.5" min={0} max={50} className="input" defaultValue={t.percent} /></label>
              <label className="field"><span className="label">Unlocks at (clients referred)</span><input name={`${t.key}_min`} type="number" min={0} className="input" defaultValue={t.min_referrals} readOnly={t.key === "silver"} /></label>
              <label className="field"><span className="label">Benefits</span><input name={`${t.key}_benefits`} className="input" maxLength={300} defaultValue={t.benefits} /></label>
            </fieldset>
          ))}</div>
          <div className="form-grid">
            <label className="field"><span className="label">Max credits per referral</span><input name="cap_per_referral" type="number" min={0} className="input" defaultValue={s.cap_per_referral} /></label>
            <label className="field"><span className="label">Refund window before approval (days)</span><input name="pending_days" type="number" min={0} max={120} className="input" defaultValue={s.pending_days} /></label>
            <label className="field"><span className="label">Credits expire after (months)</span><input name="expiry_months" type="number" min={1} max={60} className="input" defaultValue={s.expiry_months} /></label>
            <label className="field"><span className="label">Credits can cover up to (% of a bill)</span><input name="max_bill_percent" type="number" min={1} max={100} className="input" defaultValue={s.max_bill_percent} /></label>
            <label className="field"><span className="label">Offer messages per client per week</span><input name="offer_messages_per_week" type="number" min={0} max={14} className="input" defaultValue={s.offer_messages_per_week} /></label>
            <label className="check" style={{ alignSelf: "end" }}><input type="checkbox" name="approve_messages" defaultChecked={s.approve_messages} /> <span>Approve all offer messages before sending</span></label>
          </div>
          <fieldset className="form-grid" style={{ border: 0, padding: 0, margin: 0 }}><legend className="small" style={{ fontWeight: 700, marginBottom: 8 }}>Welcome offer for referred prospects</legend>
            <label className="check full"><input type="checkbox" name="welcome_enabled" defaultChecked={s.welcome.enabled} /> <span>Give each new referred prospect a personal welcome code</span></label>
            <label className="field"><span className="label">Discount %</span><input name="welcome_percent" type="number" min={1} max={50} className="input" defaultValue={s.welcome.percent} /></label>
            <label className="field"><span className="label">Max discount ₹</span><input name="welcome_max" type="number" min={1} className="input" defaultValue={s.welcome.max_discount} /></label>
            <label className="field"><span className="label">Valid for (days)</span><input name="welcome_days" type="number" min={1} max={60} className="input" defaultValue={s.welcome.days} /></label>
          </fieldset>
          <fieldset className="form-grid" style={{ border: 0, padding: 0, margin: 0 }}><legend className="small" style={{ fontWeight: 700, marginBottom: 8 }}>Follow-ups (days)</legend>
            <label className="field"><span className="label">Referred lead without a demo → task for the team</span><input name="no_demo_days" type="number" min={1} className="input" defaultValue={s.follow_ups.no_demo_days} /></label>
            <label className="field"><span className="label">Proposal not answered → reminder to client</span><input name="quote_unanswered_days" type="number" min={1} className="input" defaultValue={s.follow_ups.quote_unanswered_days} /></label>
            <label className="field"><span className="label">Welcome code ending → one email</span><input name="coupon_expiring_days" type="number" min={1} className="input" defaultValue={s.follow_ups.coupon_expiring_days} /></label>
            <label className="field"><span className="label">Unused credits → monthly nudge after</span><input name="unused_credits_days" type="number" min={7} className="input" defaultValue={s.follow_ups.unused_credits_days} /></label>
            <label className="field"><span className="label">Credits expiring → reminder before</span><input name="expiring_credits_days" type="number" min={1} className="input" defaultValue={s.follow_ups.expiring_credits_days} /></label>
          </fieldset>
          <div><Submit>Save settings</Submit></div>
        </ActionForm>
      </Panel>
    </div>
  );
}
