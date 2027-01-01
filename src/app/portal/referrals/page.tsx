import { requireClient } from "@/lib/session";
import { myReferrals } from "@/server/referrals";
import { myGrowth, PIPELINE, markOffersSeen } from "@/server/growth-engine";
import { Aurora, CountUp, ProgressOrb } from "@/components/growth/motion";
import Link from "next/link";
import { myTestimonials } from "@/server/showcase";
import { TestimonialForm } from "./testimonial";
import { Badge, Empty, Panel } from "@/components/ui";
import { ActionButton, ActionForm, Submit } from "@/components/forms";
import { company } from "@/lib/config";
import { ShareTools } from "@/components/referrals/share";
import { BadgeSnippet } from "@/components/referrals/badge";
import { createLinkAction, manageLinkAction, dismissInvitationAction, emailPreferenceAction, introductionAction } from "@/app/actions/referrals";
import { fmtDate } from "@/lib/format";
import { clientOffer } from "@/server/seasonal";
import { ChristmasOffer } from "@/components/growth/christmas-offer";
import { clientRewards } from "@/server/referral-rewards";
import { ReferralOfferCard } from "@/components/growth/referral-offer";
import { giftName } from "@/lib/rewards";

export const metadata = { title: "Growth Partner" };
export const dynamic = "force-dynamic";


