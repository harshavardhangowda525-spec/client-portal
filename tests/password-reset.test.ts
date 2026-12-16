import { describe, it, expect, vi, beforeAll } from "vitest";
import { makeAdmin, makeClientWithProject, rawSystem } from "./helpers";
import type { Actor } from "@/lib/db";

const mail: { to: string; subject: string; text: string; purpose: string }[] = [];
vi.mock("@/server/delivery", async (orig) => ({
  ...(await orig<typeof import("@/server/delivery")>()),
  sendEmail: async (m: { to: string; subject: string; text: string; purpose: string }) => { mail.push(m); return { status: "sent" }; },
}));

import * as A from "@/server/auth";
import { setPortalAccess } from "@/server/clients";

let admin: Actor;
beforeAll(async () => { admin = await makeAdmin(); });
const linkFor = (email: string) => {
  const m = [...mail].reverse().find((x) => x.to === email && x.purpose === "password_reset");
  return m?.text.match(/\/reset-password\/([A-Za-z0-9_-]+)/)?.[1] ?? null;
};

describe("Forgot password", () => {
  it("an admin resets a forgotten password by email, the link works once, and old sessions end", async () => {
    const old = await A.login(admin.email, "Sup3rSecretPass");
    expect((await A.requestPasswordReset(admin.email.toUpperCase(), "198.51.100.7")).sent).toBe(true);
    const token = linkFor(admin.email)!;
    expect(token).toBeTruthy();
    expect((await A.inspectPasswordReset(token)).email).toBe(admin.email);
    const [row] = await rawSystem((tx) => tx<{ token_hash: string }[]>`select token_hash from password_resets where user_id = ${admin.userId} order by created_at desc limit 1`);
    expect(row.token_hash).not.toContain(token); // only the hash is stored

    await expect(A.resetPassword(token, "short", null, null)).rejects.toThrow(/at least 10/);
    const s = await A.resetPassword(token, "BrandNewPass42", null, null);
    expect(s.role).toBe("admin");
    expect(await A.actorFromToken(old.token)).toBeNull(); // signed out everywhere else
    expect(await A.actorFromToken(s.token)).not.toBeNull();
    await expect(A.login(admin.email, "Sup3rSecretPass")).rejects.toThrow(/Incorrect/);
    await A.login(admin.email, "BrandNewPass42");
    await expect(A.resetPassword(token, "AnotherPass99", null, null)).rejects.toThrow(/invalid, has expired or has already been used/);
    expect(mail.some((m) => m.to === admin.email && m.purpose === "password_changed")).toBe(true);
  });

  it("a newer link replaces the old one, and expired links don't work", async () => {
    const c = await makeClientWithProject(admin, "Reset");
    await A.requestPasswordReset(c.email, "198.51.100.8");
    const first = linkFor(c.email)!;
    await A.requestPasswordReset(c.email, "198.51.100.8");
    const second = linkFor(c.email)!;
    expect(second).not.toBe(first);
    expect((await A.inspectPasswordReset(first)).valid).toBe(false);
    await rawSystem((tx) => tx`update password_resets set expires_at = now() - interval '1 minute' where user_id = (select id from users where email = ${c.email}) and used_at is null`);
    await expect(A.resetPassword(second, "ClientNewPass1", null, null)).rejects.toThrow(/expired/);
  });

  it("unknown, disabled and revoked accounts get no email, and requests are rate-limited", async () => {
    const before = mail.length;
    expect((await A.requestPasswordReset("nobody-here@example.test", "198.51.100.9")).sent).toBe(false);
    const c = await makeClientWithProject(admin, "Revoked");
    await setPortalAccess(admin, c.clientId, false);
    expect((await A.requestPasswordReset(c.email, "198.51.100.10")).sent).toBe(false);
    expect(mail.length).toBe(before);
    await expect(A.requestPasswordReset("not-an-email", null)).rejects.toThrow(/valid email/);

    const d = await makeClientWithProject(admin, "Limit");
    for (let i = 0; i < 3; i++) await A.requestPasswordReset(d.email, `203.0.113.${i + 1}`);
    await expect(A.requestPasswordReset(d.email, "203.0.113.50")).rejects.toThrow(/Too many/);
    for (let i = 0; i < 10; i++) await A.requestPasswordReset(`spray${i}@example.test`, "203.0.113.99");
    await expect(A.requestPasswordReset("spray-last@example.test", "203.0.113.99")).rejects.toThrow(/Too many/);
  });

  it("a reset clears the failed-sign-in lockout", async () => {
    const c = await makeClientWithProject(admin, "Locked");
    for (let i = 0; i < 5; i++) await expect(A.login(c.email, "wrong-password-1")).rejects.toThrow();
    await expect(A.login(c.email, "ClientPass123")).rejects.toThrow(/Too many/);
    await A.requestPasswordReset(c.email, "198.51.100.11");
    await A.resetPassword(linkFor(c.email)!, "UnlockedPass12", null, null);
    await A.login(c.email, "UnlockedPass12");
  });
});
