import { describe, it, expect, beforeAll } from "vitest";
import type { Actor } from "@/lib/db";
import { makeAdmin, makeClientWithProject, rawSystem, rawAs, uniq } from "./helpers";
import * as RF from "@/server/referrals";
import * as PUB from "@/server/referral-public";
import * as GE from "@/server/growth-engine";
import * as C from "@/server/clients";
import * as B from "@/server/billing";
import { istToday, addDays } from "@/lib/dates";

let admin: Actor;
const enquiry = (over: Record<string, unknown> = {}) => ({ business_name: "Blue Fern Dental", contact_name: "Ravi Kumar", email: `${uniq("ravi")}@example.test`, phone: "9811122233",
  business_category: "Clinic", service: "Website", problem: "We need a website with appointment booking.", preferred_contact: "phone", consent: true, website: "", started_at: Date.now() - 10_000, ...over });

/** A referrer, a referred prospect who becomes a client with a project and an issued invoice. */
async function referredClient(label: string, invoiceAmount = 100_000) {
  const ref = await makeClientWithProject(admin, label);
  const link = await RF.getOrCreateLink(ref.client); // every client gets a link now
  const e = enquiry();
  const out = await PUB.submitEnquiry(link.token, e, { ip: `203.0.113.${Math.floor(Math.random() * 200)}` });
  const [lead] = await rawSystem((tx) => tx<{ id: string }[]>`select id from leads where lower(email) = ${e.email}`);
  const clientId = await RF.convertLeadToClient(admin, lead.id);
  const projectId = await C.createProject(admin, clientId, { name: `${label} referred site`, project_type: "website", start_date: "2026-10-01", target_delivery_date: "2026-11-15" });
  const invoice = await B.createInvoice(admin, projectId, { title: "Advance", amount: invoiceAmount });
  await B.issueInvoice(admin, invoice);
  return { ref, leadId: lead.id, clientId, projectId, invoice, welcome: out.welcome };
}
const ledger = (clientId: string) => rawSystem((tx) => tx<Record<string, any>[]>`select * from credit_ledger where client_id = ${clientId} order by created_at`);
const pay = (projectId: string, invoice: string, amount: number) =>
  B.recordPayment(admin, projectId, { invoice_id: invoice, amount, method: "upi", paid_on: istToday(), status: "confirmed" });

beforeAll(async () => { admin = await makeAdmin(); });

