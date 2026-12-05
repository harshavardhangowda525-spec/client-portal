import Link from "next/link";
import { requireClient } from "@/lib/session";
import { myWallet, myGrowth } from "@/server/growth-engine";
import { Aurora, CountUp, TiltCard } from "@/components/growth/motion";
import { RedeemPanel } from "@/components/growth/redeem";
import { ActionButton } from "@/components/forms";
import { Badge } from "@/components/ui";
import { cancelRedemptionAction } from "@/app/actions/growth-engine";
import { fmtDate } from "@/lib/format";

export const metadata = { title: "Infinity Credits" };
export const dynamic = "force-dynamic";

const KIND: Record<string, string> = { earn: "Referral credits", adjust: "Adjustment", expire: "Expired", reverse: "Reversed (refund)" };
const STATUS: Record<string, [string, "green" | "amber" | "" | "red" | "violet"]> = {
  pending: ["Waiting for payment check", "amber"], approved: ["Available", "green"], reversed: ["Reversed", "red"], expired: ["Expired", ""], final: ["", ""],
};
const RSTATUS: Record<string, [string, "green" | "amber" | "" | "red"]> = { requested: ["Waiting for our team", "amber"], confirmed: ["Applied", "green"], rejected: ["Not applied", "red"], cancelled: ["Cancelled", ""] };

