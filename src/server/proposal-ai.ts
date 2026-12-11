import { z } from "zod";
import { withDb, assertAdmin, type Actor } from "./core";
import { parse, text, optText, uuid } from "./validate";
import { chatJson, aiConfigured, transcribe } from "./ai";
import { getCatalog } from "./pricing";
import { saveProposal } from "./proposals";
import { newWizardState, type WizardState, type Catalog } from "@/app/admin/proposals/wizard-state";
import { AppError } from "@/lib/errors";

/**
 * AI proposal drafts. The admin's notes (typed, spoken or from a lead) become an ordinary proposal DRAFT.
 * Guardrails: the AI only picks catalogue ids; every price comes from Pricing configuration (a service without a fixed
 * price is left for the admin to quote); anything outside the catalogue becomes an unpriced custom item; discounts are
 * never applied; nothing is sent. The server recalculates totals on save as for any proposal.
 */
const KIND_TO_TYPE = { website: "website", app: "cross_platform_app", both: "website_app" } as const;
const PLATFORMS = { website: ["web"], app: ["android", "ios"], both: ["web", "android", "ios"] } as const;

const inputSchema = z.object({
  source: z.enum(["client", "lead"]),
  client_id: z.string().optional().nullable(),
  lead_id: z.string().optional().nullable(),
  kind: z.enum(["website", "app", "both"]),
  notes: optText(8000),
  use_lead: z.boolean().optional().default(true),
});

type AiDraft = {
  title?: string; package_ids?: string[]; addons?: { service_id?: string; quantity?: number; quote?: string }[];
  not_in_catalogue?: { name?: string; quote?: string }[]; maintenance_plan_id?: string | null; maintenance_asked?: boolean;
  deliverables?: string[]; pages_screens?: string[]; features?: string[]; client_responsibilities?: string[];
  timeline?: { title?: string; estimate?: string }[]; target_launch_date?: string | null; template_id?: string | null;
  executive_summary?: string; objectives?: string; assumptions?: string[]; discount_requested?: string | null; pages?: number | null;
};

export type DraftResult = { proposalId: string; usedAi: boolean; needs: string[] };

const strs = (a: unknown, max = 300, n = 20) => (Array.isArray(a) ? a : []).filter((s): s is string => typeof s === "string" && !!s.trim()).slice(0, n).map((s) => s.trim().slice(0, max));

export async function aiDraftOptions(actor: Actor) {
  assertAdmin(actor);
  return withDb(actor, async (tx) => ({
    clients: await tx<{ id: string; business_name: string; owner_name: string }[]>`select id, business_name, owner_name from client_profiles order by business_name limit 500`,
    leads: await tx<{ id: string; business_name: string; contact_name: string | null; stage: string; service: string | null }[]>`
      select id, business_name, contact_name, stage, service from leads where stage not in ('won', 'lost', 'disqualified') order by created_at desc limit 100`,
    aiReady: aiConfigured(),
  }));
}

export async function transcribeNote(actor: Actor, audio: { data: Buffer; type: string; name: string }) {
  assertAdmin(actor);
  if (audio.data.length > 15 * 1024 * 1024) throw new AppError("That recording is too long. Keep it under 3 minutes.");
  const r = await transcribe(audio, {});
  if (!r.ok) throw new AppError(r.status === "not_configured" ? "Voice notes need the AI key (GROQ_API_KEY)." : "We couldn't turn that recording into text. Please try again or type your notes.");
  return r.data.text.trim();
}

