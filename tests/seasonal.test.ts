import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Actor } from "@/lib/db";
import { makeAdmin, makeClientWithProject, rawSystem, uniq } from "./helpers";
import * as RF from "@/server/referrals";
import * as PUB from "@/server/referral-public";
import * as GE from "@/server/growth-engine";
import * as XS from "@/server/seasonal";
import * as C from "@/server/clients";
import * as B from "@/server/billing";
import { istToday, addDays } from "@/lib/dates";

let admin: Actor;
let saved: unknown;
const settings = (over: Record<string, unknown> = {}) => ({ enabled: true, theme: true, title: "Christmas gift: refer a friend, unwrap a reward",
  starts_on: addDays(istToday(), -2), ends_on: addDays(istToday(), 30), basic_months: 2, premium_changes: 5, premium_from: 15000, claim_months: 6, ...over });

/** A referrer whose friend enquires through their link, becomes a client and pays. */
async function referAndPay(label: string, amount = 10_000) {
  const ref = await makeClientWithProject(admin, label);
  const link = await RF.getOrCreateLink(ref.client);
  const email = `${uniq("friend")}@example.test`;
  await PUB.submitEnquiry(link.token, { business_name: `${label} Friend Co`, contact_name: "Friend", email, service: "Website", problem: "We need a new website for our shop.",
    preferred_contact: "phone", consent: true, website: "", started_at: Date.now() - 10_000 }, { ip: `198.51.100.${Math.floor(Math.random() * 200)}` });
  const [lead] = await rawSystem((tx) => tx<{ id: string }[]>`select id from leads where lower(email) = ${email}`);
  const clientId = await RF.convertLeadToClient(admin, lead.id);
  const projectId = await C.createProject(admin, clientId, { name: `${label} friend site`, project_type: "website", start_date: "2026-10-01", target_delivery_date: "2026-11-15" });
  const inv = await B.createInvoice(admin, projectId, { title: "Advance", amount });
  await B.issueInvoice(admin, inv);
  await B.recordPayment(admin, projectId, { invoice_id: inv, amount, method: "upi", paid_on: istToday(), status: "confirmed" });
  return { ref, leadId: lead.id, clientId };
}
const giftsOf = (clientId: string) => rawSystem((tx) => tx<Record<string, any>[]>`select * from referral_gifts where referrer_client_id = ${clientId}`);

beforeAll(async () => {
  admin = await makeAdmin();
  saved = (await rawSystem((tx) => tx<{ value: unknown }[]>`select value from app_settings where key = 'seasonal_offer'`))[0]?.value;
  await XS.saveSeasonal(admin, settings());
});
afterAll(async () => { await rawSystem((tx) => tx`update app_settings set value = ${tx.json(saved as never)} where key = 'seasonal_offer'`); });

