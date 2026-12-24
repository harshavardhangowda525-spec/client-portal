"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { websiteCheckAction } from "@/app/actions/referrals";
import { EnquiryForm } from "@/components/referrals/public-forms";

type Item = { key: string; label: string; status: "pass" | "warn" | "fail"; detail: string; fix?: string };
type Report = { id: string; url: string; host: string; score: number; items: Item[] };

const MARK = { pass: "✓", warn: "!", fail: "✕" } as const;
const TONE = { pass: "var(--green, #2fbf71)", warn: "var(--amber, #f0b429)", fail: "var(--red, #ef5d5d)" } as const;

/** The free website check on /start: score a site, then turn the fixes straight into a pre-filled enquiry. */
export function WebsiteCheck({ services, channel }: { services: string[]; channel: string | null }) {
  const [state, action, pending] = useActionState(websiteCheckAction, null);
  const [wantHelp, setWantHelp] = useState(false);
  const out = useRef<HTMLDivElement>(null);
  const report = state?.ok ? (state.data as unknown as Report) : null;
  useEffect(() => { if (report) { setWantHelp(false); out.current?.focus(); } }, [report?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  const problems = report?.items.filter((i) => i.status !== "pass") ?? [];
  const tone = !report ? "" : report.score >= 80 ? TONE.pass : report.score >= 55 ? TONE.warn : TONE.fail;
  const summary = report ? `Website check for ${report.host}: ${report.score}/100.\nWhat to fix:\n${problems.map((p) => `- ${p.label}: ${p.fix ?? p.detail}`).join("\n")}`.slice(0, 4900) : "";

  return (
    <div className="stack">
      <form action={action} className="wc-form" noValidate>
        <label className="field grow" style={{ margin: 0 }}><span className="label">Your website address</span>
          <input name="url" className="input" inputMode="url" autoComplete="url" placeholder="e.g. mybusiness.in" required maxLength={500} /></label>
        <button className="btn ge-btn-p" disabled={pending} aria-busy={pending}>{pending ? "Checking… (up to 10 s)" : "Check my website free"}</button>
      </form>
      {state && !state.ok && <p role="alert" className="small" style={{ color: TONE.fail, margin: 0 }}>{state.error}</p>}

      {report && (
        <div ref={out} tabIndex={-1} className="stack" aria-live="polite" style={{ outline: "none" }}>
          <div className="wc-head">
            <div className="wc-score" style={{ ["--wc" as string]: tone, ["--p" as string]: report.score } as React.CSSProperties} role="img" aria-label={`Score ${report.score} out of 100`}>
              <span>{report.score}</span><small>/100</small></div>
            <div className="grow">
              <strong style={{ fontSize: 18 }}>{report.host}</strong>
              <div className="small muted">{problems.length === 0 ? "Excellent — your site gets the basics right." : `${problems.length} thing${problems.length === 1 ? "" : "s"} could be costing you customers.`}</div>
            </div>
          </div>
          <ul className="wc-list">
            {[...report.items].sort((a, b) => ["fail", "warn", "pass"].indexOf(a.status) - ["fail", "warn", "pass"].indexOf(b.status)).map((i) => (
              <li key={i.key}>
                <span className="wc-mark" style={{ background: TONE[i.status] }} aria-label={i.status === "pass" ? "Good" : i.status === "warn" ? "Could be better" : "Needs fixing"}>{MARK[i.status]}</span>
                <div><strong className="small">{i.label}</strong><div className="small muted">{i.detail}</div>{i.fix && <div className="tiny faint">Fix: {i.fix}</div>}</div>
              </li>
            ))}
          </ul>
          {!wantHelp ? (
            <div className="ge-welcome" style={{ flexWrap: "wrap" }}>
              <span className="grow"><strong>{problems.length ? "Want these fixed?" : "Want more enquiries from it?"}</strong> We&apos;ll walk you through the report on a free call, no obligation.</span>
              <button type="button" className="btn ge-btn-p" onClick={() => setWantHelp(true)}>Get a free fix plan</button>
            </div>
          ) : (
            <div className="stack-sm">
              <h3 className="ge-hd" style={{ fontSize: 18, margin: 0 }}>Get your free fix plan</h3>
              <EnquiryForm token={null} services={services} channel={channel ?? "website_check"} checkId={report.id}
                defaults={{ service: problems.length ? "Website" : "Not sure yet", problem: summary }} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
