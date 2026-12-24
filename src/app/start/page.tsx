import Link from "next/link";
import { startPage, ENQUIRY_SERVICES, cleanChannel } from "@/server/referral-public";
import { EnquiryForm } from "@/components/referrals/public-forms";
import { WebsiteCheck } from "@/components/growth/website-check";
import { Toaster } from "@/components/forms";
import { Aurora } from "@/components/growth/motion";
import { Icon } from "@/components/icons";
import { company } from "@/lib/config";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Infinity Web & Apps — websites, apps & AI automation for your business",
  description: "Get a free website check in 10 seconds, then a free consultation. Websites, mobile apps, online booking and AI automation for growing businesses.",
  openGraph: { title: "Free website check + free consultation", description: "See what your website is costing you in 10 seconds. Websites, apps and AI automation by Infinity Web & Apps." },
};

const CAT: Record<string, string> = { websites: "Websites", apps: "Apps", software: "Software", ai_automation: "AI & automation", care: "Care" };

/**
 * The public front door for new business: share it in your Instagram bio, Google Business profile, WhatsApp status
 * and ads. Add ?src=instagram (or google, whatsapp, ads…) to see in the admin which channel each lead came from.
 */
export default async function Start({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  const channel = cleanChannel(sp.src ?? sp.utm_source);
  const page = await startPage();
  const w = page.welcome;
  return (
    <main className="ge-landing">
      <Toaster />
      <div className="ge">
        <Aurora />
        <div className="brand ge-in" style={{ justifyContent: "flex-start" }}><span className="brand-mark" aria-hidden="true">∞</span>
          <span><span className="brand-name">{page.company}</span><br /><span className="brand-sub">Websites · Apps · AI automation</span></span></div>

        <section className="ge-glass ge-ring spin ge-hero ge-in i1">
          <span className="ge-chip"><span className="dot" aria-hidden="true">★</span>Free website check · free consultation</span>
          <h1 className="ge-title">{page.headline}<br /><span className="ge-grad">Built to grow with you.</span></h1>
          <p className="muted" style={{ maxWidth: 680, margin: 0, fontSize: 16 }}>{page.intro}</p>
          {w && <div className="ge-welcome"><Icon name="gift" aria-hidden="true" /><span><strong>New client offer: {w.percent}% off your first project</strong> (up to ₹{w.max_discount.toLocaleString("en-IN")}). Your personal code arrives when you send an enquiry and is valid for {w.days} days.</span></div>}
          <div className="row" style={{ flexWrap: "wrap", gap: 10 }}>
            <a href="#check" className="btn ge-btn-p">Check my website free</a>
            <a href="#enquiry" className="btn">Request a free consultation</a>
          </div>
        </section>

        <section id="check" className="ge-glass ge-card ge-in i2" aria-labelledby="check-h">
          <div><span className="ge-kicker">Free · 10 seconds · no sign-up</span>
            <h2 id="check-h" className="ge-hd" style={{ fontSize: 22 }}>Is your website losing you customers?</h2>
            <p className="small muted" style={{ margin: 0 }}>We check speed, security, mobile, Google basics and whether visitors can call, WhatsApp or enquire in one tap. No website yet? Skip to the enquiry below.</p></div>
          <WebsiteCheck services={ENQUIRY_SERVICES} channel={channel} />
        </section>

        <ol className="ge-steps ge-in i2" aria-label="How it works" style={{ padding: 0, margin: 0 }}>
          <li><strong>Tell us what you need</strong><div className="small muted">A two-minute enquiry, or run the free check first.</div></li>
          <li><strong>Free discovery call</strong><div className="small muted">Pick a time that suits you right after sending.</div></li>
          <li><strong>Clear proposal</strong><div className="small muted">Scope, price and timeline in writing before any work starts.</div></li>
          <li><strong>We build, you grow</strong><div className="small muted">Follow every step in your own client portal.</div></li>
        </ol>

        <section className="ge-glass ge-card ge-in i3" aria-labelledby="cat-h">
          <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap" }}><div><span className="ge-kicker">What we build</span><h2 id="cat-h" className="ge-hd" style={{ fontSize: 22 }}>Services</h2></div>
            <Link href="/showcase" className="btn btn-sm">See our work</Link></div>
          <div className="ge-cat">{page.catalogue.slice(0, 6).map((s) => (
            <div key={s.slug} className="item"><span className="tiny faint">{CAT[s.category] ?? "Service"}</span><strong>{s.name}</strong><span className="small muted">{s.summary}</span>
              <span className="tiny faint" style={{ marginTop: "auto" }}>{s.price_label ?? "Quote on request"}</span></div>
          ))}</div>
        </section>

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
          <EnquiryForm token={null} services={ENQUIRY_SERVICES} channel={channel} />
        </section>
        <p className="tiny faint" style={{ textAlign: "center" }}>{company().name}. We only use your details to respond to your enquiry.{company().email ? <> · <a href={`mailto:${company().email}`}>{company().email}</a></> : null}</p>
      </div>
    </main>
  );
}
