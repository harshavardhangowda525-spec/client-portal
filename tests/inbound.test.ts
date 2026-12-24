import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Actor } from "@/lib/db";
import { makeAdmin, makeClientWithProject, rawSystem, uniq } from "./helpers";
import * as RF from "@/server/referrals";
import * as PUB from "@/server/referral-public";
import * as GE from "@/server/growth-engine";
import * as IN from "@/server/inbound";
import * as WC from "@/server/website-check";
import * as C from "@/server/clients";
import * as B from "@/server/billing";
import { istToday, addDays } from "@/lib/dates";

let admin: Actor;
const enquiry = (over: Record<string, unknown> = {}) => ({ business_name: "Neem Tree Cafe", contact_name: "Asha Rao", email: `${uniq("asha")}@example.test`, phone: "9811122299",
  business_category: "Cafe", service: "Website", problem: "Customers can't find our menu or book a table online.", preferred_contact: "whatsapp", consent: true, website: "", started_at: Date.now() - 10_000, ...over });
let savedGoal: unknown;

beforeAll(async () => {
  admin = await makeAdmin();
  savedGoal = (await rawSystem((tx) => tx<{ value: unknown }[]>`select value from app_settings where key = 'growth_goal'`))[0]?.value;
});
afterAll(async () => {
  await rawSystem((tx) => tx`update app_settings set value = ${tx.json(savedGoal as never)} where key = 'growth_goal'`);
});

describe("Public enquiry page (/start)", () => {
  it("creates a direct lead with its channel and a welcome offer, and alerts the admin's phone at once", async () => {
    const e = enquiry({ channel: "Instagram" });
    const out = await PUB.submitEnquiry(null, e, { ip: "198.51.100.40" });
    expect(out.token).toBeTruthy();
    expect(out.welcome?.code).toMatch(/^WELCOME-/);
    const [l] = await rawSystem((tx) => tx<Record<string, any>[]>`select * from leads where lower(email) = ${e.email}`);
    expect(l.source).toBe("direct");
    expect(l.channel).toBe("instagram");
    expect(l.stage).toBe("enquiry_submitted");
    const att = await rawSystem((tx) => tx`select 1 from referral_attributions where lead_id = ${l.id}`);
    expect(att.length).toBe(0);
    const [n] = await rawSystem((tx) => tx<Record<string, any>[]>`select * from notifications where link = ${`/admin/referrals/leads/${l.id}`}`);
    expect(n.title).toContain("Neem Tree Cafe");
    expect(n.push_state).toBe("pending");
  });

  it("drops a malformed channel and ignores an unknown website check id", async () => {
    const e = enquiry({ channel: "<script>", website_check_id: "00000000-0000-4000-8000-000000000000" });
    await PUB.submitEnquiry(null, e, { ip: "198.51.100.41" });
    const [l] = await rawSystem((tx) => tx<Record<string, any>[]>`select channel, website_check_id from leads where lower(email) = ${e.email}`);
    expect(l.channel).toBeNull();
    expect(l.website_check_id).toBeNull();
  });

  it("links a real website check to the lead and still blocks spam", async () => {
    const [chk] = await rawSystem((tx) => tx<{ id: string }[]>`insert into website_checks (url, host, score, results, visitor) values ('https://neem.example/', 'neem.example', 48, '[]', 'v') returning id`);
    const e = enquiry({ website_check_id: chk.id, channel: "website_check" });
    await PUB.submitEnquiry(null, e, { ip: "198.51.100.42" });
    const [l] = await rawSystem((tx) => tx<Record<string, any>[]>`select id, website_check_id from leads where lower(email) = ${e.email}`);
    expect(l.website_check_id).toBe(chk.id);
    const d = await RF.getLead(admin, l.id);
    expect(d.websiteCheck?.score).toBe(48);
    await expect(PUB.submitEnquiry(null, enquiry({ website: "bot.example" }), { ip: "198.51.100.43" })).rejects.toThrow(/Spam/);
  });

  it("an existing client enquiring is flagged, not counted as a new lead's welcome", async () => {
    const c = await makeClientWithProject(admin, "Direct");
    const out = await PUB.submitEnquiry(null, enquiry({ email: c.email }), { ip: "198.51.100.44" });
    expect(out.welcome).toBeNull();
    const [l] = await rawSystem((tx) => tx<Record<string, any>[]>`select flags from leads where lower(email) = ${c.email}`);
    expect(l.flags).toContain("existing_client");
  });
});