describe("Infinity Credits", () => {
  it("every client gets a referral link and a prospect gets a one-time welcome offer", async () => {
    const r = await referredClient("Welcome");
    expect(r.welcome?.code).toMatch(/^WELCOME-[A-Z0-9]{6}$/);
    const [c] = await rawSystem((tx) => tx<Record<string, any>[]>`select * from coupons where code = ${r.welcome!.code}`);
    expect(Number(c.percent)).toBe(10);
    expect(c.max_discount).toBe(10000);
    expect(new Date(c.ends_at).getTime() - Date.now()).toBeGreaterThan(9.9 * 86400_000);
  });

  it("a verified payment earns tier % (pending), capped per referral; credit payments and refunds never earn", async () => {
    const r = await referredClient("Earn", 500_000);
    await pay(r.projectId, r.invoice, 40_000);                 // 5% Silver = 2000
    let rows = await ledger(r.ref.clientId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: "earn", status: "pending", amount: 2000, tier: "silver" });
    await pay(r.projectId, r.invoice, 100_000);                // 5000 → capped at remaining 3000
    rows = await ledger(r.ref.clientId);
    expect(rows.map((x) => x.amount)).toEqual([2000, 3000]);
    await pay(r.projectId, r.invoice, 100_000);                // cap reached → nothing
    expect(await ledger(r.ref.clientId)).toHaveLength(2);
    const w = await GE.myWallet(r.ref.client);
    expect(w.balance).toMatchObject({ available: 0, pending: 5000 });
    // The referred client's own wallet is untouched.
    expect(await ledger(r.clientId)).toHaveLength(0);
  });

  it("credits are approved after the refund window, then redeemed (≤50% of a bill) as a non-cash payment", async () => {
    const r = await referredClient("Redeem", 100_000);
    const p = await pay(r.projectId, r.invoice, 60_000);       // 3000 credits
    expect(await GE.approveDueCredits(new Date(Date.now() + 13 * 86400_000))).toBe(0);
    expect(await GE.approveDueCredits(new Date(Date.now() + 15 * 86400_000))).toBeGreaterThanOrEqual(1);
    let w = await GE.myWallet(r.ref.client);
    expect(w.balance.available).toBe(3000);
    await expect(GE.requestRedemption(r.ref.client, { amount: 5000 })).rejects.toThrow(/3,000 credits available/);
    // The referrer's own invoice of ₹4,000: credits may cover at most ₹2,000.
    const inv = await B.createInvoice(admin, r.ref.projectId, { title: "SEO upgrade", amount: 4000 });
    await B.issueInvoice(admin, inv);
    const rid = await GE.requestRedemption(r.ref.client, { amount: 3000, note: "SEO please" });
    w = await GE.myWallet(r.ref.client);
    expect(w.balance).toMatchObject({ available: 0, held: 3000 });
    await expect(GE.decideRedemption(admin, rid, { action: "confirm", invoice_id: r.invoice })).rejects.toThrow(/doesn't belong/);
    await GE.decideRedemption(admin, rid, { action: "confirm", invoice_id: inv });
    w = await GE.myWallet(r.ref.client);
    expect(w.balance).toMatchObject({ available: 1000, held: 0, redeemed: 2000 });
    const [cp] = await rawSystem((tx) => tx<Record<string, any>[]>`select * from payments where invoice_id = ${inv}`);
    expect(cp).toMatchObject({ method: "credits", status: "confirmed" });
    expect(Number(cp.amount)).toBe(2000);
    const [i] = await rawSystem((tx) => tx<{ status: string }[]>`select status from invoices where id = ${inv}`);
    expect(i.status).toBe("partially_paid");
    // Credits can't be refunded as money, and never count as revenue or earn credits.
    await expect(B.setPaymentStatus(admin, cp.id, "refunded")).rejects.toThrow(/can't be refunded/);
    expect((await GE.onPaymentForCredits(cp.id))).toBeNull();
    // A second redemption on the same bill is blocked by the 50% cap.
    const rid2 = await GE.requestRedemption(r.ref.client, { amount: 500 });
    await expect(GE.decideRedemption(admin, rid2, { action: "confirm", invoice_id: inv })).rejects.toThrow(/at most 50%/);
    await GE.decideRedemption(admin, rid2, { action: "reject", decision_note: "Already at the limit" });
    expect((await GE.myWallet(r.ref.client)).balance.available).toBe(1000);
    // Refund of the referred payment after part was spent: the rest is reversed and admins are told.
    await B.setPaymentStatus(admin, p, "refunded");
    expect((await GE.myWallet(r.ref.client)).balance.available).toBe(0);
    const [n] = await rawSystem((tx) => tx<{ n: number }[]>`select count(*)::int as n from notifications where type = 'credits_review'`);
    expect(n.n).toBeGreaterThanOrEqual(1);
  });

  it("a refund during the pending window reverses the credits; expired credits leave the balance", async () => {
    const r = await referredClient("Refund", 100_000);
    const p = await pay(r.projectId, r.invoice, 20_000);
    await B.setPaymentStatus(admin, p, "refunded");
    expect((await ledger(r.ref.clientId))[0]).toMatchObject({ status: "reversed", remaining: 0 });
    expect(await GE.approveDueCredits(new Date(Date.now() + 30 * 86400_000))).toBe(0);
    await GE.adjustCredits(admin, r.ref.clientId, { amount: 700, note: "Goodwill credit" });
    expect((await GE.myWallet(r.ref.client)).balance.available).toBe(700);
    await GE.expireCredits(new Date(Date.now() + 400 * 86400_000));
    expect((await GE.myWallet(r.ref.client)).balance.available).toBe(0);
    const rows = await ledger(r.ref.clientId);
    expect(rows.some((x) => x.kind === "expire" && x.amount === -700)).toBe(true);
    await expect(rawSystem((tx) => tx`delete from credit_ledger where id = ${rows[0].id}`)).rejects.toThrow(/cannot be deleted/);
  });

  it("clients only see their own wallet; prospects' welcome codes stay private", async () => {
    const a = await referredClient("IsoA");
    const b = await makeClientWithProject(admin, "IsoB");
    await GE.adjustCredits(admin, a.ref.clientId, { amount: 100, note: "Test" });
    const seen = await rawAs(b.client, (tx) => tx`select * from credit_ledger`);
    expect(seen).toHaveLength(0);
    const codes = await rawAs(b.client, (tx) => tx<{ code: string }[]>`select code from coupons where kind = 'welcome'`);
    expect(codes).toHaveLength(0);
    await expect(GE.decideRedemption(b.client, "00000000-0000-0000-0000-000000000000", { action: "reject" })).rejects.toThrow();
  });

  it("tiers follow successful referrals", async () => {
    const r = await referredClient("Tier", 100_000);
    await pay(r.projectId, r.invoice, 10_000);
    await GE.recomputeTiers();
    const g = await GE.myGrowth(r.ref.client);
    expect(g.tier.key).toBe("silver");
    expect(g.successful).toBe(1);
    expect(g.toNext).toBe(2);
    expect(g.referrals[0].step).toBeGreaterThanOrEqual(5);
  });
});

describe("Coupons and offer campaigns", () => {
  it("validates, applies once to a draft invoice and never stacks", async () => {
    const c = await makeClientWithProject(admin, "Coupon");
    const { code } = await GE.createCoupon(admin, { name: "SEO launch", kind: "service", discount_type: "percent", value: 20, max_discount: 3000, audience: "clients" });
    expect((await GE.checkCoupon(c.client, code, 10_000)).discount).toBe(2000);
    expect((await GE.checkCoupon(c.client, code, 50_000)).discount).toBe(3000);
    const inv = await B.createInvoice(admin, c.projectId, { title: "SEO", amount: 10_000 });
    await GE.applyCouponToInvoice(admin, inv, code);
    const [i] = await rawSystem((tx) => tx<{ amount: string }[]>`select amount from invoices where id = ${inv}`);
    expect(Number(i.amount)).toBe(8000);
    const { code: other } = await GE.createCoupon(admin, { name: "Other", kind: "limited", discount_type: "amount", value: 500, audience: "everyone" });
    await expect(GE.applyCouponToInvoice(admin, inv, other)).rejects.toThrow(/can't be combined/);
    const inv2 = await B.createInvoice(admin, c.projectId, { title: "More", amount: 10_000 });
    await expect(GE.applyCouponToInvoice(admin, inv2, code)).rejects.toThrow(/already used/);
    await expect(GE.checkCoupon(c.client, "NOPE-1234", 1000)).rejects.toThrow(/isn't valid/);
  });

  it("a 10-day campaign reminds on its days within the weekly limit, respects opt-out and expires", async () => {
    const a = await makeClientWithProject(admin, "CampA");
    const b = await makeClientWithProject(admin, "CampB");
    await GE.setReferralPreferences(b.client, { offers_opt_out: true });
    const start = istToday();
    const camp = await GE.createCampaign(admin, { name: uniq("Diwali"), audience: "clients", starts_on: start, title: "Festive SEO offer", message: "20% off SEO for 10 days.",
      discount_type: "percent", value: 20, reminder_days: [1, 5, 8, 9], channels: ["portal", "push"] });
    const at = (day: number) => new Date(`${addDays(start, day - 1)}T10:00:00+05:30`);
    await GE.runCampaigns(at(1));
    await GE.runCampaigns(at(1)); // idempotent
    const msgs = async (clientId: string) => rawSystem((tx) => tx<{ day: number; status: string }[]>`select day, status from campaign_messages where campaign_id = ${camp.id} and client_id = ${clientId} order by day`);
    expect(await msgs(a.clientId)).toEqual([{ day: 1, status: "sent" }]);
    expect(await msgs(b.clientId)).toEqual([]); // opted out before the campaign: not a recipient
    const offers = await GE.myOffers(a.client);
    expect(offers.campaigns.find((c) => c.id === camp.id)?.code).toBe(camp.code);
    await GE.runCampaigns(at(5));
    await GE.runCampaigns(at(8));
    const m = await msgs(a.clientId);
    expect(m.map((x) => x.status)).toEqual(["sent", "sent", "skipped"]); // 2 per week limit
    const [n] = await rawSystem((tx) => tx<{ n: number }[]>`select count(*)::int as n from notifications n join users u on u.id = n.user_id where u.client_id = ${a.clientId} and n.type = 'offer' and n.push_state = 'pending'`);
    expect(n.n).toBe(2);
    await GE.runCampaigns(at(11));
    const [cp] = await rawSystem((tx) => tx<{ is_active: boolean }[]>`select is_active from coupons where code = ${camp.code}`);
    expect(cp.is_active).toBe(false);
    await expect(GE.checkCoupon(a.client, camp.code, 10_000)).rejects.toThrow(/isn't valid/);
  });
});

describe("Offer notifications", () => {
  const offerNotes = (clientId: string, type = "offer") => rawSystem((tx) => tx<{ title: string; body: string; link: string; push_state: string; read_at: Date | null }[]>`
    select n.title, n.body, n.link, n.push_state, n.read_at from notifications n join users u on u.id = n.user_id where u.client_id = ${clientId} and n.type = ${type} order by n.created_at`);

  it("a campaign starting today is announced at once, with the offer's terms, and late joiners hear about it on the next run", async () => {
    const a = await makeClientWithProject(admin, "LaunchA");
    const out = await makeClientWithProject(admin, "LaunchOut");
    await GE.setReferralPreferences(out.client, { offers_opt_out: true });
    const start = istToday();
    const title = uniq("Launch offer");
    const camp = await GE.createCampaign(admin, { name: uniq("Launch"), audience: "clients", starts_on: start, title, message: "SEO for your site.",
      discount_type: "percent", value: 15, max_discount: 4000, reminder_days: [1, 9], channels: ["portal", "push"] });
    expect(camp.announced).toBeGreaterThan(0);
    const mine = (await offerNotes(a.clientId)).filter((n) => n.title.includes(title));
    expect(mine).toHaveLength(1);
    expect(mine[0].body).toContain("15% off (up to ₹4,000)");
    expect(mine[0].body).toContain(camp.code);
    expect(mine[0].push_state).toBe("pending");
    expect((await offerNotes(out.clientId)).filter((n) => n.title.includes(title))).toHaveLength(0);
    expect((await GE.unreadOffers(a.client)).count).toBeGreaterThan(0);

    // A client who joins on day 3 (not a reminder day) still gets the launch message once.
    const late = await makeClientWithProject(admin, "LaunchLate");
    const at = (day: number) => new Date(`${addDays(start, day - 1)}T10:00:00+05:30`);
    await GE.runCampaigns(at(3));
    await GE.runCampaigns(at(3));
    const lateNotes = (await offerNotes(late.clientId)).filter((n) => n.title.includes(title));
    expect(lateNotes.map((n) => n.title)).toEqual([`New offer: ${title}`]);
    expect((await offerNotes(a.clientId)).filter((n) => n.title.includes(title))).toHaveLength(1); // no extra message on day 3
    await GE.cancelCampaign(admin, camp.id);
  });

  it("a new coupon notifies the clients who can use it, never prospects-only codes or opted-out clients", async () => {
    const a = await makeClientWithProject(admin, "CouponA");
    const out = await makeClientWithProject(admin, "CouponOut");
    await GE.setReferralPreferences(out.client, { offers_opt_out: true });
    const name = uniq("Loyalty");
    const r = await GE.createCoupon(admin, { name, kind: "loyalty", discount_type: "amount", value: 2500, audience: "clients", notify: true });
    expect(r.notified).toBeGreaterThan(0);
    const [n] = (await offerNotes(a.clientId)).filter((x) => x.title === `New offer: ${name}`);
    expect(n.body).toContain("₹2,500 off");
    expect(n.body).toContain(r.code);
    expect((await offerNotes(out.clientId)).filter((x) => x.title.includes(name))).toHaveLength(0);
    const p = await GE.createCoupon(admin, { name: uniq("Prospects"), kind: "limited", discount_type: "percent", value: 5, audience: "prospects", notify: true });
    expect(p.notified).toBe(0);
    const one = await GE.createCoupon(admin, { name: uniq("Just you"), kind: "loyalty", discount_type: "percent", value: 5, audience: "single_client", client_id: a.clientId, notify: true });
    expect(one.notified).toBe(1);
  });

  it("referral offers are announced to clients with the live terms and cleared once seen", async () => {
    const a = await makeClientWithProject(admin, "RefA");
    const out = await makeClientWithProject(admin, "RefOut");
    await GE.setReferralPreferences(out.client, { offers_opt_out: true });
    const title = uniq("Refer a friend");
    const n = await GE.announceReferralOffer(admin, { title, message: "Know a business that needs an app?", audience: "clients" });
    expect(n).toBeGreaterThan(0);
    const [note] = await offerNotes(a.clientId, "referral_offer");
    expect(note.title).toBe(title);
    expect(note.link).toBe("/portal/referrals");
    expect(note.body).toContain("Know a business that needs an app?");
    expect(note.body).toMatch(/earn 5% of what they pay back as Infinity Credits/);
    expect(await offerNotes(out.clientId, "referral_offer")).toHaveLength(0);
    const unread = await GE.unreadOffers(a.client);
    expect(unread.latest?.type).toBe("referral_offer");
    await GE.markOffersSeen(a.client, "referral_offer");
    expect((await offerNotes(a.clientId, "referral_offer"))[0].read_at).not.toBeNull();
    await expect(GE.announceReferralOffer(a.client, { title: "x" })).rejects.toThrow();
  });

  it("raising referral rewards tells clients automatically; other setting changes don't", async () => {
    const a = await makeClientWithProject(admin, "RefUp");
    const before = await GE.getGrowthSettings();
    const save = (s: typeof before) => GE.saveGrowthSettings(admin, s);
    try {
      expect(await save({ ...before, pending_days: before.pending_days + 1 })).toBe(0);
      const n = await save({ ...before, tiers: before.tiers.map((t) => (t.key === "gold" ? { ...t, percent: t.percent + 1 } : t)) });
      expect(n).toBeGreaterThan(0);
      const notes = await offerNotes(a.clientId, "referral_offer");
      expect(notes.at(-1)?.title).toBe("Referral rewards just went up");
      expect(notes.at(-1)?.body).toContain(`Gold ${before.tiers[1].percent + 1}%`);
      expect(GE.referralOfferImproved(before, { ...before, welcome: { ...before.welcome, percent: before.welcome.percent - 1 } })).toBe(false);
      expect(GE.referralOfferImproved(before, { ...before, welcome: { ...before.welcome, max_discount: before.welcome.max_discount + 1000 } })).toBe(true);
    } finally {
      await save(before);
    }
  });
});

describe("Web push", () => {
  it("stores one subscription per device and skips sending when keys aren't configured", async () => {
    const c = await makeClientWithProject(admin, "Push");
    const sub = { endpoint: `https://push.example.test/${uniq("ep")}`, keys: { p256dh: "BPz-test-key-123456789", auth: "authsecret" } };
    await GE.savePushSubscription(c.client, sub, "Test UA");
    await GE.savePushSubscription(c.client, sub, "Test UA");
    expect((await GE.pushStatus(c.client)).devices).toBe(1);
    await expect(GE.savePushSubscription(c.client, { ...sub, endpoint: "http://insecure.test/x" })).rejects.toThrow();
    delete process.env.VAPID_PUBLIC_KEY;
    let r = await GE.flushPush();
    expect(r.sent).toBe(0);
    while (r.attempted) r = await GE.flushPush(1000);
    const [p] = await rawSystem((tx) => tx<{ n: number }[]>`select count(*)::int as n from notifications where push_state = 'pending'`);
    expect(p.n).toBe(0);
    await GE.removePushSubscription(c.client, sub.endpoint);
    expect((await GE.pushStatus(c.client)).devices).toBe(0);
  });
});

describe("Public landing and consultant", () => {
  it("shows the referrer's first name only when they allow it, and never contact details", async () => {
    const ref = await makeClientWithProject(admin, "Landing");
    const link = await RF.getOrCreateLink(ref.client);
    await rawSystem((tx) => tx`update client_profiles set show_name_to_referrals = false where id = ${ref.clientId}`);
    expect((await PUB.landing(link.token))!.referrer).toBeNull();
    await rawSystem((tx) => tx`update client_profiles set show_name_to_referrals = true where id = ${ref.clientId}`);
    const page = (await PUB.landing(link.token))!;
    expect(page.referrer?.name).toBeTruthy();
    expect(page.referrer?.name).not.toContain(" ");
    const json = JSON.stringify(page);
    expect(json).not.toContain(ref.email);
    expect(json).not.toContain("9876543210");
    expect(json).not.toContain("Landing Owner");
  });

  it("the consultant answers only on an active link, recommends catalogue services, and is rate-limited", async () => {
    const { publicConsult } = await import("@/server/consultant");
    const ref = await makeClientWithProject(admin, "Consult");
    const link = await RF.getOrCreateLink(ref.client);
    const ip = `198.51.100.${Math.floor(Math.random() * 250)}`;
    const msg = { messages: [{ role: "user", content: "I need a website for my clinic with online booking" }] };
    const out = await publicConsult(link.token, msg, ip);
    expect(out.reply.length).toBeGreaterThan(10);
    for (const s of out.services) expect(Object.keys(s).sort()).toEqual(["name", "price_label", "slug", "summary"]);
    await expect(publicConsult("x".repeat(40), msg, ip)).rejects.toThrow();
    for (let i = 1; i < 20; i++) await publicConsult(link.token, msg, ip);
    await expect(publicConsult(link.token, msg, ip)).rejects.toThrow(/limit/);
  });

  it("every live offer is listed for texting from the admin's phone, with the ready-made SMS, and STOP opts the client out", async () => {
    const a = await makeClientWithProject(admin, "SmsA");
    const link = await RF.getOrCreateLink(a.client);
    const name = uniq("SMS deal");
    const { code } = await GE.createCoupon(admin, { name, kind: "loyalty", discount_type: "percent", value: 10, audience: "clients", notify: false });
    const title = uniq("Refer by SMS");
    await GE.announceReferralOffer(admin, { title, message: "Know a shop that needs a website?" });
    const find = async (t: string) => (await GE.smsOutbox(admin)).find((o) => o.title === t)!;
    const coupon = await find(name);
    const mine = coupon.recipients.find((r) => r.client_id === a.clientId)!;
    expect(mine.phone).toBe("9876543210");
    expect(mine.text).toMatch(/^Hi SmsA, a new offer from .+: /);
    expect(mine.text).toContain(`10% off. Use code ${code}.`);
    expect(mine.text).toContain("Reply STOP");
    expect(mine.sent_at).toBeNull();
    const ref = (await find(title)).recipients.find((r) => r.client_id === a.clientId)!;
    expect(ref.text).toContain(`/r/${link.token}`);
    expect(ref.text).toContain("Know a shop that needs a website?");

    const before = await GE.smsPendingCount(admin);
    await GE.markSmsSent(admin, coupon.key, a.clientId, true);
    await GE.markSmsSent(admin, coupon.key, a.clientId, true);
    expect((await find(name)).recipients.find((r) => r.client_id === a.clientId)!.sent_at).not.toBeNull();
    expect(await GE.smsPendingCount(admin)).toBe(before - 1);
    await GE.markSmsSent(admin, coupon.key, a.clientId, false);
    expect((await find(name)).recipients.find((r) => r.client_id === a.clientId)!.sent_at).toBeNull();
    await expect(GE.markSmsSent(admin, "bogus", a.clientId, true)).rejects.toThrow();
    await expect(GE.smsOutbox(a.client)).rejects.toThrow();

    const [note] = await rawSystem((tx) => tx<{ n: number }[]>`select count(*)::int as n from notifications n join users u on u.id = n.user_id where u.role = 'admin' and n.type = 'offer_sms' and n.title like ${`%${name}%`}`);
    expect(note.n).toBeGreaterThan(0);

    await GE.smsOptOut(admin, a.clientId);
    expect((await find(name)).recipients.some((r) => r.client_id === a.clientId)).toBe(false);
  });
});
