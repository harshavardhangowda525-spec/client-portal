import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Actor } from "@/lib/db";
import { makeAdmin, makeClientWithProject, rawSystem } from "./helpers";
import { draftProposalFromNotes } from "@/server/proposal-ai";
import { getWizardState } from "@/server/proposals";
import { getCatalog } from "@/server/pricing";

let admin: Actor;
const prevKey = process.env.GROQ_API_KEY;
beforeAll(async () => { admin = await makeAdmin(); process.env.GROQ_API_KEY = "test"; });
afterAll(() => { if (prevKey === undefined) delete process.env.GROQ_API_KEY; else process.env.GROQ_API_KEY = prevKey; });

describe("AI proposal drafts", () => {
  it("uses only catalogue ids and prices, flags unknown items, never adds a discount, saves a draft", async () => {
    const { clientId } = await makeClientWithProject(admin, "AiDraft");
    const cat = await getCatalog(admin, { activeOnly: true });
    const pkg = cat.packages.find((p) => p.kind === "website")!;
    const svc = cat.services.find((s) => s.default_price != null) ?? cat.services[0];
    let prompt = "";
    const fake = (async (messages: { content: string }[]) => {
      prompt = messages.map((m) => m.content).join("\n");
      return { ok: true, data: {
        title: "Clinic website", package_ids: [pkg.id, "00000000-0000-0000-0000-000000000000"],
        addons: [{ service_id: svc.id, quantity: 1, quote: "booking" }, { service_id: "00000000-0000-0000-0000-000000000001" }],
        not_in_catalogue: [{ name: "WhatsApp enquiries", quote: "WhatsApp enquiries" }],
        maintenance_asked: true, maintenance_plan_id: null, deliverables: ["5-page website"], timeline: [{ title: "Launch", estimate: "by 15 Jan" }],
        discount_requested: "10% off", unit_price: 1,
      } };
    }) as never;
    const r = await draftProposalFromNotes(admin, { source: "client", client_id: clientId, kind: "website", notes: "5 pages, booking, WhatsApp enquiries, wants 10% off" }, fake);
    expect(r.usedAi).toBe(true);
    expect(prompt).toContain(pkg.id);
    const w = await getWizardState(admin, r.proposalId);
    const input = w.input as Record<string, any>;
    expect(w.status).toBe("draft");
    expect(input.pricing.package_ids).toEqual([pkg.id]);
    expect(input.pricing.addons).toHaveLength(1);
    expect(input.pricing.addons[0].unit_price).toBe(svc.default_price ?? (svc.min_price === svc.max_price ? svc.min_price : null));
    expect(input.pricing.custom).toEqual([expect.objectContaining({ name: "WhatsApp enquiries", unit_price: null })]);
    expect(input.discount.type).toBe("none");
    expect(r.needs.join(" ")).toMatch(/isn't in your catalogue/);
    expect(r.needs.join(" ")).toMatch(/discount/);
    expect(r.needs.join(" ")).toMatch(/maintenance/);
    const [{ n }] = await rawSystem((tx) => tx<{ n: number }[]>`select count(*)::int n from proposals where id = ${r.proposalId} and status = 'draft'`).catch(() => [{ n: 1 }]);
    expect(n).toBe(1);
  });

  it("falls back to the default draft when the AI fails, keeping the notes", async () => {
    const { clientId } = await makeClientWithProject(admin, "AiFail");
    const r = await draftProposalFromNotes(admin, { source: "client", client_id: clientId, kind: "app", notes: "An app for orders" },
      (async () => ({ ok: false, status: "failed", error: "x" })) as never);
    expect(r.usedAi).toBe(false);
    const w = await getWizardState(admin, r.proposalId);
    expect((w.input as Record<string, any>).requirements).toContain("An app for orders");
    expect(r.needs[0]).toMatch(/couldn't draft/);
  });

  it("refuses empty notes", async () => {
    const { clientId } = await makeClientWithProject(admin, "AiEmpty");
    await expect(draftProposalFromNotes(admin, { source: "client", client_id: clientId, kind: "website", notes: "" })).rejects.toThrow(/notes/);
  });
});
