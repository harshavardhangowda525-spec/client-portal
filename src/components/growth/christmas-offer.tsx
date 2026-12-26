import { ShareTools } from "@/components/referrals/share";
import type { Seasonal } from "@/server/seasonal";

const fmt = (d: string) => new Date(`${d}T12:00:00+05:30`).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });
const daysLeft = (d: string) => Math.max(0, Math.ceil((new Date(`${d}T23:59:59+05:30`).getTime() - Date.now()) / 86400_000));

/** The seasonal referral offer as clients see it in the portal (offers, referrals and dashboard). */
export function ChristmasOffer({ offer, link, compact = false }: { offer: Seasonal; link: string | null; compact?: boolean }) {
  const left = daysLeft(offer.ends_on);
  const message = `Hi! I've been working with Infinity Web & Apps on my website and they've been great. If you need a website, app or automation, you can reach them through my link: ${link ?? ""}`;
  return (
    <section className="xmas-offer stack" aria-labelledby="xmas-h">
      <svg className="xmas-ornament" aria-hidden="true" viewBox="0 0 120 170">
        <line x1="60" y1="0" x2="60" y2="38" stroke="#e9c77b" strokeWidth="1" />
        <rect x="50" y="36" width="20" height="12" rx="2" fill="none" stroke="#e9c77b" strokeWidth="1.4" />
        <circle cx="60" cy="102" r="52" fill="none" stroke="#e9c77b" strokeWidth="1.4" />
        <circle cx="60" cy="102" r="40" fill="none" stroke="rgba(233,199,123,.45)" strokeWidth="1" />
        <path d="M60 72v60M34 87l52 30M86 87l-52 30" stroke="rgba(233,199,123,.7)" strokeWidth="1.2" strokeLinecap="round" />
        <circle cx="60" cy="102" r="4" fill="#e9c77b" />
      </svg>
      <div className="stack-sm" style={{ maxWidth: 660, position: "relative" }}>
        <span className="xmas-kicker">Christmas &amp; New Year · Referral offer</span>
        <h2 id="xmas-h" className="xmas-title">Refer a friend this season, <em>and unwrap a gift.</em></h2>
        <p className="muted" style={{ margin: 0, fontSize: 16, lineHeight: 1.6 }}>This gift is only for referrals. Introduce a business that needs a website, and when they become our client, your website gets something extra.</p>
      </div>
      <div className="xmas-gifts">
        <div className="xmas-gift">
          <span className="tiny faint">If your friend chooses a <strong>Basic website</strong></span>
          <div className="xmas-num"><b>{offer.basic_months}</b><span>months of free maintenance</span></div>
          {!compact && <span className="small muted">Updates, backups, security checks and small fixes on your website, on us.</span>}
        </div>
        <div className="xmas-gift gold">
          <span className="tiny faint">If your friend chooses a <strong>Premium website</strong></span>
          <div className="xmas-num"><b>{offer.premium_changes}</b><span>free change requests</span></div>
          {!compact && <span className="small muted">New sections, pages, text or design tweaks on your website, whenever you need them.</span>}
        </div>
      </div>
      {link && !compact && <ShareTools url={link} template={message} />}
      {compact && <div><a href="/portal/offers" className="btn btn-gold">See the offer &amp; share my link</a></div>}
      <p className="tiny faint" style={{ margin: 0 }}>Refer by <strong>{fmt(offer.ends_on)}</strong> · {left} day{left === 1 ? "" : "s"} left. Your gift unlocks when your friend pays their first invoice; one gift per referred client; claim it within {offer.claim_months} months.</p>
    </section>
  );
}
