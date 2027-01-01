import Link from "next/link";
import { requireClient } from "@/lib/session";
import { myOffers, myOfferMessages, myGrowth, pushStatus, markOffersSeen } from "@/server/growth-engine";
import { Aurora, CountUp, Countdown, TiltCard, ClaimButton, ProgressOrb } from "@/components/growth/motion";
import { PushSetup } from "@/components/growth/push-setup";
import { ActionForm, Submit } from "@/components/forms";
import { growthPreferencesAction } from "@/app/actions/growth-engine";
import { Icon, type IconName } from "@/components/icons";
import { timeAgo } from "@/lib/format";
import { clientOffer, getSeasonal, myGifts } from "@/server/seasonal";
import { clientRewards, myReferralSteps, REFERRAL_STEPS, EARLY } from "@/server/referral-rewards";
import { ReferralOffer } from "@/components/growth/referral-offer";
import { ChristmasOffer } from "@/components/growth/christmas-offer";
import { Gifts } from "@/components/growth/gifts";

export const metadata = { title: "Your offers" };
export const dynamic = "force-dynamic";

const offerText = (o: { percent: number | null; amount: number | null; max_discount: number | null }) =>
  o.percent != null ? `${Number(o.percent)}% off${o.max_discount ? ` (up to ₹${o.max_discount.toLocaleString("en-IN")})` : ""}` : `₹${(o.amount ?? 0).toLocaleString("en-IN")} off`;
const msgIcon: Record<string, IconName> = { offer: "gift", referral_offer: "users", tier_up: "star", credits_pending: "wallet", credits_approved: "wallet", credits_redeem: "receipt", credits_unused: "wallet", credits_expiring: "clock" };

