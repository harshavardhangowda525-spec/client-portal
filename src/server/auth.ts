import { withDb, SYSTEM, type Actor, audit } from "./core";
import { hashPassword, randomToken, sha256, verifyPassword } from "@/lib/crypto";
import { AppError } from "@/lib/errors";

export const SESSION_TTL_DAYS = 14;
const MAX_FAILED_PER_EMAIL = 5;
const MAX_FAILED_PER_IP = 25;
const WINDOW_MINUTES = 15;

// Precomputed hash so unknown emails take the same time as wrong passwords.
let dummyHash: Promise<string> | null = null;

export function validatePasswordStrength(pw: string): string | null {
  if (pw.length < 10) return "Password must be at least 10 characters.";
  if (pw.length > 200) return "Password is too long.";
  if (!/[A-Za-z]/.test(pw) || !/[0-9]/.test(pw)) return "Password must contain letters and numbers.";
  return null;
}

export async function createSession(userId: string, ip?: string | null, ua?: string | null) {
  const token = randomToken();
  const expires = new Date(Date.now() + SESSION_TTL_DAYS * 86400_000);
  await withDb(SYSTEM, async (tx) => {
    await tx`insert into sessions (user_id, token_hash, expires_at, ip, user_agent)
             values (${userId}, ${sha256(token)}, ${expires}, ${ip ?? null}, ${ua?.slice(0, 300) ?? null})`;
    await tx`update users set last_login_at = now() where id = ${userId}`;
    await tx`delete from sessions where user_id = ${userId} and expires_at < now()`;
  });
  return { token, expires };
}

export async function login(emailRaw: string, password: string, ip?: string | null, ua?: string | null) {
  const email = emailRaw.trim().toLowerCase();
  const user = await withDb(SYSTEM, async (tx) => {
    const [{ by_email }] = await tx<{ by_email: number }[]>`
      select count(*)::int as by_email from login_attempts
      where lower(email) = ${email} and not success and created_at > now() - make_interval(mins => ${WINDOW_MINUTES})`;
    const [{ by_ip }] = ip
      ? await tx<{ by_ip: number }[]>`select count(*)::int as by_ip from login_attempts
          where ip = ${ip} and not success and created_at > now() - make_interval(mins => ${WINDOW_MINUTES})`
      : [{ by_ip: 0 }];
    if (by_email >= MAX_FAILED_PER_EMAIL || by_ip >= MAX_FAILED_PER_IP) {
      throw new AppError("Too many failed attempts. Please wait 15 minutes and try again.", "rate_limited");
    }
    const [u] = await tx<{ id: string; role: string; disabled_at: Date | null; password_hash: string | null; revoked: Date | null }[]>`
      select u.id, u.role, u.disabled_at, c.password_hash, cp.portal_access_revoked_at as revoked
      from users u
      left join user_credentials c on c.user_id = u.id
      left join client_profiles cp on cp.id = u.client_id
      where lower(u.email) = ${email}`;
    return u ?? null;
  });

  dummyHash ??= hashPassword("timing-equaliser-password-1");
  const ok = user?.password_hash ? await verifyPassword(password, user.password_hash) : (await verifyPassword(password, await dummyHash), false);
  const allowed = ok && user && !user.disabled_at && !user.revoked;

  await withDb(SYSTEM, (tx) => tx`insert into login_attempts (email, ip, success) values (${email}, ${ip ?? null}, ${!!allowed})`);
  if (!allowed || !user) {
    if (ok && user && (user.disabled_at || user.revoked)) {
      throw new AppError("Portal access for this account has been disabled. Please contact Infinity Web & Apps.", "forbidden");
    }
    throw new AppError("Incorrect email or password.", "unauthenticated");
  }
  const session = await createSession(user.id, ip, ua);
  return { ...session, role: user.role as Actor["role"], userId: user.id as string };
}

export async function actorFromToken(token: string | undefined | null): Promise<Actor | null> {
  if (!token || token.length > 200) return null;
  return withDb(SYSTEM, async (tx) => {
    const [row] = await tx<Actor[]>`
      with hit as (
        select s.id as session_id, s.last_seen_at, u.id as "userId", u.role, u.client_id as "clientId", u.name, u.email
        from sessions s
        join users u on u.id = s.user_id
        left join client_profiles cp on cp.id = u.client_id
        where s.token_hash = ${sha256(token)} and s.expires_at > now()
          and u.disabled_at is null and cp.portal_access_revoked_at is null
      ), touch as (
        update sessions set last_seen_at = now()
        from hit
        where sessions.id = hit.session_id and hit.last_seen_at < now() - interval '5 minutes'
      )
      select "userId", role, "clientId", name, email from hit`;
    return row ? { userId: row.userId, role: row.role, clientId: row.clientId, name: row.name, email: row.email } : null;
  });
}

