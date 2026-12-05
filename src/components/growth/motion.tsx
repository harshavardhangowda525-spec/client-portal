"use client";

import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

const reduced = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/** Drifting aurora blobs + fine grain behind a section. Purely decorative; frozen when reduced motion is on. */
export function Aurora() {
  return (
    <div className="ge-aurora" aria-hidden="true">
      <span className="ge-blob b1" /><span className="ge-blob b2" /><span className="ge-blob b3" /><span className="ge-grain" />
    </div>
  );
}

/** Counts up from 0 to `value` once (ease-out cubic). Shows the final number immediately with reduced motion. */
export function CountUp({ value, ms = 1400, prefix = "", suffix = "" }: { value: number; ms?: number; prefix?: string; suffix?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => {
    if (reduced() || value === 0) { setV(value); return; }
    let raf = 0; const t0 = performance.now();
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / ms); const e = 1 - Math.pow(1 - p, 3);
      setV(Math.round(value * e));
      if (p < 1) raf = requestAnimationFrame(step);
    };
    setV(0); raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [value, ms]);
  return <span className="ge-num">{prefix}{v.toLocaleString("en-IN")}{suffix}</span>;
}

/** Live days/hours/minutes/seconds until `to`. */
export function Countdown({ to, compact }: { to: string | Date; compact?: boolean }) {
  const end = new Date(to).getTime();
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => { setNow(Date.now()); const iv = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(iv); }, []);
  const left = Math.max(0, end - (now ?? end));
  const parts: [number, string][] = [[Math.floor(left / 864e5), "DAYS"], [Math.floor(left / 36e5) % 24, "HRS"], [Math.floor(left / 6e4) % 60, "MIN"], [Math.floor(left / 1e3) % 60, "SEC"]];
  const label = `${parts[0][0]} days ${parts[1][0]} hours ${parts[2][0]} minutes left`;
  if (now === null) return <div className={`ge-clock ${compact ? "compact" : ""}`} aria-hidden="true" />;
  if (left === 0) return <div className="small faint">This offer has ended.</div>;
  return (
    <div className={`ge-clock ${compact ? "compact" : ""}`} role="timer" aria-live="off" aria-label={label}>
      {parts.map(([n, l]) => <div key={l}><strong>{String(n).padStart(2, "0")}</strong><span>{l}</span></div>)}
    </div>
  );
}

/** A card that tilts towards the pointer (mouse only; off with reduced motion). */
export function TiltCard({ children, className = "", style }: { children: ReactNode; className?: string; style?: CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  return (
    <div ref={ref} className={`ge-tilt ${className}`} style={style}
      onPointerMove={(e) => {
        if (e.pointerType !== "mouse" || reduced() || !ref.current) return;
        const r = ref.current.getBoundingClientRect();
        const x = (e.clientX - r.left) / r.width - 0.5, y = (e.clientY - r.top) / r.height - 0.5;
        ref.current.style.transform = `perspective(1000px) rotateX(${(-y * 10).toFixed(1)}deg) rotateY(${(x * 14).toFixed(1)}deg) translateY(-4px)`;
      }}
      onPointerLeave={() => { if (ref.current) ref.current.style.transform = ""; }}>
      {children}
    </div>
  );
}

const COLORS = ["#3D8BFF", "#8B7CFF", "#FF7AC6", "#F2C66D", "#34D399"];

/** Copies an offer code and celebrates with a confetti burst (skipped with reduced motion). */
export function ClaimButton({ code, label = "Claim this offer" }: { code: string; label?: string }) {
  const [done, setDone] = useState(false);
  const [burst, setBurst] = useState(0);
  return (
    <div className="ge-claim">
      <button type="button" className="btn ge-btn-p" onClick={async () => {
        try { await navigator.clipboard.writeText(code); } catch { /* the code is visible anyway */ }
        setDone(true); if (!reduced()) setBurst((b) => b + 1);
      }}>{done ? `Code ${code} copied ✓` : label}</button>
      {burst > 0 && (
        <div key={burst} className="ge-confetti" aria-hidden="true">
          {Array.from({ length: 28 }, (_, i) => {
            const a = (i / 28) * Math.PI * 2, d = 110 + (i % 5) * 26;
            return <span key={i} style={{ "--x": `${Math.round(Math.cos(a) * d)}px`, "--y": `${Math.round(Math.sin(a) * d - 40)}px`, "--r": `${(i * 47) % 360}deg`, background: COLORS[i % 5] } as CSSProperties} />;
          })}
        </div>
      )}
      {done && <p className="tiny faint" role="status" style={{ margin: "6px 0 0" }}>Mention this code when you request the service, or we&apos;ll apply it to your next invoice.</p>}
    </div>
  );
}

/** Progress ring with an orbiting spark. */
export function ProgressOrb({ value, max, label, caption, gold }: { value: number; max: number; label: string; caption: string; gold?: boolean }) {
  const [p, setP] = useState(0);
  useEffect(() => { if (reduced()) { setP(1); return; } const t = setTimeout(() => setP(1), 60); return () => clearTimeout(t); }, []);
  const frac = max > 0 ? Math.min(1, value / max) : 1;
  const off = 339 - 339 * frac * p;
  return (
    <svg width="132" height="132" viewBox="0 0 132 132" role="img" aria-label={label} className="ge-orb">
      <defs><linearGradient id="ge-orb-g" x1="0" x2="1"><stop offset="0" stopColor={gold ? "#F7DD9A" : "#7FB2FF"} /><stop offset="1" stopColor={gold ? "#E39B2D" : "#B9A3FF"} /></linearGradient></defs>
      <circle cx="66" cy="66" r="54" fill="none" stroke="var(--ge-track)" strokeWidth="12" />
      <circle cx="66" cy="66" r="54" fill="none" stroke="url(#ge-orb-g)" strokeWidth="12" strokeLinecap="round" strokeDasharray="339" strokeDashoffset={off} transform="rotate(-90 66 66)" style={{ transition: "stroke-dashoffset 1.4s cubic-bezier(.22,1,.36,1)" }} />
      <g className="ge-orbit"><circle cx="66" cy="12" r="6" fill="#fff" /></g>
      <text x="66" y="64" textAnchor="middle" fontSize="32" fontWeight="700" fill="currentColor">{value}</text>
      <text x="66" y="86" textAnchor="middle" fontSize="12" fill="currentColor" opacity=".7">{caption}</text>
    </svg>
  );
}

/** Scrolling activity strip. Items are duplicated so the loop is seamless. */
export function Ticker({ items }: { items: { text: string; color: string }[] }) {
  if (!items.length) return null;
  return (
    <div className="ge-ticker" aria-label="Recent activity">
      <div className="ge-ticker-track">
        {[...items, ...items].map((t, i) => <span key={i} aria-hidden={i >= items.length}><i style={{ background: t.color }} />{t.text}</span>)}
      </div>
    </div>
  );
}
