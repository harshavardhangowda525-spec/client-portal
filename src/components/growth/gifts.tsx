"use client";

import { ActionForm, Submit } from "../forms";
import { claimGiftAction } from "@/app/actions/growth-engine";
import { UPGRADES, giftName, monthsText } from "@/lib/rewards";

type Gift = { id: string; reason: string; extra_months: number; kind: string; quantity: number; used: number; status: string; expires_at: string | Date; requests: { at: string; text: string }[] };
const label = (g: Gift) => giftName(g.kind, g.quantity) + (g.extra_months ? ` + ${monthsText(g.extra_months)}` : "");
const why = (g: Gift) => g.reason === "friend" ? "Your welcome gift, because a client of ours recommended us" : g.reason === "milestone" ? "For sending us three clients this year" : "Thank you for your referral";
const day = (d: string | Date) => new Date(d).toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Kolkata" });

/** The client's unlocked referral gifts, with claim / request-a-change forms. */
export function Gifts({ gifts }: { gifts: Gift[] }) {
  return (
    <div className="stack">
      {gifts.map((g) => (
        <div key={g.id} className="ro-gift">
          <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
            <strong style={{ fontSize: 18 }}>{label(g)}</strong>
            <span className="tiny faint">{g.status === "available" ? `Claim before ${day(g.expires_at)}` : g.status === "claimed" ? "Claimed: we'll be in touch" : g.status === "used" ? "All used" : g.status}</span>
          </div>
          <span className="small muted">{why(g)}</span>
          {g.kind === "change_requests" && <span className="small muted">{g.quantity - g.used} of {g.quantity} changes left</span>}
          {g.status === "available" && (g.kind === "change_requests" ? (
            <ActionForm action={claimGiftAction.bind(null, g.id)} toast resetOnSuccess className="stack-sm">
              <label className="field"><span className="label">What would you like changed on your website?</span>
                <textarea name="text" className="textarea" required minLength={5} maxLength={1000} placeholder="e.g. Add our new menu page and update the opening hours." /></label>
              <div><Submit className="ro-p">Send change request</Submit></div>
            </ActionForm>
          ) : (
            <ActionForm action={claimGiftAction.bind(null, g.id)} toast className="stack-sm">
              <label className="field"><span className="label">When should it start? (optional)</span>
                <input name="text" className="input" maxLength={200} placeholder="e.g. From February" /></label>
              {g.kind === "upgrades" && <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="stack-sm"><legend className="label">Choose {g.quantity}</legend>
                {UPGRADES.map((u) => <label key={u.key} className="check"><input type="checkbox" name="upgrades[]" value={u.key} /> <span>{u.name}</span></label>)}</fieldset>}
              <div><Submit className="ro-p">{g.kind === "maintenance_months" ? "Claim my free maintenance" : "Claim my gift"}</Submit></div>
            </ActionForm>
          ))}
          {g.requests.length > 0 && <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>{g.requests.map((r, i) => <li key={i}>{day(r.at)}: {r.text}</li>)}</ul>}
        </div>
      ))}
    </div>
  );
}
