import { onWorkers } from "./platform";

type Entry<T> = { expiresAt: number; value?: T; inflight?: Promise<T> };

const store = new Map<string, Entry<unknown>>();

/**
 * Short-lived in-memory cache for read-mostly configuration (business info, UPI details, logo, growth toggles)
 * so client page navigations never open extra database transactions for static agency settings.
 * Automatically bypassed in Vitest so test suites stay completely isolated.
 */
export async function memoTtl<T>(key: string, ttlMs: number, load: () => Promise<T>): Promise<T> {
  if (process.env.VITEST) return load();
  const now = Date.now();
  const hit = store.get(key) as Entry<T> | undefined;
  if (hit && hit.value !== undefined && hit.expiresAt > now) return hit.value;
  // Workers can't wait on work started by another request, so there only finished values are shared.
  if (hit?.inflight && !onWorkers()) return hit.inflight;
  const inflight = load()
    .then((value) => {
      store.set(key, { value, expiresAt: Date.now() + ttlMs });
      return value;
    })
    .catch((err) => {
      store.delete(key);
      throw err;
    });
  store.set(key, { expiresAt: 0, inflight });
  return inflight;
}

export function invalidateMemo(prefix: string) {
  for (const k of store.keys()) {
    if (k === prefix || k.startsWith(`${prefix}:`)) store.delete(k);
  }
}
