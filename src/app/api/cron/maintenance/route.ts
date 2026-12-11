import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { runMaintenanceJob } from "@/server/maintenance";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

function authorized(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || secret.length < 16) return false;
  const got = Buffer.from(req.headers.get("authorization") ?? "");
  const want = Buffer.from(`Bearer ${secret}`);
  return got.length === want.length && timingSafeEqual(got, want);
}

/** Daily maintenance check. Vercel Cron calls this with `Authorization: Bearer $CRON_SECRET`. */
export async function GET(req: Request) {
  if (!authorized(req)) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const summary = await runMaintenanceJob({ trigger: "cron" });
    // The same daily run also handles referral reminders and follow-ups (keeps within Vercel's cron limits).
    let referrals: unknown = null;
    try { referrals = await (await import("@/server/referral-jobs")).runReferralJob(); } catch (e) { console.error("[cron referrals]", e); referrals = { error: "failed" }; }
    let growth: unknown = null;
    try { growth = await (await import("@/server/growth-engine")).runGrowthJob(); } catch (e) { console.error("[cron growth]", e); growth = { error: "failed" }; }
    return NextResponse.json({ ok: summary.errors.length === 0, summary, referrals, growth });
  } catch (e) {
    console.error("[cron maintenance]", e);
    return NextResponse.json({ ok: false, error: "Maintenance check failed" }, { status: 500 });
  }
}
export const POST = GET;
