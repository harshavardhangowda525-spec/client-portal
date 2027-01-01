"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type PointerEvent as RPE, type ReactNode } from "react";
import { ActionForm, CopyButton, Submit } from "../forms";
import { Icon } from "../icons";
import { claimGiftAction } from "@/app/actions/growth-engine";
import { UPGRADES, giftName, monthsText, rupees, type RewardTier } from "@/lib/rewards";
import { mountInfinity } from "./infinity-scene";

type Gift = { id: string; kind: string; quantity: number; status: string; extra_months: number; expires_at: string | Date };
type Step = { id: string; name: string; step: number; closed: boolean };
const LOOP = "M300 150 C230 40 60 40 60 150 C60 260 230 260 300 150 C370 40 540 40 540 150 C540 260 370 260 300 150 Z";
const KEY = "referral-upgrades";
const shareText = (link: string) => `Hi! I've been working with Infinity Web & Apps on my website and they've been great. If you need a website, app or automation, you can reach them through my link: ${link}`;

function LoopCanvas({ tier }: { tier: number }) {
  const el = useRef<HTMLCanvasElement>(null), now = useRef(tier), scene = useRef<ReturnType<typeof mountInfinity>>(null);
  const [flat, setFlat] = useState(false);
  useEffect(() => {
    try { scene.current = mountInfinity(el.current!, () => now.current); } catch { scene.current = null; }
    if (!scene.current) setFlat(true);
    return () => { scene.current?.dispose(); scene.current = null; };
  }, []);
  useEffect(() => { now.current = tier; scene.current?.refresh(); }, [tier]);
  return (
    <>
      <canvas ref={el} className="ro-canvas" aria-hidden="true" hidden={flat} />
      {flat && <svg className="ro-canvas ro-flat" viewBox="0 0 600 300" aria-hidden="true"><path d={LOOP} fill="none" stroke="#5b8ef8" strokeWidth="44" /><path d={LOOP} fill="none" stroke="#c4b5fd" strokeWidth="5" /></svg>}
    </>
  );
}