describe("Free website check", () => {
  it("refuses private, local and odd addresses before fetching anything", async () => {
    for (const bad of ["localhost", "http://127.0.0.1", "https://10.0.0.5/admin", "http://[::1]/", "https://site.internal", "https://user:pw@example.com", "https://example.com:8080", "ftp://example.com", ""]) {
      expect(() => WC.normaliseSiteUrl(bad), bad).toThrow();
    }
    expect(WC.normaliseSiteUrl("mysalon.in").toString()).toBe("https://mysalon.in/");
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "0.0.0.0"]) {
      expect(WC.isPrivateAddress(ip), ip).toBe(true);
    }
    expect(WC.isPrivateAddress("142.250.183.110")).toBe(false);
    expect(WC.isPrivateAddress("2606:4700::6810:84e5")).toBe(false);
  });

  it("scores a weak site low with clear fixes, and a good one high", () => {
    const weak = WC.analyse({ html: "<html><head><title>Home</title></head><body><img src=a.jpg><p>© 2019 Shop</p></body></html>", finalUrl: "http://shop.example/", httpsRedirect: false, startedHttp: true, ms: 5200, status: 200, year: 2026 });
    const byKey = Object.fromEntries(weak.items.map((i) => [i.key, i]));
    expect(weak.score).toBeLessThan(30);
    expect(byKey.https.status).toBe("fail");
    expect(byKey.speed.status).toBe("fail");
    expect(byKey.mobile.status).toBe("fail");
    expect(byKey.call.status).toBe("fail");
    expect(byKey.fresh.detail).toContain("2019");
    expect(byKey.title.status).toBe("warn");

    const good = WC.analyse({
      html: `<html><head><meta name="viewport" content="width=device-width, initial-scale=1"><title>Bridal makeup in Jayanagar | Glow Studio</title>
        <meta name="description" content="Award-winning bridal and party makeup in Jayanagar, Bengaluru. Book a trial online in a minute.">
        <meta property="og:title" content="Glow Studio"><meta property="og:image" content="https://x/og.jpg">
        <script type="application/ld+json">{"@type":"BeautySalon"}</script><script src="https://www.googletagmanager.com/gtag/js"></script></head>
        <body><h1>Glow Studio</h1><img src="a.jpg" alt="Bride"><a href="tel:+919800000000">Call</a><a href="https://wa.me/919800000000">WhatsApp</a>
        <form><input name="n"></form><footer>© 2026 Glow</footer></body></html>`,
      finalUrl: "https://glow.example/", httpsRedirect: true, startedHttp: true, ms: 600, status: 200, year: 2026 });
    expect(good.score).toBe(100);
    expect(good.items.every((i) => i.status === "pass")).toBe(true);
  });

  it("is rate limited per visitor", async () => {
    // The visitor hash is derived from the IP, so seed rows for that exact hash.
    const { sha256 } = await import("@/lib/crypto");
    const hash = sha256(`check|203.0.113.99|${istToday()}`);
    await rawSystem((tx) => tx`insert into website_checks (url, host, visitor) select 'https://x.example/', 'x.example', ${hash} from generate_series(1, 8)`);
    await expect(WC.runWebsiteCheck("example.com", "203.0.113.99")).rejects.toThrow(/quite a few checks/);
  });
});

describe("Referral links for every client", () => {
  it("creates links for clients who never opened the portal, but never re-enables a link that was turned off", async () => {
    const a = await makeClientWithProject(admin, "KitA");
    const b = await makeClientWithProject(admin, "KitB");
    const lb = await RF.getOrCreateLink(b.client);
    await rawSystem((tx) => tx`update referral_links set status = 'disabled' where id = ${lb.id}`);
    const kit = await IN.referralKit(admin);
    const ka = kit.find((k) => k.id === a.clientId)!;
    const kb = kit.find((k) => k.id === b.clientId)!;
    expect(ka.url).toMatch(/\/r\/[A-Za-z0-9_-]{32,}$/);
    expect(ka.message).toContain(ka.url!);
    expect(kb.url).toBeNull();
    expect(kb.disabled).toBe(true);
    const [still] = await rawSystem((tx) => tx<{ status: string }[]>`select status from referral_links where id = ${lb.id}`);
    expect(still.status).toBe("disabled");
  });

  it("referral texts carry the client's link even if they never created one", async () => {
    const c = await makeClientWithProject(admin, "SmsLink");
    await GE.announceReferralOffer(admin, { title: "Refer a friend this week", message: "" });
    const out = await GE.smsOutbox(admin);
    const ref = out.find((o) => o.kind === "referral")!;
    const r = ref.recipients.find((x) => x.client_id === c.clientId)!;
    expect(r.text).toMatch(/\/r\/[A-Za-z0-9_-]{32,}/);
  });

  it("badge HTML is escaped and tagged as the badge channel", async () => {
    const { badgeHtml } = await import("@/lib/badge");
    const html = badgeHtml("https://portal.example/r/abc", `A "B" <C>`);
    expect(html).toContain('href="https://portal.example/r/abc?src=badge"');
    expect(html).toContain("A &quot;B&quot; &lt;C>");
    expect(html).not.toContain("<script");
  });
});

