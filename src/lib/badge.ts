/**
 * The "Website by Infinity Web & Apps" footer badge for sites we build. Plain HTML with inline styles: no script,
 * no tracking pixel, nothing to load. It links to the client's own referral link, so every enquiry from it is
 * credited to them (and shows as channel "badge" in the admin).
 */
export function badgeUrl(referralUrl: string) {
  return `${referralUrl}${referralUrl.includes("?") ? "&" : "?"}src=badge`;
}

export function badgeHtml(referralUrl: string, company = "Infinity Web & Apps", dark = false) {
  const fg = dark ? "#e8ecff" : "#1b2140";
  const bg = dark ? "rgba(255,255,255,.08)" : "rgba(20,30,80,.06)";
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  return `<a href="${esc(badgeUrl(referralUrl))}" target="_blank" rel="noopener" style="display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:999px;background:${bg};color:${fg};font:500 12px/1.2 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;text-decoration:none">`
    + `<span style="font-weight:700;color:#7c5cff">&infin;</span> Website by ${esc(company)} &middot; <span style="text-decoration:underline">Get yours</span></a>`;
}