describe("Christmas referral gifts", () => {
  it("a referred friend's first payment unlocks a basic gift (free maintenance) and tells the referrer", async () => {
    const r = await referAndPay("GiftA");
    const [g] = await giftsOf(r.ref.clientId);
    expect(g.tier).toBe("basic");
    expect(g.kind).toBe("maintenance_months");
    expect(g.quantity).toBe(2);
    expect(g.status).toBe("available");
    const [n] = await rawSystem((tx) => tx<Record<string, any>[]>`select n.* from notifications n join users u on u.id = n.user_id where u.client_id = ${r.ref.clientId} and n.title like 'You unlocked a gift%'`);
    expect(n.title).toContain("2 months of free maintenance");
    expect(n.push_state).toBe("pending");
    // One gift per referred client, however many payments follow.
    const [proj] = await rawSystem((tx) => tx<{ id: string }[]>`select id from projects where client_id = ${r.clientId}`);
    await B.recordPayment(admin, proj.id, { amount: 500, method: "upi", paid_on: istToday(), status: "confirmed" });
    expect((await giftsOf(r.ref.clientId)).length).toBe(1);
  });

  it("a premium project unlocks free change requests, which the client uses one by one", async () => {
    await XS.saveSeasonal(admin, settings({ premium_from: 0 }));
    const r = await referAndPay("GiftB");
    await XS.saveSeasonal(admin, settings());
    const [g] = await giftsOf(r.ref.clientId);
    expect(g.tier).toBe("premium");
    expect(g.kind).toBe("change_requests");
    expect(g.quantity).toBe(5);
    await expect(XS.useGift(r.ref.client, g.id, { text: "" })).rejects.toThrow(/what you'd like changed/);
    expect(await XS.useGift(r.ref.client, g.id, { text: "Add a gallery page" })).toContain("4 left");
    const mine = await XS.myGifts(r.ref.client);
    expect(mine[0].used).toBe(1);
    expect(mine[0].requests[0].text).toBe("Add a gallery page");
    const [n] = await rawSystem((tx) => tx<Record<string, any>[]>`select * from notifications where user_id = ${admin.userId} and title like '%change request from their referral gift%' order by created_at desc limit 1`);
    expect(n.body).toBe("Add a gallery page");
    // Another client can't touch it.
    const other = await makeClientWithProject(admin, "GiftOther");
    await expect(XS.useGift(other.client, g.id, { text: "Change it all" })).rejects.toThrow(/not found/i);
  });

  it("claiming free maintenance marks the gift claimed; admin can switch or cancel unused gifts", async () => {
    const r = await referAndPay("GiftC");
    const [g] = await giftsOf(r.ref.clientId);
    await XS.setGift(admin, g.id, "premium");
    expect((await giftsOf(r.ref.clientId))[0].quantity).toBe(5);
    await XS.setGift(admin, g.id, "basic");
    expect(await XS.useGift(r.ref.client, g.id, { text: "From February" })).toMatch(/free maintenance/);
    const [after] = await giftsOf(r.ref.clientId);
    expect(after.status).toBe("claimed");
    await expect(XS.setGift(admin, g.id, "premium")).rejects.toThrow(/already been used/);
  });

  it("no gift for referrals that came in before the offer, or when the offer is off", async () => {
    await XS.saveSeasonal(admin, settings({ starts_on: addDays(istToday(), 1) }));
    const r = await referAndPay("GiftD");
    expect((await giftsOf(r.ref.clientId)).length).toBe(0);
    await XS.saveSeasonal(admin, settings({ enabled: false }));
    const r2 = await referAndPay("GiftE");
    expect((await giftsOf(r2.ref.clientId)).length).toBe(0);
    await XS.saveSeasonal(admin, settings());
  });

  it("announcing sends the plain Christmas message (no credits terms) and the text carries the client's link; the daily job announces once", async () => {
    const c = await makeClientWithProject(admin, "XmasSms");
    const n = await XS.announceSeasonal(admin);
    expect(n).toBeGreaterThan(0);
    const [note] = await rawSystem((tx) => tx<Record<string, any>[]>`select n.* from notifications n join users u on u.id = n.user_id where u.client_id = ${c.clientId} and n.type = 'referral_offer' order by n.created_at desc limit 1`);
    expect(note.title).toBe("Christmas gift: refer a friend, unwrap a reward");
    expect(note.body).toContain("2 months of free website maintenance");
    expect(note.body).toContain("Only for referrals");
    expect(note.body).not.toContain("Infinity Credits");
    const out = await GE.smsOutbox(admin);
    const sms = out.find((o) => o.kind === "referral" && o.title.startsWith("Christmas gift"))!;
    const t = sms.recipients.find((x) => x.client_id === c.clientId)!.text;
    expect(t).toMatch(/\/r\/[A-Za-z0-9_-]{32,}/);
    expect(t).toContain("5 free website changes");
    expect(t).toContain("Reply STOP");
    expect(await XS.announceSeasonalIfDue()).toBe(0);     // already announced
  });

  it("the theme and offer switch off by themselves after the end date", async () => {
    const s = await XS.getSeasonal();
    expect(XS.themeOn(s)).toBe(true);
    expect(XS.themeOn(s, addDays(s.ends_on, 1))).toBe(false);
    expect(XS.activeOffer(s, addDays(s.ends_on, 1))).toBeNull();
    const c = await makeClientWithProject(admin, "XmasCard");
    const card = await XS.clientOffer(c.client);
    expect(card?.link).toMatch(/\/r\//);
  });
});
