"use client";

import { ActionForm, Submit } from "../forms";
import { claimGiftAction } from "@/app/actions/growth-engine";

type Gift = { id: string; kind: string; quantity: number; used: number; status: string; expires_at: string | Date; requests: { at: string; text: string }[] };
const label = (g: Gift) => g.kind === "change_requests" ? `${g.quantity} free website changes` : `${g.quantity} months of free maintenance`;
const day = (d: string | Date) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

/** The client's unlocked referral gifts, with claim / request-a-change forms. */
export function Gifts({ gifts }: { gifts: Gift[] }) {
  return (
    <div className="stack">
      {gifts.map((g) => (
        <div key={g.id} className="xmas-gift gold" style={{ gap: 12 }}>
          <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <strong style={{ fontSize: 18 }}>{label(g)}</strong>
            <span className="tiny faint">{g.status === "available" ? `Claim before ${day(g.expires_at)}` : g.status === "claimed" ? "Claimed: we'll be in touch" : g.status === "used" ? "All used" : g.status}</span>
          </div>
          {g.kind === "change_requests" && <span className="small muted">{g.quantity - g.used} of {g.quantity} changes left</span>}
          {g.status === "available" && (g.kind === "change_requests" ? (
            <ActionForm action={claimGiftAction.bind(null, g.id)} toast resetOnSuccess className="stack-sm">
              <label className="field"><span className="label">What would you like changed on your website?</span>
                <textarea name="text" className="textarea" required minLength={5} maxLength={1000} placeholder="e.g. Add our new menu page and update the opening hours." /></label>
              <div><Submit className="btn btn-gold">Send change request</Submit></div>
            </ActionForm>
          ) : (
            <ActionForm action={claimGiftAction.bind(null, g.id)} toast className="stack-sm">
              <label className="field"><span className="label">When should it start? (optional)</span>
                <input name="text" className="input" maxLength={200} placeholder="e.g. From February" /></label>
              <div><Submit className="btn btn-gold">Claim my free maintenance</Submit></div>
            </ActionForm>
          ))}
          {g.requests.length > 0 && <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>{g.requests.map((r, i) => <li key={i}>{day(r.at)}: {r.text}</li>)}</ul>}
        </div>
      ))}
    </div>
  );
}
