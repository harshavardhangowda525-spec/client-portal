import http from "node:http";
import https from "node:https";
import dns from "node:dns";
import net from "node:net";
import zlib from "node:zlib";
import { withDb, SYSTEM } from "./core";
import { onWorkers } from "@/lib/platform";
import { AppError } from "@/lib/errors";
import { sha256 } from "@/lib/crypto";
import { istToday } from "@/lib/dates";

/**
 * Free website check: a lead magnet on the public /start page. A visitor enters their site's address, we fetch the
 * home page once (server-side, with no access to private networks) and score what a customer would notice:
 * security, speed, mobile, Google basics, and whether visitors can easily call, WhatsApp or enquire.
 * Nothing is paid for and no third-party service is used.
 */

export type CheckItem = { key: string; label: string; status: "pass" | "warn" | "fail"; detail: string; fix?: string; weight: number };
export type CheckReport = { id: string; url: string; host: string; score: number; items: CheckItem[]; ms: number };

const MAX_BYTES = 1_500_000;
const TIMEOUT_MS = 9000;
const PER_VISITOR_PER_DAY = 8;

// ---------------------------------------------------------------------------
// Fetching safely: only public addresses, ports 80/443, a few redirects, a size and time limit.
// ---------------------------------------------------------------------------
const blocked = new net.BlockList();
for (const [a, p] of [["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4]] as const) {
  blocked.addSubnet(a, p, "ipv4");
}
for (const [a, p] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["2001:db8::", 32]] as const) {
  blocked.addSubnet(a, p, "ipv6");
}

/** True for loopback, private, link-local, carrier-grade NAT, documentation, multicast and reserved addresses. */
export function isPrivateAddress(ip: string): boolean {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return isPrivateAddress(mapped[1]);
  const family = net.isIP(ip);
  if (!family) return true;
  return blocked.check(ip, family === 4 ? "ipv4" : "ipv6");
}

/** Normalise what a visitor typed ("mysalon.in", "www.x.com/page") into an http(s) URL, or explain why not. */
export function normaliseSiteUrl(input: string): URL {
  let s = String(input ?? "").trim();
  if (!s || s.length > 500) throw new AppError("Please enter your website address, e.g. mybusiness.in");
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  let u: URL;
  try { u = new URL(s); } catch { throw new AppError("That doesn't look like a website address. Try something like mybusiness.in"); }
  if (!["http:", "https:"].includes(u.protocol)) throw new AppError("Please enter a website address starting with http or https.");
  if (u.username || u.password) throw new AppError("Please enter the address without a username or password.");
  if (u.port && !["80", "443"].includes(u.port)) throw new AppError("Please enter the address without a port number.");
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if (net.isIP(host.replace(/^\[|\]$/g, "")) || !/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) || host.endsWith(".local") || host.endsWith(".internal") || host === "localhost") {
    throw new AppError("Please enter a public website address, e.g. mybusiness.in");
  }
  u.hash = "";
  return u;
}

/** DNS lookup that refuses private addresses, so a redirect or a DNS trick can't reach internal services. */
const safeLookup: net.LookupFunction = (hostname, options, cb) => {
  dns.lookup(hostname, { all: true, family: 0 }, (err, addresses) => {
    if (err) return cb(err, "", 4);
    const list = addresses as dns.LookupAddress[];
    const ok = list.filter((a) => !isPrivateAddress(a.address));
    if (!ok.length || ok.length !== list.length) return cb(Object.assign(new Error("blocked address"), { code: "EBLOCKED" }), "", 4);
    if ((options as { all?: boolean }).all) return (cb as unknown as (e: null, a: dns.LookupAddress[]) => void)(null, ok);
    cb(null, ok[0].address, ok[0].family);
  });
};

type Fetched = { url: URL; status: number; headers: http.IncomingHttpHeaders; body: string; ms: number; redirectedToHttps: boolean };

