"use client";

import { useActionState, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { requestRedemptionAction } from "@/app/actions/growth-engine";
import { pushToast } from "@/components/forms";

type Service = { id: string; name: string; summary: string; category: string; price_label: string | null };
const TAG: Record<string, string> = { care: "Care", websites: "Website", ai_automation: "AI", software: "Software", apps: "App" };

/** Pick an eligible service and how many credits to use; the team applies them to the right invoice (≤ maxBillPercent of it). */
export function RedeemPanel({ services, available, maxBillPercent }: { services: Service[]; available: number; maxBillPercent: number }) {
  const [sel, setSel] = useState<string | null>(services[0]?.id ?? null);
  const step = available >= 1000 ? 100 : 1;
  const [use, setUse] = useState(Math.min(available, Math.max(step, Math.round(available / 2 / step) * step)));
  const [state, action, pending] = useActionState(requestRedemptionAction, null);
  const router = useRouter();
  const done = !!state?.ok;
  useEffect(() => { if (state?.error) pushToast(state.error, true); if (state?.ok) router.refresh(); }, [state]); // eslint-disable-line react-hooks/exhaustive-deps
  const service = services.find((s) => s.id === sel);
  if (available < 1) return <p className="small muted" style={{ margin: 0 }}>You don&apos;t have credits to spend yet. Credits arrive when a business you referred pays for a project, after a short check.</p>;
  return (
    <form action={action} className="stack">
      <div className="ge-opts" role="radiogroup" aria-label="Choose a service">
        {services.map((s) => (
          <button key={s.id} type="button" role="radio" aria-checked={sel === s.id} className={`ge-opt ${sel === s.id ? "on" : ""}`} onClick={() => setSel(s.id)}>
            <span className="tiny faint">{TAG[s.category] ?? "Service"}</span><strong>{s.name}</strong><span className="small muted">{s.summary}</span>
            <span className="small ge-hd">{s.price_label ?? "Quote on request"}</span>
          </button>
        ))}
      </div>
      <input type="hidden" name="service_id" value={sel ?? ""} />
      <div className="ge-redeem">
        <label className="field" style={{ flex: "1 1 260px" }}>
          <span className="label">Credits to use: <strong className="ge-hd" style={{ fontSize: 18 }}>{use.toLocaleString("en-IN")}</strong></span>
          <input type="range" name="amount" min={step} max={available} step={step} value={use} onChange={(e) => setUse(Number(e.target.value))} aria-valuetext={`${use} credits`} />
          <span className="tiny faint">of {available.toLocaleString("en-IN")} available</span>
        </label>
        <div className="ge-summary">
          <div className="row-between small muted"><span>{service?.name ?? "Service"}</span><span>{service?.price_label ?? "Quote"}</span></div>
          <div className="row-between small"><span>Credits reserved</span><span style={{ color: "var(--green)" }}>− ₹{use.toLocaleString("en-IN")}</span></div>
          <p className="tiny faint" style={{ margin: 0 }}>Credits can cover up to {maxBillPercent}% of a bill. Anything not used goes back to your wallet.</p>
        </div>
        <label className="field" style={{ flex: "1 1 100%" }}><span className="label">Note for our team (optional)</span>
          <input name="note" className="input" maxLength={1000} placeholder="e.g. Please apply to the SEO setup invoice" /></label>
        <button className="btn ge-btn-p" disabled={pending || !sel}>{pending ? "Sending…" : `Use ${use.toLocaleString("en-IN")} credits`}</button>
      </div>
      {done && (
        <div className="ge-success" role="status">
          <svg className="pop" width="72" height="72" viewBox="0 0 84 84" aria-hidden="true"><circle cx="42" cy="42" r="40" fill="#34D399" /><path className="chk" d="M26 43 l11 11 l21 -23" fill="none" stroke="#04120d" strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" /></svg>
          <div><p className="ge-hd" style={{ fontSize: 20, margin: 0 }}>Request sent</p><p className="small muted" style={{ margin: 0 }}>{state?.message}</p></div>
        </div>
      )}
    </form>
  );
}