/** A client user's identity, for an admin's read-only "view as client" (no session is created). */
export async function clientActor(userId: string): Promise<Actor | null> {
  return withDb(SYSTEM, async (tx) => {
    const [u] = await tx<Actor[]>`
      select u.id as "userId", u.role, u.client_id as "clientId", u.name, u.email from users u
      join client_profiles cp on cp.id = u.client_id
      where u.id = ${userId} and u.role = 'client' and u.disabled_at is null`;
    return u ? { userId: u.userId, role: u.role, clientId: u.clientId, name: u.name, email: u.email } : null;
  });
}

export async function logout(token: string | undefined | null) {
  if (!token) return;
  await withDb(SYSTEM, (tx) => tx`delete from sessions where token_hash = ${sha256(token)}`);
}

export async function changePassword(actor: Actor, current: string, next: string) {
  const weak = validatePasswordStrength(next);
  if (weak) throw new AppError(weak);
  await withDb(SYSTEM, async (tx) => {
    const [c] = await tx<{ password_hash: string }[]>`select password_hash from user_credentials where user_id = ${actor.userId}`;
    if (!c || !(await verifyPassword(current, c.password_hash))) throw new AppError("Current password is incorrect.");
    await tx`update user_credentials set password_hash = ${await hashPassword(next)}, updated_at = now() where user_id = ${actor.userId}`;
    await audit(tx, null, "user.password_changed", "user", actor.userId, null, { by: actor.userId });
  });
}

/** Create an admin account. Only callable from the setup CLI or the token-guarded /setup page. */
export async function createAdmin(name: string, emailRaw: string, password: string) {
  const email = emailRaw.trim().toLowerCase();
  const weak = validatePasswordStrength(password);
  if (weak) throw new AppError(weak);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError("Enter a valid email address.");
  return withDb(SYSTEM, async (tx) => {
    const [exists] = await tx`select 1 from users where lower(email) = ${email}`;
    if (exists) throw new AppError("A user with this email already exists.", "conflict");
    const [u] = await tx<{ id: string }[]>`insert into users (email, name, role) values (${email}, ${name.trim()}, 'admin') returning id`;
    await tx`insert into user_credentials (user_id, password_hash) values (${u.id}, ${await hashPassword(password)})`;
    await audit(tx, null, "admin.created", "user", u.id, null, { email });
    return u.id;
  });
}

export async function adminCount(): Promise<number> {
  return withDb(SYSTEM, async (tx) => {
    const [r] = await tx<{ n: number }[]>`select count(*)::int as n from users where role = 'admin'`;
    return r.n;
  });
}

// ---------------------------------------------------------------------------
// Forgot password: emailed, single-use reset links
// ---------------------------------------------------------------------------
export const RESET_TTL_MINUTES = 30;
const RESETS_PER_EMAIL_PER_HOUR = 3;
const RESETS_PER_IP_PER_HOUR = 10;

/**
 * Email a reset link if the address belongs to an active account. The caller always shows the same message,
 * so this never reveals whether an email is registered. Returns whether a link was emailed (for tests and logs only).
 */
