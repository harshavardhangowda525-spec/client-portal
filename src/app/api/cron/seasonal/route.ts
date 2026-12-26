import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { withDb, SYSTEM } from "@/server/core";

export const dynamic = "force-dynamic";

/**
 * One-time "send the seasonal offer now" link, for when the admin can't press the button. It works only with the
 * single-use token stored in app_settings 'seasonal_send_token' (deleted on use), and only sends an offer that is
 * running and hasn't been announced yet (same as the daily job).
 */
export async function GET(req: Request) {
  const got = new URL(req.url).searchParams.get("token") ?? "";
  const ok = await withDb(SYSTEM, async (tx) => {
    const [row] = await tx<{ value: { token?: string } }[]>`select value from app_settings where key = 'seasonal_send_token' for update`;
    const want = row?.value?.token ?? "";
    if (want.length < 32 || got.length !== want.length || !timingSafeEqual(Buffer.from(got), Buffer.from(want))) return false;
    await tx`delete from app_settings where key = 'seasonal_send_token'`;
    return true;
  });
  if (!ok) return NextResponse.json({ error: "Not found" }, { status: 404 });
  const XS = await import("@/server/seasonal");
  if (new URL(req.url).searchParams.get("part") === "email") return NextResponse.json({ ok: true, emailed: await XS.emailSeasonal() });
  const n = await XS.announceSeasonalIfDue();
  try { await (await import("@/server/growth-engine")).flushPush(200); } catch { /* push is best effort */ }
  return NextResponse.json({ ok: true, clients: n });
}