export default async function MyReferrals() {
  const actor = await requireClient();
  const [g, testimonials] = await Promise.all([myGrowth(actor), myTestimonials(actor)]); // creates the link on first visit
  const r = await myReferrals(actor);
  const [xmas, rewards] = await Promise.all([clientOffer(actor), clientRewards(actor)]);
  const top = rewards?.tiers.at(-1);
  await markOffersSeen(actor, "referral_offer");
  const tierCls = g.tier.key === "silver" ? "silver" : g.tier.key === "platinum" ? "platinum" : "";
  return (
    <>
      <div className="ge" style={{ marginBottom: 22 }}>
        <Aurora />
        <header className="ge-head ge-in">
          <div className="stack-sm" style={{ maxWidth: 720 }}>
            <span className={`ge-chip ${tierCls}`}><span className="dot" aria-hidden="true">★</span>{g.tier.name} Growth Partner</span>
            <h1 className="ge-title">Grow with us.<br /><span className="ge-grad">Earn {g.tier.percent}% back in Infinity Credits.</span></h1>
            <p className="muted" style={{ margin: 0 }}>Introduce a business to Infinity Web &amp; Apps. When they become a client and their payment is verified, you earn credits for optimisation, maintenance, SEO or upgrades (up to {g.cap.toLocaleString("en-IN")} per referral).</p>
          </div>
          <Link className="btn" href="/portal/wallet">My wallet · {g.balance.available.toLocaleString("en-IN")} credits</Link>
        </header>
        {top ? <ReferralOfferCard top={giftName(top.kind, top.quantity).toLowerCase()} /> : xmas && <ChristmasOffer offer={xmas.offer} link={xmas.link} />}
        <div className="ge-stats ge-in i1">
          <div className="ge-glass ge-stat"><div className="v"><CountUp value={g.stats.total} /></div><div className="l">Referrals</div></div>
          <div className="ge-glass ge-stat"><div className="v"><CountUp value={g.successful} /></div><div className="l">Became clients</div></div>
          <div className="ge-glass ge-stat"><div className="v"><CountUp value={g.stats.earned} /></div><div className="l">Credits earned</div></div>
          <div className="ge-glass ge-stat"><div className="v"><CountUp value={g.stats.visits} /></div><div className="l">Link visits (not referrals)</div></div>
        </div>
        <div className="ge-grid-2">
          <section className="ge-glass ge-card ge-in i2" aria-label="Your tier">
            <div className="row" style={{ gap: 18, flexWrap: "wrap" }}>
              {g.next ? <ProgressOrb value={g.successful} max={g.next.min_referrals} caption={`of ${g.next.min_referrals}`} gold={g.tier.key === "gold"} label={`${g.successful} of ${g.next.min_referrals} successful referrals to ${g.next.name}`} />
                : <ProgressOrb value={g.successful} max={1} caption="referrals" gold label={`${g.successful} successful referrals`} />}
              <div className="stack-sm" style={{ flex: "1 1 200px" }}>
                <h2 className="ge-hd" style={{ fontSize: 20 }}>{g.next ? `${g.toNext} more to ${g.next.name}` : "Top tier reached"}</h2>
                <p className="small muted" style={{ margin: 0 }}>{g.next ? `${g.next.name} partners earn ${g.next.percent}% back. ${g.next.benefits}.` : g.tier.benefits}</p>
              </div>
            </div>
            <div className="ge-tiers">{g.tiers.map((t) => (
              <div key={t.key} className={`ge-tier ${t.key === g.tier.key ? "current" : ""}`}>
                <div className="tiny faint">{t.name}{t.key === g.tier.key ? " · you" : ""}</div><div className="pct">{t.percent}%</div>
                <div className="tiny faint">{t.min_referrals === 0 ? "Every partner" : `${t.min_referrals}+ clients referred`}</div>
              </div>
            ))}</div>
          </section>
          <section className="ge-glass ge-card ge-in i3" aria-label="Referral pipeline">
            <h2 className="ge-hd" style={{ fontSize: 18 }}>Your referrals</h2>
            {g.referrals.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Share your link below. Each referral moves through these steps: {PIPELINE.join(" → ")}.</p> : (
              <div className="stack">{g.referrals.slice(0, 8).map((x) => (
                <div key={x.id}>
                  <div className="row-between small"><strong>{x.name}</strong><span className="faint">{x.closed ? "Closed" : PIPELINE[Math.max(0, x.step)]}{x.credits ? ` · ${x.credits.toLocaleString("en-IN")} credits` : ""}</span></div>
                  <div className="ge-pipe" role="img" aria-label={x.closed ? "Closed" : `Step ${x.step + 1} of 8: ${PIPELINE[Math.max(0, x.step)]}`}>
                    {PIPELINE.map((_, i) => <i key={i} className={`${!x.closed && i <= x.step ? "on" : ""} ${!x.closed && i === x.step && i < 7 ? "now" : ""}`} />)}
                  </div>
                </div>
              ))}
                <div className="ge-pipe-labels" aria-hidden="true">{PIPELINE.map((p) => <span key={p}>{p}</span>)}</div>
              </div>
            )}
            <p className="tiny faint" style={{ margin: 0 }}>For their privacy we only show progress, never their details or discussions.</p>
          </section>
        </div>
      </div>
      {!r.link ? (
        <Panel><Empty icon="users" title="Referral link unavailable">Your referral link is turned off for this account. Please contact us if you think this is a mistake.</Empty></Panel>
      ) : (
        <>
          <div className="grid grid-main" style={{ alignItems: "start" }}>
            <div className="stack">
              <Panel title="Your referral link" sub="Share it with businesses who could use a website, an app or automation."
                actions={r.link ? <Badge tone={r.link.status === "active" ? "green" : "amber"}>{r.link.status}</Badge> : undefined}>
                {!r.link ? (
                  <div className="stack-sm"><p className="small muted" style={{ margin: 0 }}>Create your personal link. Anyone who enquires through it is credited to you.</p>
                    <div className="row"><ActionButton action={createLinkAction} className="btn btn-primary">Create my link</ActionButton>
                      {r.invitation === "available" && <ActionButton action={dismissInvitationAction} className="btn btn-ghost">Not now</ActionButton>}</div></div>
                ) : (
                  <div className="stack">
                    {r.link.status === "active" ? <ShareTools url={r.link.url} template={r.shareTemplate} /> : <div className="notice warn small">This link is {r.link.status}. Turn it back on or create a new one.</div>}
                    <div className="row" style={{ flexWrap: "wrap", alignItems: "flex-start", gap: 16 }}>
                      {r.link.status === "active" && <div className="stack-sm"><span className="tiny faint">QR code</span>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src="/api/referrals/qr" alt="QR code for your referral link" className="qr-box" style={{ width: 160, height: 160 }} /></div>}
                      <div className="stack-sm">
                        {r.link.expires_at && <span className="tiny faint">Valid until {fmtDate(r.link.expires_at)}</span>}
                        <div className="row" style={{ flexWrap: "wrap" }}>
                          <ActionButton action={manageLinkAction.bind(null, "regenerate")} className="btn btn-sm" confirm="Create a new link? Your current link will stop working.">New link</ActionButton>
                          {r.link.status === "active" ? <ActionButton action={manageLinkAction.bind(null, "disable")} className="btn btn-sm btn-ghost">Turn off</ActionButton>
                            : <ActionButton action={manageLinkAction.bind(null, "enable")} className="btn btn-sm btn-ghost">Turn on</ActionButton>}
                        </div>
                      </div>
                    </div>
                  </div>
                )}
              </Panel>
              {r.link.status === "active" && (
                <Panel title="Add a badge to your website" sub="Paste this into your website's footer. Every business that enquires through it is credited to you, just like your link.">
                  <BadgeSnippet url={r.link.url} company={company().name} />
                </Panel>
              )}
              {(
                <Panel id="introduce" title="Introduce a business" sub="Tell us about a business that could use our help. We never contact anyone without permission.">
                  <ActionForm action={introductionAction} className="form-grid" toast resetOnSuccess>
                    <label className="field"><span className="label">Business name</span><input name="business_name" className="input" required minLength={2} maxLength={200} /></label>
                    <label className="field"><span className="label">Business category</span><input name="business_category" className="input" maxLength={100} /></label>
                    <label className="field"><span className="label">Contact person (optional)</span><input name="contact_name" className="input" maxLength={200} /></label>
                    <label className="field full"><span className="label">What do they need help with?</span><textarea name="challenge" className="textarea" required minLength={5} maxLength={2000} /></label>
                    <label className="field full"><span className="label">Introduction note (optional)</span><textarea name="note" className="textarea" maxLength={2000} /></label>
                    <label className="check full"><input type="checkbox" name="contact_permission" /> <span>They&apos;ve given me permission to share their contact details</span></label>
                    <label className="field"><span className="label">Their email (only with permission)</span><input name="contact_email" type="email" className="input" maxLength={320} /></label>
                    <label className="field"><span className="label">Their phone (only with permission)</span><input name="contact_phone" className="input" maxLength={40} /></label>
                    <div className="form-actions full"><Submit>Send introduction</Submit></div>
                    <p className="tiny faint full" style={{ margin: 0 }}>Without permission we only keep the business name and need; you can forward your link to them instead.</p>
                  </ActionForm>
                </Panel>
              )}
            </div>
            <div className="stack">
              <Panel title="Share your experience" sub="With your consent, we may publish it on our showcase page.">
                <TestimonialForm defaultName={actor.name} items={testimonials.map((t) => ({ id: t.id, quote: t.quote, status: t.status }))} />
              </Panel>
              <Panel title="Email preferences">
                <ActionForm action={emailPreferenceAction} toast className="stack-sm">
                  <input type="hidden" name="opt_out" value={r.optOut ? "0" : "1"} />
                  <span className="small muted">{r.optOut ? "You won't receive feedback or referral emails. Notices still appear here in the portal." : "You receive feedback reminders and referral updates by email."}</span>
                  <div><Submit className="btn btn-sm">{r.optOut ? "Turn emails back on" : "Stop these emails"}</Submit></div>
                </ActionForm>
              </Panel>
            </div>
          </div>
        </>
      )}
    </>
  );
}