describe("Goal and referral sprint", () => {
  it("tracks progress to the goal", async () => {
    await IN.saveGoal(admin, { target: 32, by: addDays(istToday(), 28), sprint_enabled: false, sprint_bonus_percent: 5, sprint_starts_on: istToday(), sprint_ends_on: addDays(istToday(), 28) });
    const g = await IN.goalProgress(admin);
    expect(g.goal.target).toBe(32);
    expect(g.daysLeft).toBe(28);
    expect(g.clients).toBeGreaterThan(0);
    expect(g.perWeek).toBeCloseTo(Math.ceil((g.remaining / 4) * 10) / 10);
    expect(g.sprint).toBeNull();
  });

  it("starting a sprint tells clients and adds the bonus to credits for referrals sent in during it", async () => {
    const r = await IN.saveGoal(admin, { target: 32, by: addDays(istToday(), 28), sprint_enabled: true, sprint_bonus_percent: 5, sprint_starts_on: istToday(), sprint_ends_on: addDays(istToday(), 28) });
    expect(r.announced).toBeGreaterThan(0);
    const [ann] = await rawSystem((tx) => tx<Record<string, any>[]>`select data from audit_logs where action = 'referral_offer.announced' order by id desc limit 1`);
    expect(ann.data.title).toMatch(/Referral sprint: earn an extra 5%/);
    const s = await GE.getGrowthSettings();
    expect(GE.referralOfferSummary(s, GE.activeSprint(await GE.getGoal()))).toContain("extra 5%");
    // Saving again unchanged doesn't announce twice.
    const again = await IN.saveGoal(admin, { target: 32, by: addDays(istToday(), 28), sprint_enabled: true, sprint_bonus_percent: 5, sprint_starts_on: istToday(), sprint_ends_on: addDays(istToday(), 28) });
    expect(again.announced).toBe(0);

    const ref = await makeClientWithProject(admin, "Sprint");
    const link = await RF.getOrCreateLink(ref.client);
    const e = enquiry();
    await PUB.submitEnquiry(link.token, e, { ip: "198.51.100.50" });
    const [lead] = await rawSystem((tx) => tx<{ id: string }[]>`select id from leads where lower(email) = ${e.email}`);
    const clientId = await RF.convertLeadToClient(admin, lead.id);
    const projectId = await C.createProject(admin, clientId, { name: "Sprint site", project_type: "website", start_date: "2026-10-01", target_delivery_date: "2026-11-15" });
    const inv = await B.createInvoice(admin, projectId, { title: "Advance", amount: 40_000 });
    await B.issueInvoice(admin, inv);
    await B.recordPayment(admin, projectId, { invoice_id: inv, amount: 40_000, method: "upi", paid_on: istToday(), status: "confirmed" });
    const [earn] = await rawSystem((tx) => tx<Record<string, any>[]>`select * from credit_ledger where client_id = ${ref.clientId} and kind = 'earn'`);
    expect(earn.amount).toBe(4000);            // silver 5% + sprint 5% of ₹40,000
    expect(Number(earn.percent)).toBe(10);
    expect(earn.note).toContain("sprint bonus");
  });

  it("rejects a sprint that ends before it starts", async () => {
    await expect(IN.saveGoal(admin, { target: 32, by: "2027-01-31", sprint_enabled: true, sprint_bonus_percent: 5, sprint_starts_on: "2027-01-10", sprint_ends_on: "2027-01-01" })).rejects.toThrow(/end on or after/);
  });
});
