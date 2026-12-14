import Link from "next/link";
import { requireAdmin } from "@/lib/session";
import { smsOutbox } from "@/server/growth-engine";
import { SmsRow } from "@/components/growth/sms-row";
import { Badge } from "@/components/ui";
import { fmtDate } from "@/lib/format";

export const metadata = { title: "Text offers" };
export const dynamic = "force-dynamic";

const KIND: Record<string, string> = { campaign: "Campaign", coupon: "Coupon", referral: "Referral offer" };

export default async function SmsPage() {
  const actor = await requireAdmin();
  const offers = await smsOutbox(actor);
  const left = offers.reduce((n, o) => n + o.recipients.filter((r) => !r.sent_at).length, 0);
  return (
    <div className="ge">
      <header className="ge-head">
        <div className="stack-sm" style={{ maxWidth: 720 }}>
          <Link href="/admin/growth-engine/campaigns" className="small faint">← Offers &amp; credits setup</Link>
          <h1 className="ge-title" style={{ fontSize: "clamp(26px,3.2vw,40px)" }}>Text offers</h1>
          <p className="small muted" style={{ margin: 0 }}>
            Open this page <strong>on your phone</strong>. <strong>Send SMS</strong> opens your messages app with the client&apos;s number and the offer already written; press send.
            It goes from your own number on your own plan: no gateway, no cost. Every client with a phone number is listed, including finished projects. Clients who turned offers off are never listed.
          </p>
        </div>
        <span className="ge-chip">{left ? `${left} to send` : "All caught up"}</span>
      </header>

      {offers.length === 0 ? (
        <section className="ge-glass ge-card"><p className="small muted" style={{ margin: 0 }}>No live offers. Create a campaign or coupon, or announce a referral offer in <Link href="/admin/growth-engine/campaigns">Offers &amp; credits setup</Link>, and it appears here.</p></section>
      ) : offers.map((o) => {
        const done = o.recipients.filter((r) => r.sent_at).length;
        return (
          <section key={o.key} className="ge-glass ge-card" aria-label={o.title}>
            <div className="row-between" style={{ flexWrap: "wrap", gap: 8 }}>
              <div><span className="ge-kicker">{KIND[o.kind]}</span><h2 className="ge-hd" style={{ fontSize: 18 }}>{o.title}</h2>
                {o.ends_at && <span className="tiny faint">Ends {fmtDate(o.ends_at)}</span>}</div>
              <Badge tone={done === o.recipients.length && done > 0 ? "green" : ""}>{done} of {o.recipients.length} texted</Badge>
            </div>
            {o.recipients.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No clients with a phone number for this offer.</p> : (
              <ul className="sms-list">{o.recipients.map((r) => (
                <SmsRow key={r.client_id} offerKey={o.key} r={{ client_id: r.client_id, business_name: r.business_name, owner_name: r.owner_name, phone: r.phone, text: r.text, sent: !!r.sent_at }} />
              ))}</ul>
            )}
          </section>
        );
      })}
      <p className="tiny faint" style={{ textAlign: "center", margin: 0 }}>If a client replies STOP, tap <strong>Opted out</strong>: they won&apos;t get offers by SMS, email or the portal again. Add or fix phone numbers on the client&apos;s page.</p>
    </div>
  );
}