export default async function WalletPage() {
  const actor = await requireClient();
  const [w, g] = await Promise.all([myWallet(actor), myGrowth(actor)]);
  const b = w.balance;
  const arcs = [
    { l: "Available", v: b.available, c: "#34D399" }, { l: "Used", v: b.redeemed, c: "#8B7CFF" },
    { l: "Reserved", v: b.held, c: "#3D8BFF" }, { l: "Arriving", v: b.pending, c: "#F2C66D" },
  ];
  const total = arcs.reduce((s, a) => s + a.v, 0);
  let acc = 0;
  return (
    <div className="ge">
      <Aurora />
      <header className="ge-head ge-in">
        <div><Link href="/portal/referrals" className="small faint">← Growth Partner</Link><h1 className="ge-title" style={{ fontSize: "clamp(28px,3.6vw,42px)" }}>Infinity Credits</h1></div>
        <Link className="btn" href="/portal/offers">Offers</Link>
      </header>
      <div className="ge-grid-2">
        <TiltCard className="ge-in i1">
          <article className="ge-credit">
            <span className="sheen" aria-hidden="true" /><span className="glow" aria-hidden="true" />
            <div className="row-between"><span style={{ fontWeight: 700, letterSpacing: ".12em", fontSize: 12 }}>∞ INFINITY CREDITS</span><span style={{ fontWeight: 700, fontSize: 12, letterSpacing: ".1em" }}>{g.tier.name.toUpperCase()}</span></div>
            <div><p style={{ fontSize: 12, opacity: 0.8, margin: 0 }}>Available balance</p><p className="big" style={{ margin: 0 }}><CountUp value={b.available} /></p></div>
            <div className="row-between" style={{ fontSize: 12, opacity: 0.85 }}><span>{g.me.business_name}</span><span>1 credit = ₹1</span></div>
          </article>
        </TiltCard>
        <section className="ge-glass ge-card ge-in i2" aria-label="Balance breakdown">
          <div className="ge-donut">
            <svg width="160" height="160" viewBox="0 0 42 42" role="img" aria-label={arcs.map((a) => `${a.l} ${a.v}`).join(", ")}>
              <circle cx="21" cy="21" r="15.9" fill="none" stroke="var(--ge-track)" strokeWidth="5" />
              {total > 0 && arcs.filter((a) => a.v > 0).map((a) => {
                const pct = (a.v / total) * 100; const off = 25 - acc; acc += pct;
                return <circle key={a.l} className="ge-arc" cx="21" cy="21" r="15.9" fill="none" stroke={a.c} strokeWidth="5" strokeDasharray={`${pct} ${100 - pct}`} strokeDashoffset={off} />;
              })}
            </svg>
            <div className="ge-legend">
              {arcs.map((a) => <div key={a.l}><span><i style={{ background: a.c }} />{a.l}</span><strong className="ge-hd">{a.v.toLocaleString("en-IN")}</strong></div>)}
              <p className="tiny faint" style={{ margin: "6px 0 0" }}>Credits arrive {w.settings.pendingDays} days after a referred client&apos;s payment is verified, and are reversed if it&apos;s refunded.
                {b.expiringSoon > 0 && b.nextExpiry ? ` ${b.expiringSoon.toLocaleString("en-IN")} expire on ${fmtDate(b.nextExpiry)}.` : ` Credits last ${w.settings.expiryMonths} months.`}</p>
            </div>
          </div>
        </section>
      </div>

      <section className="ge-glass ge-card ge-in i3" aria-labelledby="spend">
        <div className="row-between" style={{ flexWrap: "wrap" }}><h2 id="spend" className="ge-hd" style={{ fontSize: 20 }}>Spend your credits</h2>
          <span className="small faint">Optimisation, maintenance, SEO and upgrades · not cash · up to {w.settings.maxBillPercent}% of a bill</span></div>
        <RedeemPanel services={w.services} available={b.available} maxBillPercent={w.settings.maxBillPercent} />
      </section>

      <div className="ge-grid-2">
        <section className="ge-glass ge-card" aria-labelledby="req">
          <h2 id="req" className="ge-hd" style={{ fontSize: 18 }}>Your requests</h2>
          {w.redemptions.length === 0 ? <p className="small muted" style={{ margin: 0 }}>No requests yet.</p> : (
            <ul className="ge-ledger">{w.redemptions.map((r) => (
              <li key={r.id}>
                <div className="grow"><div className="small" style={{ fontWeight: 600 }}>{r.service_name ?? "Infinity service"} · {(r.applied ?? r.requested).toLocaleString("en-IN")} credits</div>
                  <div className="tiny faint">{fmtDate(r.created_at)}{r.decision_note ? ` · ${r.decision_note}` : ""}</div></div>
                <Badge tone={RSTATUS[r.status][1]}>{RSTATUS[r.status][0]}</Badge>
                {r.status === "requested" && <ActionButton action={cancelRedemptionAction.bind(null, r.id)} className="btn btn-sm btn-ghost" confirm="Cancel this request? The credits go back to your wallet.">Cancel</ActionButton>}
              </li>
            ))}</ul>
          )}
        </section>
        <section className="ge-glass ge-card" aria-labelledby="lg">
          <h2 id="lg" className="ge-hd" style={{ fontSize: 18 }}>Credit ledger</h2>
          {w.history.length === 0 ? <p className="small muted" style={{ margin: 0 }}>Your credit history will appear here.</p> : (
            <ol className="ge-ledger">{w.history.map((h) => {
              const st = STATUS[h.status] ?? ["", ""];
              return (
                <li key={h.id}>
                  <span className="d" aria-hidden="true" style={{ background: h.amount > 0 ? (h.status === "pending" ? "#F2C66D" : "#34D399") : "#FF7AC6" }} />
                  <div className="grow"><div className="small" style={{ fontWeight: 600 }}>{h.note ?? KIND[h.kind]}</div>
                    <div className="tiny faint">{fmtDate(h.created_at)}{h.status === "pending" && h.approve_after ? ` · available from ${fmtDate(h.approve_after)}` : ""}
                      {h.status === "approved" && h.expires_at ? ` · expires ${fmtDate(h.expires_at)}` : ""}{st[0] ? ` · ${st[0]}` : ""}</div></div>
                  <span className="amt" style={{ color: h.amount > 0 ? "var(--green)" : "var(--text-2)" }}>{h.amount > 0 ? "+" : "−"}{Math.abs(h.amount).toLocaleString("en-IN")}</span>
                </li>
              );
            })}</ol>
          )}
        </section>
      </div>
      <p className="tiny faint" style={{ textAlign: "center", margin: 0 }}>Infinity Credits have no cash value, can&apos;t be transferred and can&apos;t be exchanged for money.</p>
    </div>
  );
}