/** The referral offer on the Offers page: gift picker, link, progress, free upgrades and the extra offers. */
export function ReferralOffer({ tiers, endsOn, link, early, steps, stepNames, gift, children }: {
  tiers: RewardTier[]; endsOn: string; link: string | null; early: { count: number; until: string; months: number } | null;
  steps: Step[]; stepNames: readonly string[]; gift: Gift | null; children?: ReactNode;
}) {
  const [tier, setTier] = useState(Math.min(2, tiers.length - 1));
  const [ups, setUps] = useState<string[]>([]);
  const t = tiers[tier];
  const max = gift ? gift.quantity : t.kind === "upgrades" ? t.quantity : 0;
  // The favourites are only a note to the client on this device; the choice counts when a gift is claimed.
  useEffect(() => { try { const v = JSON.parse(localStorage.getItem(KEY) ?? "[]"); if (Array.isArray(v)) setUps(v.filter((k) => UPGRADES.some((u) => u.key === k))); } catch { /* storage is off */ } }, []);
  const chosen = ups.slice(-Math.max(0, max));
  const toggle = (k: string) => {
    const next = chosen.includes(k) ? chosen.filter((x) => x !== k) : [...chosen, k].slice(-max);
    setUps(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* storage is off */ }
  };
  const shine = (e: RPE<HTMLElement>) => { const b = e.currentTarget.getBoundingClientRect(); e.currentTarget.style.setProperty("--x", `${e.clientX - b.left}px`); e.currentTarget.style.setProperty("--y", `${e.clientY - b.top}px`); };
  const ladder = tiers.filter((x) => x.kind === "upgrades");
  const after = tiers[ladder.length];

  return (
    <div className="ro">
      <section className="ro-stage" aria-labelledby="ro-h">
        <LoopCanvas tier={tier} />
        <div className="ro-copy">
          <h1 id="ro-h">Refer a business. Unlock your gift.</h1>
          <p>The bigger their project, the bigger your gift. Valid till {endsOn}.</p>
        </div>
        <div className="ro-dock">
          <div className="ro-dock-a">
            <div className="ro-lbl">Their project is worth</div>
            <div className="ro-rail" role="group" aria-label="Project value">
              <span className="ro-knob" aria-hidden="true" style={{ transform: `translateX(${tier * 100}%)` }} />
              {tiers.map((x, i) => <button key={x.key} type="button" aria-pressed={i === tier} onClick={() => setTier(i)}>{rupees(x.from)}+</button>)}
            </div>
          </div>
          <div className="ro-dock-b" aria-live="polite">
            <div className="ro-lbl">You get</div>
            <div key={t.key} className="ro-rise"><strong>{giftName(t.kind, t.quantity)}</strong><span>{t.months ? `+ ${monthsText(t.months)}` : "You choose it below"}</span></div>
          </div>
        </div>
      </section>

      {children}

      <div className="ro-two">
        <section className="ro-pan" aria-labelledby="ro-share">
          <h2 id="ro-share">Share your link</h2>
          {link ? (
            <>
              <p>Anyone who contacts us through it is counted as your referral.</p>
              <code className="ro-link">{link}</code>
              <div className="ro-btns">
                <a className="ro-p" href={`https://wa.me/?text=${encodeURIComponent(shareText(link))}`} target="_blank" rel="noopener noreferrer">Share on WhatsApp</a>
                <CopyButton text={link} label="Copy link" className="ro-g" />
              </div>
            </>
          ) : <p>Your referral link is turned off. You can turn it back on in <Link href="/portal/referrals">Growth Partner</Link>.</p>}
          <div className="ro-intro">
            <div><strong>Want us to contact them?</strong><span>Share their details with their permission.</span></div>
            <Link href="/portal/referrals#introduce" className="ro-g">Introduce a business</Link>
          </div>
        </section>
        <section className="ro-pan" aria-labelledby="ro-steps">
          <h2 id="ro-steps">Your referrals</h2>
          {(steps.length ? steps : [{ id: "none", name: "No referrals yet", step: -1, closed: false }]).map((r) => (
            <div key={r.id} className="ro-ref">
              <div className="ro-ref-h"><strong>{r.name}</strong><span>{r.closed ? "Closed" : r.step < 0 ? "Share your link to start" : stepNames[r.step]}</span></div>
              <ol className="ro-track" style={{ "--p": r.closed ? 0 : Math.max(0, r.step) / (stepNames.length - 1) } as React.CSSProperties}>
                {stepNames.map((s, i) => <li key={s} className={r.closed ? "" : i < r.step ? "dn" : i === r.step ? "nw" : ""} aria-current={!r.closed && i === r.step ? "step" : undefined}><i aria-hidden="true" /><span>{s}</span></li>)}
              </ol>
            </div>
          ))}
        </section>
      </div>

      <section className="ro-sec" aria-labelledby="ro-ups" id="upgrades">
        <div className="ro-sec-h">
          <h2 id="ro-ups">{gift ? "Your gift is ready. Choose your free upgrade" : "Choose your free upgrade"}{(gift?.quantity ?? 1) > 1 ? "s" : ""}</h2>
          {max > 0 ? <span className="on">Pick any {max}</span> : after && <span>For projects from {rupees(ladder[0].from)} to {rupees(after.from - 1)}</span>}
        </div>
        <div className="ro-ups">
          {UPGRADES.map((u) => (
            <button key={u.key} type="button" className="ro-tile" aria-pressed={chosen.includes(u.key)} disabled={max === 0} onClick={() => toggle(u.key)} onPointerMove={shine}>
              <span className="ro-tick" aria-hidden="true"><Icon name="check" /></span>
              <span className="ro-ic" aria-hidden="true"><Icon name={u.icon} /></span>
              <span><b>{u.name}</b><small>{u.text}</small></span>
            </button>
          ))}
        </div>
        {gift ? (
          <ActionForm action={claimGiftAction.bind(null, gift.id)} toast className="ro-claim">
            {chosen.map((k) => <input key={k} type="hidden" name="upgrades[]" value={k} />)}
            <label className="field"><span className="label">Anything we should know? (optional)</span><input name="text" className="input" maxLength={500} /></label>
            <Submit className="ro-p" disabled={chosen.length !== max}>{chosen.length === max ? "Claim my gift" : `Choose ${max - chosen.length} more`}</Submit>
          </ActionForm>
        ) : max > 0 && chosen.length > 0 && <p className="ro-note">Saved on this device. You confirm your choice when your gift unlocks.</p>}
      </section>

      <section className="ro-sec" aria-labelledby="ro-more">
        <div className="ro-sec-h"><h2 id="ro-more">{early ? "Three" : "Two"} more ways to win</h2></div>
        <div className="ro-ex">
          <div><h3>Your friend gets a gift too</h3><p>Anyone you refer also gets 1 free website upgrade with their project.</p></div>
          <div><h3>Refer 3, get 6 months free</h3><p>Three paid projects in 2027 earns you 6 months of free maintenance, on top of your other gifts.</p></div>
          {early && <div><h3>First {early.count} new clients</h3><p>The first {early.count} to confirm by {early.until} get {early.months} months of free maintenance.</p></div>}
        </div>
      </section>
      <p className="ro-rules">Your gift unlocks once your friend has paid in full. The free website has up to 5 pages. Domain, hosting and paid tools are extra. Maintenance covers small edits and fixes, not new features. Gifts can&apos;t be exchanged for cash.</p>
    </div>
  );
}

/** Short version for the dashboard and Growth Partner page. */
export function ReferralOfferCard({ top }: { top: string }) {
  return (
    <Link href="/portal/offers" className="ro-card">
      <svg viewBox="0 0 600 300" aria-hidden="true"><defs><linearGradient id="ro-lg" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stopColor="#7fb2ff" /><stop offset=".5" stopColor="#3b5bf0" /><stop offset="1" stopColor="#a78bfa" /></linearGradient></defs>
        <path d={LOOP} fill="none" stroke="url(#ro-lg)" strokeWidth="46" /><path d={LOOP} className="run" pathLength={100} fill="none" stroke="#fff" strokeWidth="6" strokeLinecap="round" /></svg>
      <span><strong>Refer a business. Unlock your gift.</strong><span>From a free upgrade to {top}.</span></span>
      <span className="ro-p">See my gifts</span>
    </Link>
  );
}
