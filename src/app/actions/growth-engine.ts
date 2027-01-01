"use server";

import { headers } from "next/headers";
import * as GE from "@/server/growth-engine";
import { run, form, checkbox, type ActionState } from "./run";

// ---- Web push (any signed-in user) ----
export async function savePushAction(sub: unknown): Promise<ActionState> {
  const ua = (await headers()).get("user-agent");
  return run("any", async (a) => { await GE.savePushSubscription(a, sub, ua); return "Notifications are on for this device."; });
}
export async function removePushAction(endpoint: string): Promise<ActionState> {
  return run("any", async (a) => { await GE.removePushSubscription(a, endpoint); return "Notifications are off for this device."; });
}

// ---- Client: wallet, offers, preferences ----
export async function requestRedemptionAction(_: ActionState, fd: FormData) {
  return run("client", async (a) => { await GE.requestRedemption(a, form(fd)); return "Request sent. Our team will apply your credits to the right invoice and confirm."; });
}
export async function cancelRedemptionAction(id: string, _: ActionState) {
  return run("client", async (a) => { await GE.cancelRedemption(a, id); return "Request cancelled. Your credits are back in your wallet."; });
}
export async function checkCouponAction(_: ActionState, fd: FormData) {
  return run("client", async (a) => {
    const r = await GE.checkCoupon(a, String(fd.get("code") ?? ""), Number(fd.get("purchase") || 0));
    return { message: `${r.code} works: ₹${r.discount.toLocaleString("en-IN")} off ${r.name}.`, data: r as unknown as Record<string, unknown> };
  });
}
export async function growthPreferencesAction(_: ActionState, fd: FormData) {
  return run("client", async (a) => {
    await GE.setReferralPreferences(a, {
      show_name: checkbox(fd, "show_name"), offers_on_login: checkbox(fd, "offers_on_login"),
      offers_opt_out: !checkbox(fd, "offers_allowed"), notify_push: checkbox(fd, "notify_push"),
    });
    return "Preferences saved.";
  });
}
// ---- Admin ----
export async function saveGrowthSettingsAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => {
    const f = form(fd) as Record<string, string>;
    const tiers = (["silver", "gold", "platinum"] as const).map((k) => ({ key: k, name: f[`${k}_name`], percent: f[`${k}_percent`], min_referrals: f[`${k}_min`], benefits: f[`${k}_benefits`] ?? "" }));
    const n = await GE.saveGrowthSettings(a, {
      enabled: checkbox(fd, "enabled"), tiers, cap_per_referral: f.cap_per_referral, pending_days: f.pending_days, expiry_months: f.expiry_months,
      max_bill_percent: f.max_bill_percent, offer_messages_per_week: f.offer_messages_per_week, approve_messages: checkbox(fd, "approve_messages"),
      welcome: { enabled: checkbox(fd, "welcome_enabled"), percent: f.welcome_percent, max_discount: f.welcome_max, days: f.welcome_days },
      follow_ups: { no_demo_days: f.no_demo_days, quote_unanswered_days: f.quote_unanswered_days, coupon_expiring_days: f.coupon_expiring_days,
        unused_credits_days: f.unused_credits_days, expiring_credits_days: f.expiring_credits_days },
    });
    return n ? `Growth engine settings saved. Referral rewards went up, so ${n} client${n === 1 ? " was" : "s were"} notified.` : "Growth engine settings saved.";
  });
}
export async function decideRedemptionAction(id: string, _: ActionState, fd: FormData) {
  return run("admin", async (a) => { await GE.decideRedemption(a, id, form(fd)); return fd.get("action") === "reject" ? "Rejected. The credits went back to the client." : "Credits applied and the client was notified."; });
}
export async function adjustCreditsAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => { await GE.adjustCredits(a, String(fd.get("client_id") ?? ""), form(fd)); return "Credits adjusted."; });
}
export async function createCouponAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => {
    const r = await GE.createCoupon(a, { ...form(fd), notify: checkbox(fd, "notify") });
    return `Coupon ${r.code} created${r.notified ? ` and ${r.notified} client${r.notified === 1 ? "" : "s"} notified` : ""}. Text it to clients from Text offers.`;
  });
}
export async function setCouponActiveAction(id: string, active: boolean, _: ActionState) {
  return run("admin", async (a) => { await GE.setCouponActive(a, id, active); return active ? "Coupon turned on." : "Coupon turned off."; });
}
export async function applyCouponAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => {
    const r = await GE.applyCouponToInvoice(a, String(fd.get("invoice_id") ?? ""), String(fd.get("code") ?? ""));
    return `${r.code} applied: ₹${r.discount.toLocaleString("en-IN")} off the invoice.`;
  });
}
export async function createCampaignAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => {
    const f = form(fd);
    const r = await GE.createCampaign(a, { ...f, require_approval: checkbox(fd, "require_approval"),
      reminder_days: fd.getAll("reminder_days[]").map(String), channels: fd.getAll("channels[]").map(String) });
    const now = r.announced ? ` ${r.announced} notified now.` : r.queued ? ` ${r.queued} messages are waiting for your approval.` : "";
    return `Campaign created for ${r.recipients} client${r.recipients === 1 ? "" : "s"} with code ${r.code}.${now} Text it to clients from Text offers.`;
  });
}
export async function cancelCampaignAction(id: string, _: ActionState) {
  return run("admin", async (a) => { await GE.cancelCampaign(a, id); return "Campaign cancelled and its code turned off."; });
}
export async function approveCampaignMessagesAction(id: string, _: ActionState) {
  return run("admin", async (a) => `${await GE.approveCampaignMessages(a, id)} messages sent.`);
}
export async function sendTestPushAction(_: ActionState) {
  return run("any", async (a) => { await GE.sendTestPush(a); return "Test sent. It should appear in a few seconds."; });
}
export async function announceReferralOfferAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => {
    const n = await GE.announceReferralOffer(a, { ...form(fd), email: checkbox(fd, "email") });
    return `${n ? `Shown to ${n} client${n === 1 ? "" : "s"} in the portal.` : "Saved."} Now text it to clients from Text offers.`;
  });
}
export async function markOffersSeenAction() {
  return run("client", async (a) => { await GE.markOffersSeen(a); });
}
export async function markSmsSentAction(key: string, clientId: string, sent: boolean) {
  return run("admin", async (a) => { await GE.markSmsSent(a, key, clientId, sent); });
}
export async function smsOptOutAction(clientId: string) {
  return run("admin", async (a) => { await GE.smsOptOut(a, clientId); return "Marked as opted out. They won't get offers again."; });
}

