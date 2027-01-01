/** What the referral offer promises, shared by the server and the pages (no server code here). */
export type GiftKind = "maintenance_months" | "change_requests" | "upgrades" | "redesign" | "new_website";
export type RewardTier = { key: "t1" | "t2" | "t3" | "t4"; from: number; kind: GiftKind; quantity: number; months: number };

export const UPGRADES = [
  { key: "page", name: "A new page", text: "Offers, gallery, team or services", icon: "file" },
  { key: "whatsapp", name: "WhatsApp button", text: "Customers message you in one tap", icon: "chat" },
  { key: "form", name: "Enquiry form", text: "New enquiries reach your email", icon: "send" },
  { key: "reviews", name: "Reviews and map", text: "Your Google reviews and location", icon: "star" },
  { key: "banner", name: "Festival banner", text: "An offer on your home page", icon: "gift" },
] as const;

const s = (n: number) => (n === 1 ? "" : "s");
export const monthsText = (n: number) => `${n} month${s(n)} of free maintenance`;
export function giftName(kind: string, n: number) {
  if (kind === "upgrades") return `${n} free website upgrade${s(n)}`;
  if (kind === "redesign") return "Full website redesign";
  if (kind === "new_website") return "A brand-new website";
  return kind === "change_requests" ? `${n} free website change${s(n)}` : monthsText(n);
}
/** ₹10,000 · ₹1 lakh · ₹1.5 lakh */
export const rupees = (n: number) => (n >= 100_000 && n % 10_000 === 0 ? `₹${n / 100_000} lakh` : `₹${n.toLocaleString("en-IN")}`);
