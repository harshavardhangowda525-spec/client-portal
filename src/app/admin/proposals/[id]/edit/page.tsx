import Link from "next/link";
import { notFound } from "next/navigation";
import { requireAdmin } from "@/lib/session";
import { getCatalog } from "@/server/pricing";
import { listAdmins, listClients } from "@/server/clients";
import { getWizardState } from "@/server/proposals";
import { PageHead, ProposalBadge } from "@/components/ui";
import { ActionButton } from "@/components/forms";
import { reviseProposalAction } from "@/app/actions/proposals";
import { AppError } from "@/lib/errors";
import { ProposalWizard } from "../../wizard";
import type { WizardState } from "../../wizard-state";

export const metadata = { title: "Edit proposal" };
export const dynamic = "force-dynamic";

export default async function EditProposal({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ step?: string; ai?: string }> }) {
  const actor = await requireAdmin();
  const { id } = await params;
  const { step, ai } = await searchParams;
  let w: Awaited<ReturnType<typeof getWizardState>>;
  try { w = await getWizardState(actor, id); } catch (e) { if (e instanceof AppError) notFound(); throw e; }
  if (w.locked) {
    return (
      <div className="narrow-wrap">
        <PageHead eyebrow={<Link href={`/admin/proposals/${id}`}>{w.number}</Link>} title="This version is locked" />
        <div className="glass panel stack">
          <p className="muted">Version {w.versionNo} is <ProposalBadge status={w.status} /> and cannot be edited. Create a revised version — the client will need to approve it again.</p>
          <div className="row"><ActionButton action={reviseProposalAction.bind(null, id)} className="btn btn-primary">Create revised version</ActionButton>
            <Link className="btn" href={`/admin/proposals/${id}`}>Back to proposal</Link></div>
        </div>
      </div>
    );
  }
  const [catalog, clients, admins] = await Promise.all([getCatalog(actor), listClients(actor), listAdmins(actor)]);
  const notes = String((w.input as { internal_notes?: string | null }).internal_notes ?? "");
  const aiNeeds = ai === "1" && notes.startsWith("AI draft from notes") ? notes.split("\n").filter((l) => l.startsWith("• ")).map((l) => l.slice(2)) : [];
  return (
    <>
      <PageHead eyebrow={<Link href={`/admin/proposals/${id}`}>{w.number}</Link>} title={ai === "1" ? "Check your AI draft" : `Edit proposal · version ${w.versionNo}`}
        sub={ai === "1" ? "Drafted from your notes with your own prices. Every step can be edited; nothing is sent until you send it." : undefined} />
      {aiNeeds.length > 0 && (
        <section className="glass panel stack-sm" aria-labelledby="needs-h" style={{ borderColor: "rgba(242,198,109,.5)", background: "rgba(242,198,109,.06)", marginBottom: 18 }}>
          <h2 id="needs-h" className="ge-hd" style={{ fontSize: 17, margin: 0, color: "#F6D58E" }}>{aiNeeds.length} {aiNeeds.length === 1 ? "thing needs" : "things need"} you before sending</h2>
          <ul className="small" style={{ margin: 0, paddingLeft: 18, lineHeight: 1.7 }}>{aiNeeds.map((n) => <li key={n}>{n}</li>)}</ul>
          <p className="tiny faint" style={{ margin: 0 }}>This list is kept in the proposal&apos;s internal notes (never shown to the client).</p>
        </section>
      )}
      <ProposalWizard catalog={catalog} clients={clients} admins={admins} initial={w.input as unknown as WizardState} proposalId={id} number={w.number}
        initialStep={Math.min(Math.max(Number(step ?? (ai === "1" ? 7 : 0)) || 0, 0), 7)} />
    </>
  );
}
