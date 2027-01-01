import { clientIp } from "@/lib/platform";
import { headers } from "next/headers";
import { landing, ENQUIRY_SERVICES, cleanChannel } from "@/server/referral-public";
import { getRewards, rewardsLive } from "@/server/referral-rewards";
import { EnquiryForm } from "@/components/referrals/public-forms";
import { Toaster } from "@/components/forms";
import { Aurora } from "@/components/growth/motion";
import { Consultant } from "@/components/growth/consultant";
import { company } from "@/lib/config";
import { Icon } from "@/components/icons";

export const dynamic = "force-dynamic";
export const metadata = { title: "Infinity Web & Apps — a recommendation for your business", robots: { index: false, follow: false } };

const CAT: Record<string, string> = { websites: "Websites", apps: "Apps", software: "Software", ai_automation: "AI & automation", care: "Care" };

export default async function ReferralLanding({ params, searchParams }: { params: Promise<{ token: string }>; searchParams: Promise<Record<string, string | undefined>> }) {
  const { token } = await params;
  const sp = await searchParams;
  const channel = cleanChannel(sp.src ?? sp.utm_source);
  const h = await headers();
  const page = await landing(token, clientIp(h));
  if (!page) {
    return (
      <div className="auth"><div className="glass auth-card" style={{ textAlign: "center" }}>
        <h1 style={{ fontSize: "1.3rem" }}>This link isn&apos;t active</h1>
        <p className="muted small">The referral link may have expired or been turned off. You can still reach {company().name} directly{company().email ? <> at <a href={`mailto:${company().email}`}>{company().email}</a></> : ""}.</p>
      </div></div>
    );
  }
  const w = page.welcome;
  const friendGift = rewardsLive(await getRewards());
  return (
    <main className="ge-landing">
      <Toaster />
      <div className="ge">
        <Aurora />
        <div className="brand ge-in" style={{ justifyContent: "flex-start" }}><span className="brand-mark" aria-hidden="true">∞</span>
          <span><span className="brand-name">{page.company}</span><br /><span className="brand-sub">Websites · Apps · AI automation</span></span></div>

        <section className="ge-glass ge-ring spin ge-hero ge-in i1">
          <span className="ge-chip"><span className="dot" aria-hidden="true">★</span>{page.referrer ? `Recommended by ${page.referrer.name}, ${page.referrer.business}` : "Recommended by one of our clients"}</span>
          <h1 className="ge-title">{page.headline}<br /><span className="ge-grad">Built to grow with you.</span></h1>
          <p className="muted" style={{ maxWidth: 680, margin: 0, fontSize: 16 }}>{page.intro}</p>
          {w && <div className="ge-welcome"><Icon name="gift" aria-hidden="true" /><span><strong>Welcome offer: {w.percent}% off your first project</strong> (up to ₹{w.max_discount.toLocaleString("en-IN")}). Your personal code arrives when you send an enquiry and is valid for {w.days} days.</span></div>}
          {friendGift && <div className="ge-welcome"><Icon name="gift" aria-hidden="true" /><span><strong>1 free website upgrade with your project</strong>, because a client of ours recommended you. Choose it in your client portal after your first payment.</span></div>}
          <div className="row" style={{ flexWrap: "wrap", gap: 10 }}>
            <a href="#enquiry" className="btn ge-btn-p">Request a free consultation</a>
            <a href="#consultant" className="btn">Ask our AI consultant</a>
          </div>
        </section>

        <ol className="ge-steps ge-in i2" aria-label="How it works" style={{ padding: 0, margin: 0 }}>
          <li><strong>Tell us what you need</strong><div className="small muted">A two-minute enquiry, or chat with the consultant first.</div></li>
          <li><strong>Free discovery call</strong><div className="small muted">Pick a time that suits you right after sending.</div></li>
          <li><strong>Clear proposal</strong><div className="small muted">Scope, price and timeline in writing before any work starts.</div></li>
          <li><strong>We build, you grow</strong><div className="small muted">Follow every step in your own client portal.</div></li>
        </ol>

        <div className="ge-grid-2">
          <section id="consultant" className="ge-glass ge-card ge-in i3" aria-labelledby="ai-h">
            <div><span className="ge-kicker">AI consultant</span><h2 id="ai-h" className="ge-hd" style={{ fontSize: 22 }}>Not sure what you need?</h2></div>
            <Consultant token={token} />
          </section>
          <section className="ge-glass ge-card ge-in i3" aria-labelledby="cat-h">
            <div><span className="ge-kicker">What we build</span><h2 id="cat-h" className="ge-hd" style={{ fontSize: 22 }}>Services</h2></div>
            <div className="ge-cat">{page.catalogue.slice(0, 6).map((s) => (
              <div key={s.slug} className="item"><span className="tiny faint">{CAT[s.category] ?? "Service"}</span><strong>{s.name}</strong><span className="small muted">{s.summary}</span>
                <span className="tiny faint" style={{ marginTop: "auto" }}>{s.price_label ?? "Quote on request"}</span></div>
            ))}</div>
          </section>
        </div>

        {page.problems.length > 0 && (
          <section className="ge-glass ge-card"><h2 className="ge-hd" style={{ fontSize: 20 }}>Problems we solve</h2>
            <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>{page.problems.map((p) => <span key={p} className="pill">{p}</span>)}</div></section>
        )}

        {page.testimonials.length > 0 && (
          <section className="stack-sm"><h2 className="ge-hd" style={{ fontSize: 20 }}>What our clients say</h2>
            <div className="ge-grid">{page.testimonials.map((t, i) => (
              <figure key={i} className="ge-glass ge-card" style={{ margin: 0 }}>
                <div aria-label={`${t.rating} out of 5 stars`} style={{ color: "var(--ge-gold)" }}>{"★".repeat(t.rating)}<span className="faint">{"★".repeat(5 - t.rating)}</span></div>
                <blockquote style={{ margin: 0 }} className="small">“{t.quote}”</blockquote>
                <figcaption className="tiny faint">{t.name}</figcaption>
              </figure>
            ))}</div>
          </section>
        )}

        <section id="enquiry" className="ge-glass ge-card">
          <h2 className="ge-hd" style={{ fontSize: 22 }}>Tell us about your business</h2>
          <p className="small muted" style={{ marginTop: 0 }}>We&apos;ll reply within one working day. You can book a free discovery call right after sending this{w ? ", and you'll get your welcome code" : ""}.</p>
          <EnquiryForm token={token} services={ENQUIRY_SERVICES} channel={channel} />
        </section>
        <p className="tiny faint" style={{ textAlign: "center" }}>{page.company}. We only use your details to respond to your enquiry.</p>
      </div>
    </main>
  );
}
