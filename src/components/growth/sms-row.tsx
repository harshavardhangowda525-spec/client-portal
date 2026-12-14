"use client";

import { useState, useTransition } from "react";
import { markSmsSentAction, smsOptOutAction } from "@/app/actions/growth-engine";
import { pushToast } from "@/components/forms";
import { Icon } from "@/components/icons";

/** sms: link that opens the phone's messages app with the number and text filled in (Android and iPhone). */
const smsHref = (phone: string, text: string) => {
  const d = phone.replace(/[^\d]/g, "");
  return `sms:+${d.length === 10 ? `91${d}` : d}?&body=${encodeURIComponent(text)}`;
};

export function SmsRow({ offerKey, r }: { offerKey: string; r: { client_id: string; business_name: string; owner_name: string; phone: string; text: string; sent: boolean } }) {
  const [sent, setSent] = useState(r.sent);
  const [gone, setGone] = useState(false);
  const [, start] = useTransition();
  const mark = (v: boolean) => { setSent(v); start(async () => { const x = await markSmsSentAction(offerKey, r.client_id, v); if (x && !x.ok) { setSent(!v); pushToast(x.error ?? "Couldn't save.", true); } }); };
  const stop = () => {
    if (!confirm(`${r.business_name} replied STOP? They won't get any offers again.`)) return;
    start(async () => { const x = await smsOptOutAction(r.client_id); if (x?.ok) setGone(true); pushToast(x?.error ?? x?.message ?? "Saved.", !x?.ok); });
  };
  if (gone) return null;
  return (
    <li className={`sms-row ${sent ? "done" : ""}`}>
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="small" style={{ fontWeight: 600 }}>{r.business_name} <span className="muted" style={{ fontWeight: 400 }}>· {r.owner_name}</span></div>
        <div className="tiny faint">{r.phone}</div>
        <details className="tiny"><summary className="faint">Message</summary><p className="sms-text">{r.text}</p></details>
      </div>
      {sent ? (
        <div className="row" style={{ gap: 6 }}>
          <span className="badge green"><Icon name="check" /> Texted</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => mark(false)}>Undo</button>
        </div>
      ) : (
        <div className="row" style={{ gap: 6 }}>
          <a className="btn btn-primary btn-sm" href={smsHref(r.phone, r.text)} onClick={() => mark(true)}><Icon name="chat" /> Send SMS</a>
          <button type="button" className="btn btn-ghost btn-sm" onClick={stop} title="They replied STOP">Opted out</button>
        </div>
      )}
    </li>
  );
}
