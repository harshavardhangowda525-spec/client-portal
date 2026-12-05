"use client";

import { useRef, useState } from "react";
import { publicConsultAction } from "@/app/actions/referrals";

type Msg = { role: "user" | "assistant"; content: string; services?: { slug: string; name: string; summary: string; price_label: string | null }[] };
const STARTERS = ["I run a clinic and miss appointment calls", "We want to sell online", "Our billing is all on spreadsheets", "We need more customers from Google"];

/** Stateless AI consultant: the conversation stays in this browser tab; nothing typed here is stored. */
export function Consultant({ token }: { token: string }) {
  const [msgs, setMsgs] = useState<Msg[]>([{ role: "assistant", content: "Hi! Tell me about your business and what slows you down. I'll suggest which of our services could help." }]);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);

  async function send(q: string) {
    const content = q.trim();
    if (!content || busy) return;
    const next: Msg[] = [...msgs, { role: "user", content }];
    setMsgs(next); setText(""); setBusy(true); setErr(null);
    queueMicrotask(() => list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }));
    const r = await publicConsultAction(token, next.slice(-12).map(({ role, content }) => ({ role, content })));
    setBusy(false);
    if (!r.ok) { setErr(r.error); return; }
    setMsgs((m) => [...m, { role: "assistant", content: r.reply, services: r.services }]);
    queueMicrotask(() => list.current?.scrollTo({ top: list.current.scrollHeight, behavior: "smooth" }));
  }

  return (
    <div className="ge-chat">
      <div className="ge-chat-list" ref={list} aria-live="polite">
        {msgs.map((m, i) => (
          <div key={i} className={`ge-bubble ${m.role}`}>
            <p style={{ margin: 0, whiteSpace: "pre-wrap" }}>{m.content}</p>
            {m.services && m.services.length > 0 && (
              <div className="stack-sm" style={{ marginTop: 10 }}>
                {m.services.map((s) => <div key={s.slug} className="ge-svc"><strong className="small">{s.name}</strong><span className="tiny muted">{s.summary}</span><span className="tiny faint">{s.price_label ?? "Quote on request"}</span></div>)}
                <a href="#enquiry" className="btn btn-sm ge-btn-p" style={{ alignSelf: "flex-start", minHeight: 36 }}>Get a free consultation</a>
              </div>
            )}
          </div>
        ))}
        {busy && <div className="ge-bubble assistant" aria-label="Typing"><span className="ge-typing"><i /><i /><i /></span></div>}
      </div>
      {msgs.length === 1 && <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>{STARTERS.map((s) => <button key={s} type="button" className="pill" onClick={() => send(s)}>{s}</button>)}</div>}
      {err && <div className="notice warn small" role="alert">{err}</div>}
      <form className="row" style={{ gap: 8 }} onSubmit={(e) => { e.preventDefault(); void send(text); }}>
        <label className="sr-only" htmlFor="ge-q">Your question</label>
        <input id="ge-q" className="input" style={{ flex: 1 }} value={text} onChange={(e) => setText(e.target.value)} maxLength={1500} placeholder="Describe your business or problem…" autoComplete="off" />
        <button className="btn ge-btn-p" disabled={busy || !text.trim()}>Ask</button>
      </form>
      <p className="tiny faint" style={{ margin: 0 }}>Suggestions only. Prices and timelines come from our team after a short call. Please don&apos;t share personal or payment details here.</p>
    </div>
  );
}