// ---- inbound growth: goal, referral sprint ----
export async function saveGoalAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => {
    const { saveGoal } = await import("@/server/inbound");
    const r = await saveGoal(a, { ...form(fd), sprint_enabled: checkbox(fd, "sprint_enabled") });
    return r.announced ? `Saved. ${r.announced} client${r.announced === 1 ? " was" : "s were"} told about the sprint; it's also ready in Text offers.` : "Saved.";
  });
}

// ---- seasonal referral offer (Christmas) ----
export async function claimGiftAction(giftId: string, _: ActionState, fd: FormData) {
  return run("client", async (a) => (await import("@/server/seasonal")).useGift(a, giftId, form(fd)));
}
export async function saveSeasonalAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => {
    await (await import("@/server/seasonal")).saveSeasonal(a, { ...form(fd), enabled: checkbox(fd, "enabled"), theme: checkbox(fd, "theme") });
    return "Saved.";
  });
}
export async function announceSeasonalAction() {
  return run("admin", async (a) => {
    const n = await (await import("@/server/seasonal")).announceSeasonal(a);
    return `Sent to ${n} client${n === 1 ? "" : "s"} (portal, phone and email). Their texts are ready in Text offers.`;
  });
}
export async function saveRewardsAction(_: ActionState, fd: FormData) {
  return run("admin", async (a) => {
    await (await import("@/server/referral-rewards")).saveRewards(a, { ...form(fd), enabled: checkbox(fd, "enabled"), early_on: checkbox(fd, "early_on") });
    return "Saved.";
  });
}
export async function announceRewardsAction() {
  return run("admin", async (a) => {
    const n = await (await import("@/server/referral-rewards")).announceRewards(a);
    return `Sent to ${n} client${n === 1 ? "" : "s"}. Their texts are ready in Text offers.`;
  });
}
export async function setGiftAction(giftId: string, op: string) {
  return run("admin", async (a) => { await (await import("@/server/seasonal")).setGift(a, giftId, op); return "Updated."; });
}
