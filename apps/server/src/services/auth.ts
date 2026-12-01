import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Actor, AppContext } from '../context.js';
import { newId, withTenant } from '../db/db.js';

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;

/** scrypt with N=2^15 (≈ 32 MiB, ~50–100 ms) — a deliberate cost per login attempt. */
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_COOKIE = 'zettra_session';
export const SESSION_DAYS = 30;
export const MIN_PASSWORD = 10;

export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const hash = await scrypt(password.normalize('NFKC'), salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [alg, n, r, p, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const expected = Buffer.from(hash, 'base64url');
  const actual = await scrypt(password.normalize('NFKC'), Buffer.from(salt, 'base64url'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

const tokenHash = (token: string) => createHash('sha256').update(token).digest('hex');

export interface SessionUser {
  actor: Actor;
  email: string;
  displayName: string;
  role: string;
}

/** True until the first account has a password (first-run setup). */
export async function setupRequired(ctx: AppContext): Promise<boolean> {
  const any = await ctx.db.selectFrom('credential').select('email').limit(1).executeTakeFirst();
  return !any;
}

/**
 * First-run setup: gives the existing owner of the first tenant an e-mail and password. Only
 * possible while no credential exists at all — afterwards accounts are added by an owner.
 */
export async function completeSetup(ctx: AppContext, actor: Actor, input: { email: string; password: string; displayName?: string }): Promise<boolean> {
  return ctx.db.transaction().execute(async (trx) => {
    await trx.selectFrom('credential').select('email').forUpdate().execute();
    const taken = await trx.selectFrom('credential').select('email').limit(1).executeTakeFirst();
    if (taken) return false;
    const email = input.email.trim().toLowerCase();
    await trx
      .insertInto('credential')
      .values({ email, user_id: actor.userId, tenant_id: actor.tenantId, password_hash: await hashPassword(input.password) })
      .execute();
    await trx
      .updateTable('app_user')
      .set({ email, ...(input.displayName ? { display_name: input.displayName } : {}) })
      .where('id', '=', actor.userId)
      .execute();
    return true;
  });
}

/** Adds a user with a password to the caller's tenant (owner action). */
export async function addUser(ctx: AppContext, actor: Actor, input: { email: string; password: string; displayName?: string; role: 'owner' | 'member' }): Promise<string | undefined> {
  const email = input.email.trim().toLowerCase();
  if (await ctx.db.selectFrom('credential').select('email').where('email', '=', email).executeTakeFirst()) return undefined;
  const userId = newId();
  await withTenant(ctx.db, actor.tenantId, (tx) =>
    tx.insertInto('app_user').values({ id: userId, tenant_id: actor.tenantId, email, display_name: input.displayName ?? '', role: input.role }).execute(),
  );
  await ctx.db.insertInto('credential').values({ email, user_id: userId, tenant_id: actor.tenantId, password_hash: await hashPassword(input.password) }).execute();
  return userId;
}

export async function changePassword(ctx: AppContext, userId: string, current: string, next: string): Promise<boolean> {
  const cred = await ctx.db.selectFrom('credential').select(['password_hash']).where('user_id', '=', userId).executeTakeFirst();
  if (!cred || !(await verifyPassword(current, cred.password_hash))) return false;
  await ctx.db.updateTable('credential').set({ password_hash: await hashPassword(next), updated_at: new Date() }).where('user_id', '=', userId).execute();
  // Every other session of this user ends.
  await ctx.db.deleteFrom('session').where('user_id', '=', userId).execute();
  return true;
}

// ---- login throttling (per process; enough for a self-hosted single instance) -----------------
const attempts = new Map<string, { n: number; first: number }>();
const WINDOW_MS = 15 * 60_000;
/** Per account: 10 wrong passwords per 15 min; per IP (NAT, many users): 50. */
const MAX_ATTEMPTS = { email: 10, ip: 50 } as const;

export function throttled(key: string, now = Date.now()): boolean {
  const a = attempts.get(key);
  if (!a || now - a.first > WINDOW_MS) return false;
  return a.n >= (key.startsWith('ip:') ? MAX_ATTEMPTS.ip : MAX_ATTEMPTS.email);
}
function recordFailure(key: string, now = Date.now()) {
  const a = attempts.get(key);
  if (!a || now - a.first > WINDOW_MS) attempts.set(key, { n: 1, first: now });
  else a.n++;
  if (attempts.size > 10_000) attempts.clear();
}

/** Verifies e-mail + password and opens a session; returns the cookie token. */
export async function login(
  ctx: AppContext,
  input: { email: string; password: string; ip: string; userAgent?: string },
): Promise<{ token: string } | { error: 'invalid' | 'throttled' }> {
  const email = input.email.trim().toLowerCase();
  const keys = [`ip:${input.ip}`, `email:${email}`];
  if (keys.some((k) => throttled(k))) return { error: 'throttled' };
  const cred = await ctx.db.selectFrom('credential').select(['user_id', 'tenant_id', 'password_hash']).where('email', '=', email).executeTakeFirst();
  // Hash even for unknown e-mails, so timing does not reveal which accounts exist.
  const ok = cred ? await verifyPassword(input.password, cred.password_hash) : (await hashPassword(input.password), false);
  if (!cred || !ok) {
    keys.forEach((k) => recordFailure(k));
    return { error: 'invalid' };
  }
  keys.forEach((k) => attempts.delete(k));
  const token = randomBytes(32).toString('base64url');
  await ctx.db
    .insertInto('session')
    .values({
      token_hash: tokenHash(token),
      user_id: cred.user_id,
      tenant_id: cred.tenant_id,
      expires_at: new Date(Date.now() + SESSION_DAYS * 86_400_000),
      user_agent: input.userAgent?.slice(0, 300) ?? null,
    })
    .execute();
  await withTenant(ctx.db, cred.tenant_id, (tx) => tx.updateTable('app_user').set({ last_login_at: new Date() }).where('id', '=', cred.user_id).execute());
  return { token };
}

export async function logout(ctx: AppContext, token: string): Promise<void> {
  await ctx.db.deleteFrom('session').where('token_hash', '=', tokenHash(token)).execute();
}

/** Resolves a session cookie to the acting user; extends the session (sliding expiry). */
export async function sessionUser(ctx: AppContext, token: string | undefined): Promise<SessionUser | undefined> {
  if (!token || token.length > 200) return undefined;
  const hash = tokenHash(token);
  const s = await ctx.db.selectFrom('session').select(['user_id', 'tenant_id', 'expires_at', 'last_seen_at']).where('token_hash', '=', hash).executeTakeFirst();
  if (!s) return undefined;
  if (s.expires_at.getTime() < Date.now()) {
    await ctx.db.deleteFrom('session').where('token_hash', '=', hash).execute();
    return undefined;
  }
  const user = await withTenant(ctx.db, s.tenant_id, async (tx) => {
    const u = await tx.selectFrom('app_user').select(['id', 'email', 'display_name', 'role']).where('id', '=', s.user_id).executeTakeFirst();
    const space = await tx.selectFrom('space').select('id').orderBy('created_at').limit(1).executeTakeFirst();
    return u && space ? { u, spaceId: space.id } : undefined;
  });
  if (!user) return undefined;
  // Touch at most every 10 minutes, extending the expiry.
  if (Date.now() - s.last_seen_at.getTime() > 10 * 60_000) {
    await ctx.db
      .updateTable('session')
      .set({ last_seen_at: new Date(), expires_at: new Date(Date.now() + SESSION_DAYS * 86_400_000) })
      .where('token_hash', '=', hash)
      .execute();
  }
  return {
    actor: { tenantId: s.tenant_id, userId: user.u.id, spaceId: user.spaceId },
    email: user.u.email ?? '',
    displayName: user.u.display_name,
    role: user.u.role,
  };
}

/** Housekeeping: drop expired sessions. */
export async function purgeSessions(ctx: AppContext): Promise<number> {
  const r = await ctx.db.deleteFrom('session').where('expires_at', '<', new Date()).executeTakeFirst();
  return Number(r.numDeletedRows ?? 0);
}
