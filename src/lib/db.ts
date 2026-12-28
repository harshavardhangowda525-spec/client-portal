import postgres from "postgres";
import { workersRequest } from "./platform";

export type Role = "admin" | "client";

/** Authenticated actor. Every data access runs inside a transaction scoped to one of these. */
export type Actor = {
  userId: string;
  role: Role;
  clientId: string | null;
  name: string;
  email: string;
  /** Set when an admin is viewing the portal as this client. Everything is read-only and rolled back. */
  viewAs?: { adminId: string; adminName: string; expiresAt: number };
};

/** Trusted server-only context (authentication, invitations, notification fan-out, scripts). */
export const SYSTEM = { system: true } as const;
export type Ctx = Actor | typeof SYSTEM;

export type Tx = postgres.TransactionSql<Record<string, unknown>>;

const globalForDb = globalThis as unknown as { __sql?: postgres.Sql };

// Workers can't share sockets between requests, so each request gets its own client; Hyperdrive does the pooling.
const sqlByRequest = new WeakMap<object, postgres.Sql>();

export function getSql(): postgres.Sql {
  const req = workersRequest();
  if (req) {
    let sql = sqlByRequest.get(req.ctx);
    if (!sql) {
      if (!req.databaseUrl) throw new Error("The HYPERDRIVE binding is not configured");
      // At most 5: a Worker request can hold 6 open connections, and email or AI calls need one too.
      sql = connect(req.databaseUrl, 5, true);
      sqlByRequest.set(req.ctx, sql);
    }
    return sql;
  }
  if (!globalForDb.__sql) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is not configured");
    const prepare = process.env.DATABASE_PREPARE === "true"
      ? true
      : process.env.DATABASE_PREPARE === "false"
        ? false
        : !/pooler|pgbouncer|:6543\b/i.test(url);
    globalForDb.__sql = connect(url, Number(process.env.DATABASE_POOL_SIZE ?? 10), prepare);
  }
  return globalForDb.__sql;
}

function connect(url: string, max: number, prepare: boolean): postgres.Sql {
  return postgres(url, {
    max,
    idle_timeout: 20,
    connect_timeout: 10,
    max_lifetime: 60 * 30,
    // fetch_types stays on: without it Postgres arrays (text[], uuid[]) are neither parsed nor serialized.
    prepare,
    types: {
      // return numerics as JS numbers (amounts are bounded to 14,2)
      numeric: { to: 1700, from: [1700], serialize: (v: unknown) => String(v), parse: (v: string) => Number(v) },
      // keep dates as YYYY-MM-DD strings to avoid timezone shifts
      date: { to: 1082, from: [1082], serialize: (v: unknown) => String(v), parse: (v: string) => v },
    },
  }) as unknown as postgres.Sql;
}

export async function closeSql() {
  if (globalForDb.__sql) {
    await globalForDb.__sql.end({ timeout: 5 });
    globalForDb.__sql = undefined;
  }
}

function isSystem(ctx: Ctx): ctx is typeof SYSTEM {
  return (ctx as typeof SYSTEM).system === true;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function safeRole(role: string): "admin" | "client" | "system" {
  if (role === "admin" || role === "client" || role === "system") return role;
  throw new Error("Invalid actor role");
}

function safeUuidOrEmpty(id: string | null | undefined): string {
  if (!id) return "";
  if (UUID_RE.test(id)) return id;
  throw new Error("Invalid UUID in actor context");
}

/**
 * Simple-protocol (zero-parameter) set_config statement so poolers (`prepare: false`)
 * never pay a 2-RTT Parse/Describe flush and pipeline it in the same TCP packet as the first query.
 */
function contextSql(ctx: Ctx): string {
  if (isSystem(ctx)) return "select set_config('app.role', 'system', true)";
  const role = safeRole(ctx.role);
  const uid = safeUuidOrEmpty(ctx.userId);
  const cid = safeUuidOrEmpty(ctx.clientId);
  return `select set_config('app.role', '${role}', true), set_config('app.user_id', '${uid}', true), set_config('app.client_id', '${cid}', true)`;
}

/**
 * Run `fn` in a transaction whose Postgres session variables identify the actor,
 * so Row Level Security policies apply to every statement.
 */
class Rollback<T> { constructor(readonly value: T) {} }

export async function withDb<T>(ctx: Ctx, fn: (tx: Tx) => Promise<T>): Promise<T> {
  const sql = getSql();
  if (!isSystem(ctx) && ctx.viewAs) {
    // "View as client": run with the client's permissions, then roll back so nothing the page does
    // (view tracking, read markers…) is ever saved.
    try {
      await sql.begin(async (tx) => {
        await tx.unsafe(contextSql(ctx));
        throw new Rollback(await fn(tx as unknown as Tx));
      });
    } catch (e) {
      if (e instanceof Rollback) return e.value as T;
      throw e;
    }
    throw new Error("unreachable");
  }
  return sql.begin(async (tx) => {
    await tx.unsafe(contextSql(ctx));
    return fn(tx as unknown as Tx);
  }) as Promise<T>;
}