export default async function OffersPage({ searchParams }: { searchParams: Promise<{ welcome?: string }> }) {
  const actor = await requireClient();
  const [o, allMsgs, g, push, sp, xmas, gifts, rewards, steps, seasonal] = await Promise.all([myOffers(actor), myOfferMessages(actor), myGrowth(actor), pushStatus(actor), searchParams, clientOffer(actor), myGifts(actor), clientRewards(actor), myReferralSteps(actor), getSeasonal()]);
  await markOffersSeen(actor); // the client has now seen every new offer: clears the badge and banner
  const msgs = xmas ? allMsgs : allMsgs.filter((m) => m.title !== seasonal.title);   // the Christmas announcement is no longer true once that offer ends
  // The newest unlocked upgrade gift is claimed on the upgrade tiles; every other gift in its own panel.
  const pick = rewards ? gifts.find((x) => x.kind === "upgrades" && x.status === "available") ?? null : null;
  const others = gifts.filter((x) => x.id !== pick?.id && x.status !== "cancelled");
  const giftPanel = others.length > 0 && (
    <section id="gifts" className="ge-glass ge-card" aria-labelledby="gifts-h">
      <h2 id="gifts-h" className="ge-hd" style={{ fontSize: 24, margin: 0 }}>Your gifts</h2>
      <Gifts gifts={others} />
    </section>
  );
  const first = actor.name.split(" ")[0];
  const offers = o.campaigns.filter((c) => c.status === "active");
  const waiting = offers.length + o.open.length + (o.balance.available > 0 ? 1 : 0);
  const tierCls = o.tier.key === "silver" ? "silver" : o.tier.key === "platinum" ? "platinum" : "";
  const hero = offers[0];
  return (
    <div className="ge">
      {rewards ? (
        <ReferralOffer tiers={rewards.tiers} endsOn={rewards.endsOn} link={rewards.link} steps={steps} stepNames={REFERRAL_STEPS} gift={pick ? { ...pick, expires_at: pick.expires_at.toISOString() } : null}
          early={rewards.early ? { count: EARLY.count, months: EARLY.months, until: "10 January" } : null}>{giftPanel}</ReferralOffer>
      ) : (
        <>
          <Aurora />
          <header className="ge-head ge-in">
            <div className="stack-sm" style={{ maxWidth: 720 }}>
              <span className={`ge-chip ${tierCls}`}><span className="dot" aria-hidden="true">★</span>{o.tier.name} Growth Partner</span>
              <h1 className="ge-title">{sp.welcome ? "Welcome back" : "Hi"}, {first}.<br />
                <span className="ge-grad">{waiting > 0 ? `${waiting} ${waiting === 1 ? "thing is" : "things are"} waiting for you.` : "Here's how you grow with us."}</span></h1>
            </div>
            <Link className="btn" href="/portal">Go to my dashboard <Icon name="up" style={{ transform: "rotate(90deg)" }} /></Link>
          </header>
          {giftPanel}
          {xmas && <div className="ge-in i1"><ChristmasOffer offer={xmas.offer} link={xmas.link} /></div>}
        </>
      )}

      <div className={`ge-grid ${rewards && !hero ? "two" : ""}`}>
        <TiltCard className="ge-in i1">
          <article className="ge-credit">
            <span className="sheen" aria-hidden="true" /><span className="glow" aria-hidden="true" />
            <div className="row-between"><span style={{ fontWeight: 700, letterSpacing: ".12em", fontSize: 12 }}>∞ INFINITY CREDITS</span><span className="chip" aria-hidden="true" /></div>
            <div>
              <p style={{ fontSize: 12, opacity: 0.8, margin: 0 }}>Available to spend</p>
              <p className="big" style={{ margin: 0 }}><CountUp value={o.balance.available} /></p>
              <p style={{ fontSize: 13, opacity: 0.85, margin: 0 }}>= ₹{o.balance.available.toLocaleString("en-IN")} off Infinity services
                {o.balance.pending > 0 ? ` · +${o.balance.pending.toLocaleString("en-IN")} arriving after the payment check` : ""}</p>
            </div>
            <Link className="btn" href="/portal/wallet">{o.balance.available > 0 ? "Spend my credits →" : "How credits work →"}</Link>
          </article>
        </TiltCard>

        {hero ? (
          <article className="ge-glass ge-ring spin ge-card ge-in i2">
            <div className="row-between"><span className="ge-kicker">Limited offer</span><span className="ge-badge">{hero.percent != null ? `-${Number(hero.percent)}%` : `-₹${(hero.amount ?? 0).toLocaleString("en-IN")}`}</span></div>
            <h2 className="ge-hd" style={{ fontSize: 24, lineHeight: 1.15 }}>{hero.title}</h2>
            {hero.ends_at && <Countdown to={hero.ends_at} />}
            <p className="small muted" style={{ margin: 0 }}>{hero.message}{hero.code ? <> Code <strong style={{ color: "var(--text)" }}>{hero.code}</strong>.</> : null}
              {o.balance.available > 0 ? " Your credits can cover part of it too." : ""}</p>
            {hero.status === "redeemed" ? <span className="badge green" style={{ alignSelf: "flex-start" }}>Used — thank you!</span>
              : hero.code ? <div style={{ marginTop: "auto" }}><ClaimButton code={hero.code} /></div> : null}
          </article>
        ) : !rewards && (
          <article className="ge-glass ge-card ge-in i2">
            <span className="ge-kicker">Offers</span>
            <h2 className="ge-hd" style={{ fontSize: 22 }}>No limited offers right now</h2>
            <p className="small muted" style={{ margin: 0 }}>We&apos;ll let you know the moment one is available{push.configured ? " — turn on notifications below so you don't miss it" : ""}.</p>
            <Link className="btn" href="/portal/services" style={{ marginTop: "auto" }}>Browse services</Link>
          </article>
        )}

        <article className="ge-glass ge-card ge-in i3" style={{ alignItems: "center", textAlign: "center" }}>
          {g.next ? <ProgressOrb value={g.successful} max={g.next.min_referrals} caption={`of ${g.next.min_referrals}`} gold={o.tier.key === "gold"} label={`${g.successful} of ${g.next.min_referrals} successful referrals to ${g.next.name}`} />
            : <ProgressOrb value={g.successful} max={1} caption="referrals" gold label={`${g.successful} successful referrals`} />}
          <h2 className="ge-hd" style={{ fontSize: 20 }}>{o.tier.percent}% back in credits on every referral</h2>
          <p className="small muted" style={{ margin: 0 }}>{g.next ? <>{g.toNext} more to unlock <strong>{g.next.name} · {g.next.percent}%</strong></> : "You're at our highest tier. Thank you!"}</p>
          <Link className="btn btn-block" href="/portal/referrals" style={{ marginTop: "auto" }}>Share my link</Link>
        </article>
      </div>

      {(offers.length > 1 || o.open.length > 0) && (
        <section className="ge-glass ge-card ge-in i3" aria-label="More offers">
          <h2 className="ge-hd" style={{ fontSize: 18 }}>More offers for you</h2>
          <div className="ge-grid" style={{ gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 300px), 1fr))" }}>
            {[...offers.slice(1).map((c) => ({ id: c.id, name: c.title, code: c.code, ends_at: c.ends_at, text: offerText(c), service: c.service })),
              ...o.open.map((c) => ({ id: c.id, name: c.name, code: c.code, ends_at: c.ends_at, text: offerText(c), service: c.service }))].map((c) => (
              <div key={c.id} className="ge-tier stack-sm">
                <div className="row-between"><strong>{c.name}</strong><span className="ge-badge">{c.text.split(" (")[0]}</span></div>
                <span className="small muted">{c.text}{c.service ? ` on ${c.service}` : ""}</span>
                {c.ends_at && <Countdown to={c.ends_at} compact />}
                {c.code && <ClaimButton code={c.code} label={`Use code ${c.code}`} />}
              </div>
            ))}
          </div>
        </section>
      )}

      <div className="ge-grid-2">
        <section className="ge-glass ge-card ge-in i4" aria-label="Offer messages">
          <div className="row-between"><h2 className="ge-hd" style={{ fontSize: 18 }}>Messages</h2><Link className="small" href="/portal/referrals">Growth Partner →</Link></div>
          {msgs.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Offers, credit updates and referral news will appear here.</p> : (
            <div>{msgs.slice(0, 8).map((m) => (
              <Link key={m.id} href={m.link ?? "/portal/offers"} className={`ge-msg ${m.read_at ? "" : "unread"}`} style={{ color: "inherit" }}>
                <span className="ic" aria-hidden="true"><Icon name={msgIcon[m.type] ?? "bell"} /></span>
                <span className="grow"><span className="small" style={{ fontWeight: 600, display: "block" }}>{m.title}</span>
                  {m.body && <span className="small muted" style={{ display: "block" }}>{m.body}</span>}
                  <span className="tiny faint">{timeAgo(m.created_at)}</span></span>
              </Link>
            ))}</div>
          )}
        </section>

        <section id="preferences" className="ge-glass ge-card ge-in i4" aria-label="Notification preferences">
          <h2 className="ge-hd" style={{ fontSize: 18 }}>Never miss an offer</h2>
          <PushSetup publicKey={push.publicKey} />
          <ActionForm action={growthPreferencesAction} toast className="stack-sm">
            <label className="check"><input type="checkbox" name="offers_on_login" defaultChecked={o.me.offers_on_login} /> <span>Show my offers first when I sign in</span></label>
            <label className="check"><input type="checkbox" name="offers_allowed" defaultChecked={!o.me.offers_opt_out} /> <span>Send me offer reminders (at most a few a week)</span></label>
            <label className="check"><input type="checkbox" name="notify_push" defaultChecked={g.me.notify_push} /> <span>Phone notifications for this account</span></label>
            <label className="check"><input type="checkbox" name="show_name" defaultChecked={g.me.show_name_to_referrals} /> <span>Show my name on my referral page (“Recommended by {first}”)</span></label>
            <div><Submit className="btn btn-sm">Save preferences</Submit></div>
          </ActionForm>
        </section>
      </div>
      <p className="tiny faint" style={{ textAlign: "center", margin: 0 }}>Infinity Credits are not cash. 1 credit = ₹1 off eligible Infinity services, up to half of a bill. Credits are approved only after a referred client&apos;s payment is verified.</p>
    </div>
  );
}
