import { getCloudflareContext } from "@opennextjs/cloudflare";

type WorkersCtx = { waitUntil(p: Promise<unknown>): void };

/** The current Cloudflare Workers request, or null on Node.js (local dev, tests, scripts, other hosts). */
export function workersRequest(): { ctx: WorkersCtx; databaseUrl?: string } | null {
  if (!onWorkers()) return null;
  const { env, ctx } = getCloudflareContext();
  return { ctx, databaseUrl: (env as { HYPERDRIVE?: { connectionString: string } }).HYPERDRIVE?.connectionString };
}

export const onWorkers = () => globalThis.navigator?.userAgent === "Cloudflare-Workers";

/** Let work finish after the response. Workers would otherwise cancel it once the request ends. */
export function runInBackground(work: Promise<unknown>) {
  const p = work.catch((e) => console.error("[background]", e));
  workersRequest()?.ctx.waitUntil(p);
}

/**
 * Visitor's IP address. On Workers only CF-Connecting-IP is trustworthy: Cloudflare appends to X-Forwarded-For,
 * so its first entry can be faked, which would bypass the sign-in rate limits.
 */
export function clientIp(h: Headers): string | null {
  if (onWorkers()) return h.get("cf-connecting-ip")?.trim() || null;
  return (h.get("x-forwarded-for")?.split(",")[0] ?? h.get("x-real-ip") ?? "").trim() || null;
}
