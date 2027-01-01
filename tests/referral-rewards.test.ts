import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Actor } from "@/lib/db";
import { makeAdmin, makeClientWithProject, rawSystem, uniq } from "./helpers";
import * as RF from "@/server/referrals";
import * as PUB from "@/server/referral-public";
import * as RR from "@/server/referral-rewards";
import * as XS from "@/server/seasonal";
import * as GE from "@/server/growth-engine";
import * as C from "@/server/clients";
import * as B from "@/server/billing";
import { istToday, addDays } from "@/lib/dates";

let admin: Actor;
let saved: { key: string; value: unknown }[];
const settings = (over: Record<string, unknown> = {}) => ({ enabled: true, early_on: true, starts_on: istToday(), ends_on: addDays(istToday(), 30), claim_months: 6,
  from: [10_000, 20_000, 40_000, 100_000], months: [0, 1, 2, 3], ...over });
type Row = Record<string, any>;
const giftsOf = (clientId: string) => rawSystem((tx) => tx<Row[]>`select * from referral_gifts where referrer_client_id = ${clientId} order by created_at`);
const gift = async (clientId: string, reason: string) => (await giftsOf(clientId)).find((g) => g.reason === reason);

/** A friend enquires through the referrer's link, becomes a client and gets a project worth `value` (accepted proposal). */
async function refer(ref: { client: Actor }, label: string, value: number | null) {
  const link = await RF.getOrCreateLink(ref.client);
  const email = `${uniq("friend")}@example.test`;
  await PUB.submitEnquiry(link.token, { business_name: `${label} Friend Co`, contact_name: "Friend", email, service: "Website", problem: "We need a new website for our shop.",
    preferred_contact: "phone", consent: true, website: "", started_at: Date.now() - 10_000 }, { ip: `198.51.${Math.floor(Math.random() * 200)}.${Math.floor(Math.random() * 200)}` });
  const [lead] = await rawSystem((tx) => tx<{ id: string }[]>`select id from leads where lower(email) = ${email}`);
  const clientId = await RF.convertLeadToClient(admin, lead.id);
  const projectId = await C.createProject(admin, clientId, { name: `${label} site`, project_type: "website", start_date: "2026-10-01", target_delivery_date: "2026-11-15" });
  if (value != null) await rawSystem(async (tx) => {
    const [p] = await tx<{ id: string }[]>`insert into proposals (number, client_id, project_id, title, project_type) values (${uniq("P")}, ${clientId}, ${projectId}, 'Website', 'website') returning id`;
    await tx`insert into proposal_versions (proposal_id, client_id, version_no, status, content, pricing_mode, total, valid_until, accepted_at) values (${p.id}, ${clientId}, 1, 'accepted', '{}', 'package', ${value}, current_date + 30, now())`;
  });
  const pay = async (amount: number) => {
    const inv = await B.createInvoice(admin, projectId, { title: "Part", amount });
    await B.issueInvoice(admin, inv);
    return B.recordPayment(admin, projectId, { invoice_id: inv, amount, method: "upi", paid_on: istToday(), status: "confirmed" });
  };
  return { leadId: lead.id, clientId, projectId, pay };
}

beforeAll(async () => {
  admin = await makeAdmin();
  saved = await rawSystem((tx) => tx<{ key: string; value: unknown }[]>`select key, value from app_settings where key in ('referral_rewards', 'seasonal_offer')`);
  await rawSystem((tx) => tx`update app_settings set value = value || '{"enabled": false}'::jsonb where key = 'seasonal_offer'`);
  await RR.saveRewards(admin, settings());
});
afterAll(async () => { for (const s of saved) await rawSystem((tx) => tx`update app_settings set value = ${tx.json(s.value as never)} where key = ${s.key}`); });