/** Workers has no custom DNS lookup, but also no route to private networks. fetch() decompresses for us. */
async function getOnceOnWorkers(u: URL, deadline: number): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  try {
    const res = await fetch(u, {
      redirect: "manual", signal: AbortSignal.timeout(Math.max(1000, deadline - Date.now())),
      headers: { "user-agent": "Mozilla/5.0 (compatible; WebsiteCheck/1.0)", accept: "text/html,application/xhtml+xml", "accept-language": "en-IN,en;q=0.9" },
    });
    const headers = Object.fromEntries(res.headers) as http.IncomingHttpHeaders;
    const chunks: Uint8Array[] = [];
    let size = 0;
    const reader = res.status >= 300 && res.status < 400 ? undefined : res.body?.getReader();
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.length;
      if (size > MAX_BYTES) { await reader.cancel(); break; }
      chunks.push(value);
    }
    return { status: res.status, headers, body: Buffer.concat(chunks) };
  } catch (e) {
    if ((e as Error).name === "TimeoutError") throw Object.assign(new Error("timeout"), { code: "ETIMEOUT" });
    throw e;
  }
}

function getOnce(u: URL, deadline: number): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  if (onWorkers()) return getOnceOnWorkers(u, deadline);
  return new Promise((resolve, reject) => {
    const lib = u.protocol === "https:" ? https : http;
    const req = lib.request(u, {
      method: "GET", lookup: safeLookup, timeout: Math.max(1000, deadline - Date.now()), agent: false,
      headers: { "user-agent": "Mozilla/5.0 (compatible; WebsiteCheck/1.0)", accept: "text/html,application/xhtml+xml", "accept-encoding": "gzip, deflate, br", "accept-language": "en-IN,en;q=0.9" },
    }, (res) => {
      const status = res.statusCode ?? 0;
      if (status >= 300 && status < 400) { res.resume(); return resolve({ status, headers: res.headers, body: Buffer.alloc(0) }); }
      const enc = String(res.headers["content-encoding"] ?? "").toLowerCase();
      const stream = enc.includes("br") ? res.pipe(zlib.createBrotliDecompress()) : enc.includes("gzip") ? res.pipe(zlib.createGunzip())
        : enc.includes("deflate") ? res.pipe(zlib.createInflate()) : res;
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on("data", (c: Buffer) => { size += c.length; if (size > MAX_BYTES) { req.destroy(); resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }); } else chunks.push(c); });
      stream.on("end", () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
      stream.on("error", () => resolve({ status, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEOUT" })));
    req.on("error", reject);
    req.end();
  });
}

async function fetchSite(start: URL): Promise<Fetched> {
  const t0 = Date.now();
  const deadline = t0 + TIMEOUT_MS;
  let u = start;
  let redirectedToHttps = false;
  for (let hop = 0; hop < 5; hop++) {
    const r = await getOnce(u, deadline);
    if (r.status >= 300 && r.status < 400 && r.headers.location) {
      const next = new URL(String(r.headers.location), u);
      if (!["http:", "https:"].includes(next.protocol) || (next.port && !["80", "443"].includes(next.port))) throw new AppError("The site redirects somewhere we can't check.");
      if (u.protocol === "http:" && next.protocol === "https:") redirectedToHttps = true;
      u = next;
      continue;
    }
    return { url: u, status: r.status, headers: r.headers, body: r.body.toString("utf8"), ms: Date.now() - t0, redirectedToHttps };
  }
  throw new AppError("The site redirects too many times to check.");
}

// ---------------------------------------------------------------------------
// Scoring (pure, so it can be tested without the network)
// ---------------------------------------------------------------------------
const attr = (tag: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(tag)?.slice(2).find((x) => x != null) ?? null;
const tags = (html: string, name: string) => html.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) ?? [];
const metaContent = (html: string, key: string) => {
  for (const t of tags(html, "meta")) {
    const n = (attr(t, "name") ?? attr(t, "property") ?? "").toLowerCase();
    if (n === key) return (attr(t, "content") ?? "").trim();
  }
  return null;
};
const decode = (s: string) => s.replace(/&amp;/g, "&").replace(/&#39;|&apos;/g, "'").replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/\s+/g, " ").trim();

export function analyse(p: { html: string; finalUrl: string; httpsRedirect: boolean; startedHttp: boolean; ms: number; status: number; year?: number }): { score: number; items: CheckItem[] } {
  const html = p.html.slice(0, MAX_BYTES);
  const lower = html.toLowerCase();
  const items: CheckItem[] = [];
  const add = (i: CheckItem) => items.push(i);
  const year = p.year ?? new Date().getFullYear();

  const secure = p.finalUrl.startsWith("https://");
  add({ key: "https", label: "Secure (https)", weight: 14, status: secure ? "pass" : "fail",
    detail: secure ? (p.startedHttp && p.httpsRedirect ? "Visitors are moved to the secure version automatically." : "The site loads securely.") : "Browsers mark this site as \"Not secure\", which scares customers away.",
    fix: secure ? undefined : "Install a free SSL certificate and redirect http to https." });

  const s = p.ms / 1000;
  add({ key: "speed", label: "Loading speed", weight: 14, status: p.ms < 1800 ? "pass" : p.ms < 4000 ? "warn" : "fail",
    detail: `The home page took ${s.toFixed(1)} s to arrive${p.ms >= 1800 ? ". About half of mobile visitors leave if a page takes over 3 seconds." : "."}`,
    fix: p.ms >= 1800 ? "Faster hosting, caching and lighter images usually halve this." : undefined });

  const kb = Math.round(Buffer.byteLength(html) / 1024);
  add({ key: "weight", label: "Page size", weight: 4, status: kb < 300 ? "pass" : kb < 900 ? "warn" : "fail",
    detail: `The page's HTML is ${kb} KB${kb >= 300 ? ", which is heavy for phones on mobile data" : ""}.`, fix: kb >= 300 ? "Trim unused code and builders' bloat." : undefined });

  const viewport = metaContent(html, "viewport");
  add({ key: "mobile", label: "Works on phones", weight: 14, status: viewport && /width\s*=\s*device-width/i.test(viewport) ? "pass" : "fail",
    detail: viewport && /device-width/i.test(viewport) ? "The page is set up for mobile screens." : "The page isn't set up for mobile screens, so it shows tiny or zoomed out on phones, where most of your customers are.",
    fix: viewport && /device-width/i.test(viewport) ? undefined : "Make the design responsive (mobile-first)." });

  const title = decode(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
  add({ key: "title", label: "Google title", weight: 8, status: title.length >= 10 && title.length <= 65 ? "pass" : title ? "warn" : "fail",
    detail: title ? `“${title.slice(0, 90)}” (${title.length} characters${title.length > 65 ? ", Google cuts it off after about 60" : title.length < 10 ? ", too short to tell Google what you do" : ""}).` : "The page has no title, so Google has nothing good to show in search results.",
    fix: title.length >= 10 && title.length <= 65 ? undefined : "Write a title with your service and town, e.g. \"Bridal makeup in Jayanagar | Glow Studio\"." });

  const desc = decode(metaContent(html, "description") ?? "");
  add({ key: "description", label: "Google description", weight: 6, status: desc.length >= 50 && desc.length <= 170 ? "pass" : desc ? "warn" : "fail",
    detail: desc ? `${desc.length} characters${desc.length < 50 ? ", a little short" : desc.length > 170 ? ", Google will cut it short" : ""}.` : "There's no description, so Google picks random text from the page for your search result.",
    fix: desc.length >= 50 && desc.length <= 170 ? undefined : "Add a 1–2 sentence description that makes people click." });

  const h1 = (html.match(/<h1\b/gi) ?? []).length;
  add({ key: "h1", label: "Main heading", weight: 4, status: h1 === 1 ? "pass" : h1 > 1 ? "warn" : "fail",
    detail: h1 === 1 ? "The page has one clear main heading." : h1 > 1 ? `The page has ${h1} main headings, which muddles what it's about for Google.` : "There's no main heading telling visitors and Google what you do.",
    fix: h1 === 1 ? undefined : "Use one clear headline that says what you offer and where." });

  const imgs = tags(html, "img");
  const noAlt = imgs.filter((t) => !(attr(t, "alt") ?? "").trim()).length;
  if (imgs.length) add({ key: "alt", label: "Image descriptions", weight: 3, status: noAlt === 0 ? "pass" : noAlt / imgs.length < 0.5 ? "warn" : "fail",
    detail: noAlt ? `${noAlt} of ${imgs.length} images have no description, so Google Images can't find them.` : `All ${imgs.length} images are described.`,
    fix: noAlt ? "Add short alt text to each image." : undefined });

  const tel = /href\s*=\s*["']?tel:/i.test(html);
  const wa = /(wa\.me\/|api\.whatsapp\.com|whatsapp:\/\/|web\.whatsapp\.com)/i.test(html);
  add({ key: "call", label: "Tap to call or WhatsApp", weight: 12, status: tel && wa ? "pass" : tel || wa ? "warn" : "fail",
    detail: tel && wa ? "Visitors can call or WhatsApp you in one tap." : tel ? "There's a call button but no WhatsApp button, which is how most customers in India prefer to reach a business." : wa ? "There's a WhatsApp button but no tap-to-call link." : "Visitors can't call or WhatsApp you in one tap. Each extra step loses enquiries.",
    fix: tel && wa ? undefined : "Add a sticky \"Call\" and \"WhatsApp\" button on mobile." });

  const form = /<form\b/i.test(html) || /(calendly\.com|booking|book-now|book now|appointment)/i.test(lower);
  add({ key: "enquiry", label: "Enquiry or booking", weight: 8, status: form ? "pass" : "fail",
    detail: form ? "There's a way to enquire or book on the page." : "There's no enquiry form or online booking on the home page, so visitors who don't want to call simply leave.",
    fix: form ? undefined : "Add a short enquiry form or online booking (it works while you sleep)." });

  const og = !!metaContent(html, "og:image") && !!metaContent(html, "og:title");
  add({ key: "social", label: "WhatsApp & social preview", weight: 4, status: og ? "pass" : "warn",
    detail: og ? "Links to the site show a proper preview with an image." : "When someone shares your link on WhatsApp or Instagram, it shows no image or a plain link.",
    fix: og ? undefined : "Add Open Graph tags with a good preview image." });

  const ld = /application\/ld\+json/i.test(html);
  const local = ld && /"(LocalBusiness|Organization|Restaurant|Store|MedicalBusiness|BeautySalon|HealthAndBeautyBusiness|ProfessionalService|Dentist|HairSalon|AutoRepair|LodgingBusiness)"/i.test(html);
  add({ key: "schema", label: "Google business details", weight: 4, status: local ? "pass" : "warn",
    detail: local ? "The page tells Google your business details (structured data)." : "Google isn't given your business details (address, hours, phone) in a form it can show directly in search and Maps.",
    fix: local ? undefined : "Add LocalBusiness structured data." });

  const analytics = /(googletagmanager\.com|google-analytics\.com|gtag\(|clarity\.ms|plausible\.io|fbq\(|connect\.facebook\.net)/i.test(html);
  add({ key: "analytics", label: "Visitor tracking", weight: 3, status: analytics ? "pass" : "warn",
    detail: analytics ? "Visits are being measured." : "No visitor analytics found, so you can't tell how many people visit or where they come from.",
    fix: analytics ? undefined : "Install free analytics (e.g. Google Analytics)." });

  const years = [...html.matchAll(/(?:©|&copy;|copyright)\s*(?:[^<\d]{0,30})((?:19|20)\d{2})(?:\s*[-–]\s*((?:19|20)\d{2}))?/gi)].map((m) => Number(m[2] ?? m[1]));
  if (years.length) {
    const y = Math.max(...years);
    add({ key: "fresh", label: "Looks up to date", weight: 2, status: y >= year - 1 ? "pass" : "warn",
      detail: y >= year - 1 ? "The footer is current." : `The footer still says ${y}, which makes the business look inactive.`, fix: y >= year - 1 ? undefined : "Update the copyright year (or make it automatic)." });
  }

  if (p.status >= 400) add({ key: "status", label: "Page loads", weight: 10, status: "fail", detail: `The site answered with an error (${p.status}).`, fix: "Fix the error so visitors (and Google) can see the page." });

  const total = items.reduce((s, i) => s + i.weight, 0);
  const got = items.reduce((s, i) => s + (i.status === "pass" ? i.weight : i.status === "warn" ? i.weight / 2 : 0), 0);
  return { score: Math.round((got / total) * 100), items };
}

// ---------------------------------------------------------------------------
// Public entry point
// ---------------------------------------------------------------------------
const visitorHash = (ip: string | null | undefined) => sha256(`check|${ip || "unknown"}|${istToday()}`);

export async function runWebsiteCheck(input: string, ip?: string | null): Promise<CheckReport> {
  const start = normaliseSiteUrl(input);
  const visitor = visitorHash(ip);
  const [{ n, global }] = await withDb(SYSTEM, (tx) => tx<{ n: number; global: number }[]>`
    select (select count(*)::int from website_checks where visitor = ${visitor} and created_at > now() - interval '1 day') as n,
           (select count(*)::int from website_checks where created_at > now() - interval '1 hour') as global`);
  if (n >= PER_VISITOR_PER_DAY) throw new AppError("You've run quite a few checks today. Send us an enquiry and we'll review your site personally.");
  if (global >= 300) throw new AppError("Our website checker is busy right now. Please try again in a few minutes.");

  let report: { score: number; items: CheckItem[] } | null = null;
  let error: string | null = null;
  let finalUrl = start.toString();
  let ms = 0;
  try {
    const f = await fetchSite(start);
    finalUrl = f.url.toString();
    ms = f.ms;
    const type = String(f.headers["content-type"] ?? "");
    if (type && !/html/i.test(type)) throw new AppError("That address doesn't return a web page we can check.");
    report = analyse({ html: f.body, finalUrl, httpsRedirect: f.redirectedToHttps, startedHttp: start.protocol === "http:", ms: f.ms, status: f.status });
  } catch (e) {
    const code = (e as { code?: string }).code;
    error = e instanceof AppError ? e.message
      : code === "ENOTFOUND" || code === "EAI_AGAIN" ? "We couldn't find that website. Check the spelling, or it may not be online."
      : code === "EBLOCKED" ? "Please enter a public website address."
      : code === "ETIMEOUT" ? "The website took too long to respond (over 9 seconds). That alone loses most visitors."
      : code?.startsWith("ERR_TLS") || code === "CERT_HAS_EXPIRED" || code === "DEPTH_ZERO_SELF_SIGNED_CERT" || code === "UNABLE_TO_VERIFY_LEAF_SIGNATURE" ? "The website's security certificate is broken, so browsers show a warning instead of your site."
      : "We couldn't load that website right now.";
  }
  const [row] = await withDb(SYSTEM, (tx) => tx<{ id: string }[]>`
    insert into website_checks (url, host, score, results, error, visitor)
    values (${finalUrl.slice(0, 500)}, ${start.hostname.slice(0, 255)}, ${report?.score ?? null}, ${tx.json((report?.items ?? []) as never)}, ${error}, ${visitor}) returning id`);
  if (!report) throw new AppError(error ?? "We couldn't load that website right now.");
  return { id: row.id, url: finalUrl, host: start.hostname, score: report.score, items: report.items, ms };
}

/** For the admin lead page: the check a lead ran before enquiring. */
export async function websiteCheckForLead(tx: import("@/lib/db").Tx, id: string | null) {
  if (!id) return null;
  const [c] = await tx<{ url: string; score: number | null; results: CheckItem[]; created_at: Date }[]>`select url, score, results, created_at from website_checks where id = ${id}`;
  return c ?? null;
}
