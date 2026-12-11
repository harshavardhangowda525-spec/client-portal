import Link from "next/link";
import { requireAdmin } from "@/lib/session";
import { aiDraftOptions } from "@/server/proposal-ai";
import { Icon } from "@/components/icons";
import { AiDraftForm } from "./form";

export const metadata = { title: "Draft a proposal from notes" };
export const dynamic = "force-dynamic";

export default async function AiDraftPage({ searchParams }: { searchParams: Promise<{ lead?: string; client?: string }> }) {
  const actor = await requireAdmin();
  const [o, sp] = await Promise.all([aiDraftOptions(actor), searchParams]);
  return (
    <div className="stack" style={{ gap: 22 }}>
      <header className="ge-head">
        <div style={{ maxWidth: 680 }}>
          <span className="ge-kicker">Proposals · New with AI</span>
          <h1 className="ge-title" style={{ fontSize: "clamp(28px,3.4vw,40px)" }}>Draft a proposal from your notes</h1>
          <p className="small muted" style={{ margin: 0 }}>Paste or speak what the client said. AI builds the draft from your own price list, then you check it and send.</p>
        </div>
        <Link className="small" href="/admin/proposals/new">Use the full 8-step wizard instead</Link>
      </header>
      {!o.aiReady && <div className="glass panel small" role="status" style={{ borderColor: "rgba(251,191,36,.45)" }}><Icon name="alert" /> AI isn&apos;t set up (GROQ_API_KEY), so you&apos;ll get your default draft with your notes copied in, and voice notes are off.</div>}
      <div className="ai-draft-grid">
        <AiDraftForm clients={o.clients} leads={o.leads} aiReady={o.aiReady} initialLead={sp.lead ?? null} initialClient={sp.client ?? null} />
        <aside className="stack" style={{ gap: 16 }}>
          <section className="glass panel stack-sm" aria-labelledby="fill-h">
            <h2 id="fill-h" className="ge-hd" style={{ fontSize: 17, margin: 0 }}>AI fills in</h2>
            <ul className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
              <li>Package and add-ons from your catalogue</li><li>Scope, deliverables and what the client provides</li>
              <li>Timeline and milestones</li><li>Payment schedule from your templates</li><li>Maintenance plan, if they asked about upkeep</li>
            </ul>
          </section>
          <section className="glass panel stack-sm" aria-labelledby="rule-h">
            <h2 id="rule-h" className="ge-hd" style={{ fontSize: 17, margin: 0 }}>Always your rules</h2>
            <ul className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>
              <li>Prices, tax and terms come only from Pricing configuration.</li><li>Anything not in your catalogue is flagged for you to price.</li>
              <li>No discount is added unless you set one.</li><li>Nothing reaches the client until you press Send.</li>
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