describe("Referral rewards", () => {
  it("picks the gift by project value", () => {
    const s = settings() as RR.RewardSettings;
    expect([9_999, 10_000, 19_999, 20_000, 39_999, 40_000, 99_999, 100_000].map((v) => RR.tierFor(s, v)?.key ?? null)).toEqual([null, "t1", "t1", "t2", "t2", "t3", "t3", "t4"]);
  });

  it("unlocks only when the whole project is paid; the friend gets a welcome gift on the first payment", async () => {
    const ref = await makeClientWithProject(admin, "RwA");
    const f = await refer(ref, "RwA", 45_000);
    await f.pay(20_000);
    expect(await gift(ref.clientId, "referral")).toBeUndefined();
    expect(await gift(f.clientId, "friend")).toMatchObject({ kind: "upgrades", quantity: 1, status: "available" });
    expect((await RR.myReferralSteps(ref.client))[0]).toMatchObject({ step: 2, name: "Enquiry via your link" });
    await f.pay(25_000);
    expect(await gift(ref.clientId, "referral")).toMatchObject({ kind: "redesign", tier: "t3", extra_months: 2, status: "available" });
    expect((await RR.myReferralSteps(ref.client))[0].step).toBe(4);
    const [n] = await rawSystem((tx) => tx<Row[]>`select n.* from notifications n join users u on u.id = n.user_id where u.client_id = ${ref.clientId} and n.title like 'You unlocked a gift%'`);
    expect(n.title).toBe("You unlocked a gift: Full website redesign + 2 months of free maintenance");
    expect(await XS.useGift(ref.client, (await gift(ref.clientId, "referral"))!.id, {})).toMatch(/be in touch/);
    expect((await gift(ref.clientId, "referral"))!.status).toBe("claimed");
  });

  it("upgrade gifts need exactly the right number of choices", async () => {
    const ref = await makeClientWithProject(admin, "RwB");
    const f = await refer(ref, "RwB", 20_000);
    await f.pay(20_000);
    const g = (await gift(ref.clientId, "referral"))!;
    expect(g).toMatchObject({ kind: "upgrades", quantity: 2, extra_months: 1 });
    await expect(XS.useGift(ref.client, g.id, { upgrades: ["page"] })).rejects.toThrow("Choose 2 upgrades");
    await expect(XS.useGift(ref.client, g.id, { upgrades: ["page", "page"] })).rejects.toThrow("Choose 2 upgrades");
    await expect(XS.useGift(ref.client, g.id, { upgrades: ["page", "nonsense"] })).rejects.toThrow();
    await XS.useGift(ref.client, g.id, { upgrades: ["page", "reviews"] });
    expect((await gift(ref.clientId, "referral"))!).toMatchObject({ status: "claimed", used: 2, requests: [expect.objectContaining({ text: "A new page and Reviews and map" })] });
    await expect(XS.useGift(ref.client, g.id, { upgrades: ["page", "reviews"] })).rejects.toThrow(/can't be used/);
  });

  it("no gift below the first value, before the offer, or for flagged referrals", async () => {
    const ref = await makeClientWithProject(admin, "RwC");
    await (await refer(ref, "RwC", 9_000)).pay(9_000);
    expect(await giftsOf(ref.clientId)).toHaveLength(0);
    const f = await refer(ref, "RwC2", 15_000);
    await rawSystem((tx) => tx`update leads set flags = '{suspicious}' where id = ${f.leadId}`);
    await f.pay(15_000);
    expect(await giftsOf(ref.clientId)).toHaveLength(0);
    await RR.saveRewards(admin, settings({ starts_on: addDays(istToday(), 1) }));
    await (await refer(ref, "RwC3", 15_000)).pay(15_000);
    await RR.saveRewards(admin, settings());
    expect(await giftsOf(ref.clientId)).toHaveLength(0);
  });

  it("without a proposal the project must also be finished", async () => {
    const ref = await makeClientWithProject(admin, "RwD");
    const f = await refer(ref, "RwD", null);
    await f.pay(12_000);
    expect(await gift(ref.clientId, "referral")).toBeUndefined();
    await rawSystem((tx) => tx`update projects set status = 'completed', completed_at = now() where id = ${f.projectId}`);
    await RR.onProjectForRewards(f.projectId);
    expect(await gift(ref.clientId, "referral")).toMatchObject({ tier: "t1" });
  });

  it("a refund withdraws an unused gift, paying again brings it back; an admin's cancellation stays", async () => {
    const ref = await makeClientWithProject(admin, "RwE");
    const f = await refer(ref, "RwE", 10_000);
    await f.pay(10_000);
    const [p] = await rawSystem((tx) => tx<{ id: string }[]>`update payments set status = 'refunded' where project_id = ${f.projectId} returning id`);
    await RR.onPaymentForRewards(p.id);
    expect((await gift(ref.clientId, "referral"))!.status).toBe("cancelled");
    expect((await gift(f.clientId, "friend"))!.status).toBe("cancelled");
    await rawSystem((tx) => tx`update payments set status = 'confirmed' where id = ${p.id}`);
    await RR.onPaymentForRewards(p.id);
    const g = (await gift(ref.clientId, "referral"))!;
    expect(g.status).toBe("available");
    await XS.setGift(admin, g.id, "cancel");
    await RR.onPaymentForRewards(p.id);
    expect((await gift(ref.clientId, "referral"))!.status).toBe("cancelled");
  });

  it("the third referral paid in full earns the yearly gift, once", async () => {
    const year = istToday().slice(0, 4);
    const ref = await makeClientWithProject(admin, "RwF");
    for (let i = 1; i <= 4; i++) {
      await (await refer(ref, `RwF${i}`, 11_000)).pay(11_000);
      expect((await giftsOf(ref.clientId)).filter((g) => g.reason === "milestone")).toHaveLength(i >= 3 ? 1 : 0);
    }
    expect(await gift(ref.clientId, "milestone")).toMatchObject({ kind: "maintenance_months", quantity: 6, offer_title: `3 referrals in ${year}` });
  });

  it("clients can't touch each other's gifts, and only an admin can change the offer", async () => {
    const ref = await makeClientWithProject(admin, "RwG");
    await (await refer(ref, "RwG", 10_000)).pay(10_000);
    const other = await makeClientWithProject(admin, "RwH");
    await expect(XS.useGift(other.client, (await gift(ref.clientId, "referral"))!.id, { upgrades: ["page"] })).rejects.toThrow(/not found/i);
    expect(await XS.myGifts(other.client)).toHaveLength(0);
    await expect(RR.saveRewards(ref.client, settings())).rejects.toThrow();
    await expect(RR.saveRewards(admin, settings({ from: [10_000, 10_000, 40_000, 100_000] }))).rejects.toThrow(/higher/);
  });

  it("shows the offer while it runs, and its announcement and texts carry the new gifts", async () => {
    const c = await makeClientWithProject(admin, "RwI");
    expect((await RR.clientRewards(c.client))?.link).toMatch(/\/r\//);
    expect(await RR.announceRewards(admin)).toBeGreaterThan(0);
    const sms = (await GE.smsOutbox(admin)).find((o) => o.title === "Refer a business, unlock a gift")!;
    expect(sms.recipients.find((r) => r.client_id === c.clientId)!.text).toContain("₹1 lakh+: a brand-new website + 3 months of free maintenance");
    await RR.saveRewards(admin, settings({ enabled: false }));
    expect(await RR.clientRewards(c.client)).toBeNull();
    expect((await GE.smsOutbox(admin)).some((o) => o.title === "Refer a business, unlock a gift")).toBe(false);
    await RR.saveRewards(admin, settings());
  });
});