export async function draftProposalFromNotes(actor: Actor, raw: unknown, ai = chatJson): Promise<DraftResult> {
  assertAdmin(actor);
  const d = parse(inputSchema, raw);
  const catalog = (await getCatalog(actor, { activeOnly: true })) as unknown as Catalog;
  const state: WizardState = newWizardState(catalog, actor.userId);
  const context: string[] = [];
  let who = "";

  await withDb(actor, async (tx) => {
    if (d.source === "client") {
      const id = parse(uuid, d.client_id ?? "");
      const [c] = await tx<{ id: string; business_name: string; owner_name: string; email: string; phone: string | null; business_category: string | null }[]>`
        select id, business_name, owner_name, email, phone, business_category from client_profiles where id = ${id}`;
      if (!c) throw new AppError("Please choose a client.");
      state.client = { mode: "existing", client_id: c.id };
      state.contact = { name: c.owner_name, email: c.email, phone: c.phone };
      state.business_category = c.business_category;
      who = `${c.business_name} (${c.business_category ?? "category not set"})`;
    } else {
      const id = parse(uuid, d.lead_id ?? "");
      const [l] = await tx<{ id: string; client_id: string | null; business_name: string; contact_name: string | null; email: string | null; phone: string | null;
        business_category: string | null; service: string | null; problem: string | null; budget_range: string | null }[]>`
        select id, client_id, business_name, contact_name, email, phone, business_category, service, problem, budget_range from leads where id = ${id}`;
      if (!l) throw new AppError("Please choose a lead.");
      if (l.client_id) {
        const [c] = await tx<{ owner_name: string; email: string; phone: string | null }[]>`select owner_name, email, phone from client_profiles where id = ${l.client_id}`;
        state.client = { mode: "existing", client_id: l.client_id };
        state.contact = { name: c.owner_name, email: c.email, phone: c.phone };
      } else {
        if (!l.email) throw new AppError("This lead has no email address yet. Add one on the lead first.");
        const owner = l.contact_name || l.business_name;
        state.client = { mode: "new", business_name: l.business_name, owner_name: owner, email: l.email, phone: l.phone, business_category: l.business_category };
        state.contact = { name: owner, email: l.email, phone: l.phone };
      }
      state.business_category = l.business_category;
      who = `${l.business_name} (${l.business_category ?? "category not set"})`;
      if (d.use_lead) {
        if (l.problem) context.push(`Enquiry: ${l.problem}`);
        if (l.service) context.push(`Service asked for: ${l.service}`);
        if (l.budget_range) context.push(`Budget range on the enquiry: ${l.budget_range}`);
        const calls = await tx<{ notes: string }[]>`select notes from discovery_calls where lead_id = ${l.id} and notes is not null order by starts_at desc limit 3`;
        const notes = await tx<{ body: string }[]>`select body from lead_activities where lead_id = ${l.id} and kind in ('note', 'call') and body is not null order by created_at desc limit 8`;
        for (const c of calls) context.push(`Call notes: ${c.notes}`);
        for (const n of notes) context.push(`Note: ${n.body}`);
      }
    }
  });

  const notes = [d.notes, ...context].filter(Boolean).join("\n").slice(0, 10000);
  if (!notes.trim()) throw new AppError("Add your notes (type or record them) so there is something to draft from.");

  state.project_type = KIND_TO_TYPE[d.kind];
  state.scope_details.platforms = [...PLATFORMS[d.kind]];
  state.requirements = notes;
  const pkKind = d.kind === "website" ? ["website"] : d.kind === "app" ? ["app"] : ["website", "app"];
  const packages = catalog.packages.filter((p) => p.is_active && pkKind.includes(p.kind));
  state.pricing.package_ids = pkKind.map((k) => packages.find((p) => p.kind === k)?.id).filter((x): x is string => !!x);
  if (catalog.templates[0]) state.milestones = catalog.templates[0].items.map((m) => ({ ...m }));
  state.title = `${who.replace(/ \(.*$/, "")} — ${d.kind === "website" ? "Website" : d.kind === "app" ? "Mobile app" : "Website and app"}`;

  const needs: string[] = [];
  let usedAi = false;
  const res = aiConfigured() ? await ai<AiDraft>([
    { role: "system", content: [
      "You prepare a DRAFT proposal for Infinity Web & Apps from an admin's notes. Reply with one JSON object only.",
      "Use ONLY ids from the catalogue below. Never invent prices, ids or discounts. Anything the client wants that is not in the catalogue goes in not_in_catalogue.",
      "For each choice give `quote`: the exact short phrase from the notes that justifies it.",
      "Keys: title, package_ids[], addons[{service_id, quantity, quote}], not_in_catalogue[{name, quote}], maintenance_asked (bool), maintenance_plan_id|null,",
      "pages (number|null), pages_screens[], features[], deliverables[], client_responsibilities[], timeline[{title, estimate}], target_launch_date (YYYY-MM-DD|null),",
      "template_id|null, executive_summary, objectives, assumptions[], discount_requested (string|null: only if the notes ask for a discount).",
      `Today is ${new Date().toISOString().slice(0, 10)}. Project kind: ${d.kind}.`,
      "CATALOGUE:",
      JSON.stringify({
        packages: packages.map((p) => ({ id: p.id, kind: p.kind, name: p.name, includes: p.items.map((i) => i.name) })),
        services: catalog.services.filter((s) => s.is_active).map((s) => ({ id: s.id, category: s.category, name: s.name, unit: s.unit })),
        maintenance_plans: catalog.plans.filter((p) => p.is_active && pkKind.includes(p.kind)).map((p) => ({ id: p.id, kind: p.kind, name: p.name })),
        payment_templates: catalog.templates.map((t) => ({ id: t.id, name: t.name })),
      }),
    ].join("\n") },
    { role: "user", content: `Client: ${who}\nNotes:\n${notes}` },
  ], { operation: "proposal_draft", maxTokens: 1800 }) : null;

  if (res?.ok) {
    usedAi = true;
    const a = res.data;
    if (typeof a.title === "string" && a.title.trim()) state.title = a.title.trim().slice(0, 200);
    const pk = strs(a.package_ids).filter((id) => packages.some((p) => p.id === id));
    if (pk.length) state.pricing.package_ids = [...new Set(pk)].slice(0, 2);
    for (const x of (Array.isArray(a.addons) ? a.addons : []).slice(0, 20)) {
      const s = catalog.services.find((v) => v.is_active && v.id === x?.service_id);
      if (!s || state.pricing.addons.some((y) => y.service_id === s.id)) continue;
      const fixed = s.default_price ?? (s.min_price != null && s.min_price === s.max_price ? s.min_price : null);
      state.pricing.addons.push({ service_id: s.id, name: s.name, description: s.description, unit: s.unit, quantity: Math.min(100, Math.max(1, Math.round(Number(x.quantity) || 1))),
        unit_price: fixed, range_min: s.min_price, range_max: s.max_price, open_ended: s.open_ended });
      if (fixed == null) needs.push(`Enter your quoted price for “${s.name}”${s.min_price != null ? ` (range in your catalogue)` : ""}.`);
    }
    for (const x of (Array.isArray(a.not_in_catalogue) ? a.not_in_catalogue : []).slice(0, 10)) {
      if (typeof x?.name !== "string" || !x.name.trim()) continue;
      state.pricing.custom.push({ name: x.name.trim().slice(0, 300), description: typeof x.quote === "string" ? `From your notes: “${x.quote.slice(0, 300)}”` : null, quantity: 1, unit_price: null });
      needs.push(`“${x.name.trim()}” isn't in your catalogue — enter a price or remove it.`);
    }
    if (state.pricing.custom.length || state.pricing.addons.length) state.pricing.mode = state.pricing.package_ids.length ? "package" : "itemized";
    const plan = catalog.plans.find((p) => p.is_active && p.id === a.maintenance_plan_id);
    if (plan) {
      state.maintenance = { plan_id: plan.id, name: plan.name, kind: plan.kind, billing: "monthly", monthly_price: plan.monthly_price, annual_price: plan.annual_price,
        included_hours: plan.included_hours, bug_fix_coverage: plan.bug_fix_coverage, update_frequency: plan.update_frequency, backup_monitoring: plan.backup_monitoring,
        support_channel: plan.support_channel, response_time: plan.response_time, exclusions: plan.exclusions };
      needs.push(`Check the maintenance plan (“${plan.name}”).`);
    } else if (a.maintenance_asked) needs.push("They asked about maintenance — choose a plan in step 5, or leave it out.");
    const tpl = catalog.templates.find((t) => t.id === a.template_id);
    if (tpl) state.milestones = tpl.items.map((m) => ({ ...m }));
    if (typeof a.pages === "number" && a.pages > 0 && a.pages < 500) state.scope_details.pages = Math.round(a.pages);
    state.scope.pages_screens = strs(a.pages_screens);
    state.scope.features = strs(a.features, 500);
    state.scope.deliverables = strs(a.deliverables, 500);
    state.scope.client_responsibilities = strs(a.client_responsibilities, 500);
    state.scope.assumptions = strs(a.assumptions, 500);
    state.scope.milestones = (Array.isArray(a.timeline) ? a.timeline : []).filter((m) => typeof m?.title === "string" && m.title.trim()).slice(0, 12)
      .map((m) => ({ title: m.title!.trim().slice(0, 200), estimate: typeof m.estimate === "string" ? m.estimate.slice(0, 200) : null }));
    if (typeof a.objectives === "string") state.scope.objectives = a.objectives.slice(0, 5000);
    if (typeof a.executive_summary === "string") state.executive_summary = a.executive_summary.slice(0, 10000);
    if (typeof a.target_launch_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(a.target_launch_date) && a.target_launch_date >= new Date().toISOString().slice(0, 10)) state.target_launch_date = a.target_launch_date;
    if (typeof a.discount_requested === "string" && a.discount_requested.trim()) needs.push(`Your notes mention a discount (“${a.discount_requested.trim().slice(0, 120)}”). None was added — set one in step 7 if you agree.`);
  } else {
    needs.push(aiConfigured() ? "The AI couldn't draft this time, so this is your default draft with your notes under Requirements. Fill it in or try again." : "AI isn't set up (GROQ_API_KEY), so this is your default draft with your notes under Requirements.");
  }
  if (!state.pricing.package_ids.length && !state.pricing.addons.length && !state.pricing.custom.length) needs.push("No package matched — choose one in step 2.");
  needs.push("Check the payment schedule adds up to the total before sending.");

  state.internal_notes = [`AI draft from notes (${new Date().toISOString().slice(0, 10)}). Before sending:`, ...needs.map((n) => `• ${n}`)].join("\n").slice(0, 10000);
  const saved = await saveProposal(actor, null, state);
  return { proposalId: saved.proposalId, usedAi, needs };
}