export async function requestPasswordReset(emailRaw: string, ip?: string | null): Promise<{ sent: boolean }> {
  const email = String(emailRaw ?? "").trim().toLowerCase().slice(0, 320);
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new AppError("Enter a valid email address.");
  const token = randomToken();
  const user = await withDb(SYSTEM, async (tx) => {
    const [{ by_email }] = await tx<{ by_email: number }[]>`
      select count(*)::int as by_email from password_resets where lower(email) = ${email} and created_at > now() - interval '1 hour'`;
    const [{ by_ip }] = ip
      ? await tx<{ by_ip: number }[]>`select count(*)::int as by_ip from password_resets where ip = ${ip} and created_at > now() - interval '1 hour'`
      : [{ by_ip: 0 }];
    if (by_email >= RESETS_PER_EMAIL_PER_HOUR || by_ip >= RESETS_PER_IP_PER_HOUR) {
      throw new AppError("Too many reset requests. Please wait an hour and try again.", "rate_limited");
    }
    const [u] = await tx<{ id: string; name: string; email: string }[]>`
      select u.id, u.name, u.email from users u
      join user_credentials c on c.user_id = u.id
      left join client_profiles cp on cp.id = u.client_id
      where lower(u.email) = ${email} and u.disabled_at is null and cp.portal_access_revoked_at is null`;
    if (!u) {
      await tx`insert into password_resets (email, ip) values (${email}, ${ip ?? null})`;
      return null;
    }
    // A new link replaces any earlier unused one.
    await tx`update password_resets set used_at = now() where user_id = ${u.id} and used_at is null and token_hash is not null`;
    await tx`insert into password_resets (email, user_id, token_hash, expires_at, ip)
             values (${email}, ${u.id}, ${sha256(token)}, now() + make_interval(mins => ${RESET_TTL_MINUTES}), ${ip ?? null})`;
    await audit(tx, null, "user.password_reset_requested", "user", u.id, null, { email }, ip);
    return u;
  });
  if (!user) return { sent: false };
  const { sendEmail } = await import("./delivery");
  const { appUrl, company } = await import("@/lib/config");
  const link = `${appUrl()}/reset-password/${token}`;
  const r = await sendEmail({
    to: user.email, purpose: "password_reset", subject: `Reset your ${company().name} portal password`,
    text: `Hi ${user.name.split(" ")[0] || "there"},\n\nSomeone (hopefully you) asked to reset the password for your ${company().name} portal account.\n\nChoose a new password here (the link works once, for ${RESET_TTL_MINUTES} minutes):\n${link}\n\nIf you didn't ask for this, ignore this email: your password stays the same.\n\n${company().name}`,
  });
  if (r.status !== "sent") console.error("[password reset] email not sent:", r.status);
  return { sent: r.status === "sent" };
}

/** Whether a reset link can still be used (for the reset page). */
export async function inspectPasswordReset(token: string): Promise<{ valid: boolean; email?: string }> {
  if (!token || token.length > 100) return { valid: false };
  const [r] = await withDb(SYSTEM, (tx) => tx<{ email: string }[]>`
    select u.email from password_resets r join users u on u.id = r.user_id
    where r.token_hash = ${sha256(token)} and r.used_at is null and r.expires_at > now() and u.disabled_at is null`);
  return r ? { valid: true, email: r.email } : { valid: false };
}

/** Set a new password from a reset link: single use, signs out every other session, then signs this browser in. */
export async function resetPassword(token: string, password: string, ip?: string | null, ua?: string | null) {
  const weak = validatePasswordStrength(password);
  if (weak) throw new AppError(weak);
  if (!token || token.length > 100) throw new AppError("This reset link is invalid.");
  const hash = await hashPassword(password);
  const user = await withDb(SYSTEM, async (tx) => {
    const [r] = await tx<{ user_id: string; email: string; name: string }[]>`
      update password_resets r set used_at = now()
      from users u left join client_profiles cp on cp.id = u.client_id
      where r.token_hash = ${sha256(token)} and r.used_at is null and r.expires_at > now()
        and u.id = r.user_id and u.disabled_at is null and cp.portal_access_revoked_at is null
      returning r.user_id, u.email, u.name`;
    if (!r) throw new AppError("This reset link is invalid, has expired or has already been used. Please ask for a new one.");
    await tx`update user_credentials set password_hash = ${hash}, updated_at = now() where user_id = ${r.user_id}`;
    await tx`update password_resets set used_at = now() where user_id = ${r.user_id} and used_at is null`;
    await tx`delete from sessions where user_id = ${r.user_id}`;
    // Earlier failed sign-ins shouldn't keep the owner locked out after a reset.
    await tx`delete from login_attempts where lower(email) = lower(${r.email}) and not success`;
    await audit(tx, null, "user.password_reset", "user", r.user_id, null, { email: r.email }, ip);
    return r;
  });
  const { sendEmail } = await import("./delivery");
  const { company } = await import("@/lib/config");
  void sendEmail({ to: user.email, purpose: "password_changed", subject: `Your ${company().name} portal password was changed`,
    text: `Hi ${user.name.split(" ")[0] || "there"},\n\nYour portal password was just changed using a reset link, and all other devices were signed out.\n\nIf this wasn't you, reply to this email straight away.\n\n${company().name}` }).catch(() => undefined);
  const s = await createSession(user.user_id, ip, ua);
  const [{ role }] = await withDb(SYSTEM, (tx) => tx<{ role: Actor["role"] }[]>`select role from users where id = ${user.user_id}`);
  return { ...s, role };
}
