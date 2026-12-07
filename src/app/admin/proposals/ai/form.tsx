"use client";

import { useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { aiDraftProposalAction, transcribeProposalNoteAction } from "@/app/actions/proposals";
import { pushToast } from "@/components/forms";
import { Icon } from "@/components/icons";

type Opt = { id: string; business_name: string };
const STAGE: Record<string, string> = { enquiry_submitted: "new enquiry", verification_pending: "verifying", qualified: "qualified", call_scheduled: "call booked", call_completed: "call done", proposal_sent: "proposal sent", negotiation: "negotiation" };

export function AiDraftForm({ clients, leads, aiReady, initialLead, initialClient }: {
  clients: (Opt & { owner_name: string })[]; leads: (Opt & { contact_name: string | null; stage: string; service: string | null })[];
  aiReady: boolean; initialLead: string | null; initialClient: string | null;
}) {
  const router = useRouter();
  const [source, setSource] = useState<"lead" | "client">(initialClient ? "client" : initialLead || leads.length ? "lead" : "client");
  const [who, setWho] = useState(initialClient ?? initialLead ?? "");
  const [kind, setKind] = useState<"website" | "app" | "both">("website");
  const [notes, setNotes] = useState("");
  const [useLead, setUseLead] = useState(true);
  const [pending, start] = useTransition();
  const [rec, setRec] = useState<"idle" | "recording" | "sending">("idle");
  const [secs, setSecs] = useState(0);
  const mr = useRef<MediaRecorder | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  async function startRec() {
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") { pushToast("Voice recording isn't supported in this browser. Please type your notes.", true); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const type = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"].find((t) => MediaRecorder.isTypeSupported(t)) ?? "";
      const r = new MediaRecorder(stream, type ? { mimeType: type } : undefined);
      const chunks: Blob[] = [];
      r.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
      r.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (timer.current) clearInterval(timer.current);
        setRec("sending");
        const blob = new Blob(chunks, { type: r.mimeType || "audio/webm" });
        const fd = new FormData();
        fd.append("audio", new File([blob], `note.${(r.mimeType || "audio/webm").includes("mp4") ? "m4a" : "webm"}`, { type: blob.type }));
        const res = await transcribeProposalNoteAction(fd);
        setRec("idle");
        if (!res?.ok) { pushToast(res?.error ?? "Couldn't transcribe.", true); return; }
        const text = String(res.data?.text ?? "");
        setNotes((n) => (n ? `${n}\n${text}` : text));
        pushToast("Voice note added to your notes. Check it, then draft.");
      };
      mr.current = r; r.start(); setSecs(0); setRec("recording");
      timer.current = setInterval(() => setSecs((s) => { if (s + 1 >= 180) mr.current?.stop(); return s + 1; }), 1000);
    } catch { pushToast("Microphone access was blocked. Allow it in the browser, or type your notes.", true); }
  }

  function draft() {
    start(async () => {
      const res = await aiDraftProposalAction({ source, client_id: source === "client" ? who : null, lead_id: source === "lead" ? who : null, kind, notes, use_lead: useLead });
      if (!res?.ok) { pushToast(res?.error ?? "Couldn't draft.", true); return; }
      pushToast(res.message ?? "Draft ready.");
      router.push(`/admin/proposals/${res.data?.proposalId}/edit?ai=1`);
    });
  }

  const list = source === "lead" ? leads : clients;
  return (
    <section className="glass panel stack" aria-labelledby="who-h" style={{ gap: 18, minWidth: 0 }}>
      <h2 id="who-h" className="ge-hd" style={{ fontSize: 20, margin: 0 }}>Who is it for?</h2>
      <div className="form-grid">
        <fieldset className="field" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label">From</legend>
          <div className="seg-tools row" style={{ gap: 6 }}>
            <button type="button" className="btn btn-sm" aria-pressed={source === "lead"} onClick={() => { setSource("lead"); setWho(""); }}>A lead</button>
            <button type="button" className="btn btn-sm" aria-pressed={source === "client"} onClick={() => { setSource("client"); setWho(""); }}>A client</button>
          </div>
        </fieldset>
        <label className="field"><span className="label">{source === "lead" ? "Lead" : "Client"}</span>
          <select className="select" value={who} onChange={(e) => setWho(e.target.value)} required>
            <option value="">Choose…</option>
            {list.map((o) => <option key={o.id} value={o.id}>{o.business_name}{"stage" in o ? ` · ${STAGE[(o as { stage: string }).stage] ?? (o as { stage: string }).stage}` : ""}</option>)}
          </select>
        </label>
        <fieldset className="field full" style={{ border: 0, padding: 0, margin: 0 }}>
          <legend className="label">What are we building?</legend>
          <div className="seg-tools row" style={{ gap: 6, flexWrap: "wrap" }}>
            {([["website", "Website"], ["app", "Mobile app"], ["both", "Both"]] as const).map(([k, l]) => (
              <button key={k} type="button" className="btn btn-sm" aria-pressed={kind === k} onClick={() => setKind(k)}>{l}</button>
            ))}
          </div>
        </fieldset>
        <label className="field full"><span className="label">Your notes from the call</span>
          <textarea className="textarea" rows={8} maxLength={8000} value={notes} onChange={(e) => setNotes(e.target.value)}
            placeholder="e.g. Wants a 5-page website with online appointment booking and WhatsApp enquiries. Has a logo, needs help with photos. Live before 15 Jan. Asked about monthly upkeep." />
        </label>
        <div className="full row" style={{ gap: 12, flexWrap: "wrap", alignItems: "center" }}>
          {rec === "recording"
            ? <button type="button" className="btn" onClick={() => mr.current?.stop()} style={{ borderColor: "rgba(239,68,68,.6)" }}><Icon name="mic" /> Stop · {Math.floor(secs / 60)}:{String(secs % 60).padStart(2, "0")}</button>
            : <button type="button" className="btn" onClick={startRec} disabled={!aiReady || rec === "sending"}><Icon name="mic" /> {rec === "sending" ? "Turning speech into text…" : "Record a voice note"}</button>}
          <span className="tiny faint">Up to 3 minutes. The text is added above for you to check; the audio isn&apos;t kept.</span>
        </div>
        {source === "lead" && <label className="full row small" style={{ gap: 10, minHeight: 44 }}><input type="checkbox" checked={useLead} onChange={(e) => setUseLead(e.target.checked)} /> Also use the lead&apos;s enquiry, call notes and lead notes</label>}
      </div>
      <div className="row" style={{ gap: 14, flexWrap: "wrap", borderTop: "1px solid var(--border)", paddingTop: 14 }}>
        <button type="button" className="btn btn-primary" onClick={draft} disabled={pending || !who || rec !== "idle"}>
          <Icon name="sparkle" /> {pending ? "Drafting…" : "Draft my proposal"}
        </button>
        <span className="tiny faint">Usually ready in about 10 seconds. Saved as a draft — nothing is sent.</span>
      </div>
    </section>
  );
}
