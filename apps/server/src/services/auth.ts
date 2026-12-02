import { createHash, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import type { Actor, AppContext } from '../context.js';
import { sql } from 'kysely';
import { newId, withTenant, asSystem } from '../db/db.js';

const scrypt = promisify(scryptCb) as (password: string, salt: Buffer, keylen: number, opts: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;

/** scrypt with N=2^15 (≈ 32 MiB, ~50–100 ms) — a deliberate cost per login attempt. */
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_COOKIE = 'zettra_session';
export const SESSION_DAYS = 30;
/** Absolute limit: a session ends this long after login, however active it is (sliding expiry aside). */
export const SESSION_MAX_DAYS = 90;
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
  /** Platform operator: may use the super-admin API with this session. */
  superadmin: boolean;
  /** The person's language (null = follow the browser). */
  locale: 'de' | 'en' | null;
  /** IANA zone for "bis Freitag" and "morgen" (null = the tenant's). */
  timezone: string | null;
  /** The zone follows the browser (the app reports it); false = fixed by the person. */
  timezoneAuto: boolean;
  /** The person's look (null = never chosen; the browser's choice stays). */
  theme: 'dark' | 'light' | 'system' | null;
  /** When the person finished or put aside the setup assistant (null = show it). */
  onboardedAt: Date | null;
  /** The assistant step to resume at (null once finished). */
  onboardingStep: string | null;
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
      // The person who sets up the instance operates it.
      .values({ email, user_id: actor.userId, tenant_id: actor.tenantId, password_hash: await hashPassword(input.password), is_superadmin: true })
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
export async function addUser(ctx: AppContext, actor: Actor, input: { email: string; password: string; displayName?: string; role: 'owner' | 'member'; groupId?: string | null }): Promise<string | undefined> {
  const email = input.email.trim().toLowerCase();
  if (await ctx.db.selectFrom('credential').select('email').where('email', '=', email).executeTakeFirst()) return undefined;
  const userId = newId();
  await withTenant(ctx.db, actor, (tx) =>
    // Without a group the trigger puts the person into the tenant's default group.
    tx.insertInto('app_user').values({ id: userId, tenant_id: actor.tenantId, email, display_name: input.displayName ?? '', role: input.role, ...(input.groupId ? { group_id: input.groupId } : {}) }).execute(),
  );
  await ctx.db.insertInto('credential').values({ email, user_id: userId, tenant_id: actor.tenantId, password_hash: await hashPassword(input.password) }).execute();
  return userId;
}

export async function changePassword(ctx: AppContext, userId: string, current: string, next: string): Promise<boolean> {
  const cred = await ctx.db.selectFrom('credential').select(['password_hash']).where('user_id', '=', userId).executeTakeFirst();
  if (!cred || !(await verifyPassword(current, cred.password_hash))) return false;
  await ctx.db.updateTable('credential').set({ password_hash: await hashPassword(next), updated_at: new Date() }).where('user_id', '=', userId).execute();
  await revokeAccess(ctx, userId);
  return true;
}

/** After a password change or reset: every session and every personal MCP token of the user ends. */
async function revokeAccess(ctx: AppContext, userId: string): Promise<void> {
  await ctx.db.deleteFrom('session').where('user_id', '=', userId).execute();
  await ctx.db.deleteFrom('mcp_token').where('user_id', '=', userId).execute();
}

// ---- login throttling (per process; enough for a self-hosted single instance) -----------------
const WINDOW_MS = 15 * 60_000;
/** Per account: 10 wrong passwords per 15 min; per IP (NAT, many users): 50. */
const MAX_ATTEMPTS = { email: 10, ip: 50 } as const;
/**
 * Two counters: per IP (capped, oldest entries evicted first) and per existing account. The
 * account map only holds e-mails that have a credential, so it is bounded by the number of
 * accounts and flooding with made-up addresses or IPs can never evict (reset) an account lockout.
 */
const ipAttempts = new Map<string, { n: number; first: number }>();
const accountAttempts = new Map<string, { n: number; first: number }>();
const MAX_IP_KEYS = 10_000;

const mapOf = (key: string) => (key.startsWith('ip:') ? ipAttempts : accountAttempts);

export function throttled(key: string, now = Date.now()): boolean {
  const a = mapOf(key).get(key);
  if (!a || now - a.first > WINDOW_MS) return false;
  return a.n >= (key.startsWith('ip:') ? MAX_ATTEMPTS.ip : MAX_ATTEMPTS.email);
}
export function recordFailure(key: string, now = Date.now()) {
  const map = mapOf(key);
  const a = map.get(key);
  if (!a || now - a.first > WINDOW_MS) {
    map.delete(key); // re-insert: Map order = age, the first key is the oldest
    map.set(key, { n: 1, first: now });
  } else a.n++;
  while (ipAttempts.size > MAX_IP_KEYS) ipAttempts.delete(ipAttempts.keys().next().value!);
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
    recordFailure(keys[0]!);
    if (cred) recordFailure(keys[1]!);
    return { error: 'invalid' };
  }
  // Only the account counter resets: a valid login of one's own must not clear an IP's failures.
  accountAttempts.delete(keys[1]!);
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
  await withTenant(ctx.db, asSystem(cred.tenant_id), (tx) => tx.updateTable('app_user').set({ last_login_at: new Date() }).where('id', '=', cred.user_id).execute());
  return { token };
}

export async function logout(ctx: AppContext, token: string): Promise<void> {
  await ctx.db.deleteFrom('session').where('token_hash', '=', tokenHash(token)).execute();
}

/** Resolves a session cookie to the acting user; extends the session (sliding expiry). */
/** Whether a session is still valid — without touching it (the live stream's ping must not keep it alive). */
export async function sessionAlive(ctx: AppContext, token: string | undefined): Promise<boolean> {
  if (!token || token.length > 200) return false;
  const s = await ctx.db.selectFrom('session').select(['created_at', 'expires_at']).where('token_hash', '=', tokenHash(token)).executeTakeFirst();
  return !!s && s.expires_at.getTime() > Date.now() && s.created_at.getTime() + SESSION_MAX_DAYS * 86_400_000 > Date.now();
}

export async function sessionUser(ctx: AppContext, token: string | undefined): Promise<SessionUser | undefined> {
  if (!token || token.length > 200) return undefined;
  const hash = tokenHash(token);
  const s = await ctx.db
    .selectFrom('session')
    .leftJoin('credential', 'credential.user_id', 'session.user_id')
    .select(['session.user_id', 'session.tenant_id', 'session.created_at', 'session.expires_at', 'session.last_seen_at', 'credential.is_superadmin'])
    .where('session.token_hash', '=', hash)
    .executeTakeFirst();
  if (!s) return undefined;
  const hardEnd = s.created_at.getTime() + SESSION_MAX_DAYS * 86_400_000;
  if (s.expires_at.getTime() < Date.now() || hardEnd < Date.now()) {
    await ctx.db.deleteFrom('session').where('token_hash', '=', hash).execute();
    return undefined;
  }
  const user = await withTenant(ctx.db, asSystem(s.tenant_id), async (tx) => {
    const u = await tx.selectFrom('app_user').select(['id', 'email', 'display_name', 'role', 'locale', 'timezone', 'timezone_auto', 'theme', 'onboarded_at', 'onboarding_step']).where('id', '=', s.user_id).executeTakeFirst();
    const space = await tx.selectFrom('space').select('id').orderBy('created_at').limit(1).executeTakeFirst();
    return u && space ? { u, spaceId: space.id } : undefined;
  });
  if (!user) return undefined;
  // Touch at most every 10 minutes, extending the expiry.
  if (Date.now() - s.last_seen_at.getTime() > 10 * 60_000) {
    await ctx.db
      .updateTable('session')
      .set({ last_seen_at: new Date(), expires_at: new Date(Math.min(Date.now() + SESSION_DAYS * 86_400_000, hardEnd)) })
      .where('token_hash', '=', hash)
      .execute();
  }
  return {
    actor: { tenantId: s.tenant_id, userId: user.u.id, spaceId: user.spaceId },
    email: user.u.email ?? '',
    displayName: user.u.display_name,
    role: user.u.role,
    superadmin: s.is_superadmin === true,
    locale: user.u.locale === 'de' || user.u.locale === 'en' ? user.u.locale : null,
    timezone: user.u.timezone,
    timezoneAuto: user.u.timezone_auto,
    theme: user.u.theme === 'dark' || user.u.theme === 'light' || user.u.theme === 'system' ? user.u.theme : null,
    onboardedAt: user.u.onboarded_at,
    onboardingStep: user.u.onboarding_step,
  };
}

/** Housekeeping: drop expired sessions. */
export async function purgeSessions(ctx: AppContext): Promise<number> {
  const r = await ctx.db.deleteFrom('session').where('expires_at', '<', new Date()).executeTakeFirst();
  return Number(r.numDeletedRows ?? 0);
}

// ---- one-time links: invitations and password resets ------------------------------------------

export const INVITE_DAYS = 7;
export const RESET_HOURS = 24;

export interface LinkInfo {
  purpose: 'invite' | 'reset';
  email: string;
  displayName: string | null;
  tenantName: string;
}

async function issueToken(
  ctx: AppContext,
  row: { purpose: 'invite' | 'reset'; tenantId: string; userId?: string; email?: string; role?: string; displayName?: string; createdBy?: string; groupId?: string; ttlMs: number },
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + row.ttlMs);
  await ctx.db
    .insertInto('auth_token')
    .values({
      token_hash: tokenHash(token),
      purpose: row.purpose,
      tenant_id: row.tenantId,
      user_id: row.userId ?? null,
      email: row.email ?? null,
      role: row.role ?? null,
      display_name: row.displayName ?? null,
      created_by: row.createdBy ?? null,
      group_id: row.groupId ?? null,
      expires_at: expiresAt,
    })
    .execute();
  return { token, expiresAt };
}

/** An owner invites someone to the tenant; they choose their own password. */
export async function createInvite(ctx: AppContext, actor: Actor, input: { email: string; role: 'owner' | 'member'; displayName?: string; groupId?: string }) {
  const email = input.email.trim().toLowerCase();
  if (await ctx.db.selectFrom('credential').select('email').where('email', '=', email).executeTakeFirst()) return undefined;
  // A new invitation replaces an open one for the same address.
  await ctx.db.deleteFrom('auth_token').where('tenant_id', '=', actor.tenantId).where('purpose', '=', 'invite').where('email', '=', email).where('used_at', 'is', null).execute();
  return issueToken(ctx, {
    purpose: 'invite',
    tenantId: actor.tenantId,
    email,
    role: input.role,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    ...(input.groupId ? { groupId: input.groupId } : {}),
    createdBy: actor.userId,
    ttlMs: INVITE_DAYS * 86_400_000,
  });
}

/**
 * Whether `caller` may act on another person's account (reset link, role or group change): an
 * owner manages the members of their tenant; other owners and super admins only a super admin
 * (a reset link is a takeover of that account). Acting on yourself is always allowed.
 */
export async function mayManageUser(ctx: AppContext, caller: { userId: string; superadmin: boolean }, tenantId: string, targetId: string): Promise<boolean> {
  if (caller.superadmin || caller.userId === targetId) return true;
  const target = await withTenant(ctx.db, asSystem(tenantId), (tx) => tx.selectFrom('app_user').select('role').where('id', '=', targetId).executeTakeFirst());
  const cred = await ctx.db.selectFrom('credential').select('is_superadmin').where('user_id', '=', targetId).executeTakeFirst();
  return !!target && target.role !== 'owner' && cred?.is_superadmin !== true;
}

/**
 * A reset link for a user of the tenant (by an owner, or by the platform operator). `caller`
 * (when given) must pass mayManageUser; the operator's own route passes none.
 */
export async function createReset(ctx: AppContext, tenantId: string, userId: string, createdBy?: string, caller?: { userId: string; superadmin: boolean }) {
  if (caller && !(await mayManageUser(ctx, caller, tenantId, userId))) return 'forbidden' as const;
  const cred = await ctx.db.selectFrom('credential').select('email').where('user_id', '=', userId).where('tenant_id', '=', tenantId).executeTakeFirst();
  if (!cred) return undefined;
  await ctx.db.deleteFrom('auth_token').where('user_id', '=', userId).where('purpose', '=', 'reset').where('used_at', 'is', null).execute();
  return issueToken(ctx, { purpose: 'reset', tenantId, userId, email: cred.email, ...(createdBy ? { createdBy } : {}), ttlMs: RESET_HOURS * 3_600_000 });
}

async function openToken(ctx: AppContext, token: string) {
  if (!token || token.length > 200) return undefined;
  const row = await ctx.db.selectFrom('auth_token').selectAll().where('token_hash', '=', tokenHash(token)).executeTakeFirst();
  if (!row || row.used_at || row.expires_at.getTime() < Date.now()) return undefined;
  return row;
}

export async function linkInfo(ctx: AppContext, token: string): Promise<LinkInfo | undefined> {
  const row = await openToken(ctx, token);
  if (!row) return undefined;
  const tenant = await ctx.db.selectFrom('tenant').select('name').where('id', '=', row.tenant_id).executeTakeFirst();
  return { purpose: row.purpose, email: row.email ?? '', displayName: row.display_name, tenantName: tenant?.name ?? '' };
}

/**
 * Redeems a link (single use): an invitation creates the account, a reset sets a new password and
 * ends every session of that user. Returns the e-mail to sign in with.
 */
export async function redeemLink(ctx: AppContext, token: string, password: string, displayName?: string): Promise<string | undefined> {
  const row = await openToken(ctx, token);
  if (!row) return undefined;
  // Mark used first, so a racing second request cannot redeem it again.
  const claimed = await ctx.db
    .updateTable('auth_token')
    .set({ used_at: new Date() })
    .where('token_hash', '=', row.token_hash)
    .where('used_at', 'is', null)
    .executeTakeFirst();
  if (Number(claimed.numUpdatedRows) !== 1) return undefined;
  const email = row.email!;
  if (row.purpose === 'invite') {
    const actor = await withTenant(ctx.db, asSystem(row.tenant_id), async (tx) => {
      const space = await tx.selectFrom('space').select('id').orderBy('created_at').limit(1).executeTakeFirstOrThrow();
      return { tenantId: row.tenant_id, userId: '', spaceId: space.id };
    });
    const id = await addUser(ctx, actor, { email, password, role: row.role === 'owner' ? 'owner' : 'member', groupId: row.group_id, ...((displayName ?? row.display_name) ? { displayName: (displayName ?? row.display_name)! } : {}) });
    return id ? email : undefined;
  }
  await ctx.db.updateTable('credential').set({ password_hash: await hashPassword(password), updated_at: new Date() }).where('user_id', '=', row.user_id!).execute();
  await revokeAccess(ctx, row.user_id!);
  return email;
}

/** People of a tenant and open invitations (owner view). */
export async function listPeople(ctx: AppContext, actor: Actor) {
  const users = await withTenant(ctx.db, actor, (tx) =>
    tx.selectFrom('app_user').select(['id', 'email', 'display_name', 'role', 'last_login_at', 'created_at']).orderBy('created_at').execute(),
  );
  const invites = await ctx.db
    .selectFrom('auth_token')
    .select(['email', 'role', 'expires_at', 'created_at'])
    .where('tenant_id', '=', actor.tenantId)
    .where('purpose', '=', 'invite')
    .where('used_at', 'is', null)
    .where('expires_at', '>', new Date())
    .execute();
  return {
    users: users.map((u) => ({ id: u.id, email: u.email, displayName: u.display_name, role: u.role, lastLoginAt: u.last_login_at, isYou: u.id === actor.userId })),
    invites: invites.map((i) => ({ email: i.email, role: i.role, expiresAt: i.expires_at })),
  };
}

/** Grants or revokes platform-operator rights (CLI / operator action). */
export async function setSuperadmin(ctx: AppContext, email: string, on: boolean): Promise<boolean> {
  const r = await ctx.db.updateTable('credential').set({ is_superadmin: on }).where('email', '=', email.trim().toLowerCase()).executeTakeFirst();
  return Number(r.numUpdatedRows) === 1;
}

/** The person's own settings: name, language and where they are in the setup assistant. */
export async function updateProfile(
  ctx: AppContext,
  actor: Actor,
  patch: { displayName?: string; locale?: 'de' | 'en' | null; timezone?: string; timezoneAuto?: boolean; theme?: 'dark' | 'light' | 'system'; onboardingStep?: string | null; onboarded?: boolean },
): Promise<void> {
  await withTenant(ctx.db, actor, (tx) =>
    tx
      .updateTable('app_user')
      .set({
        ...(patch.displayName !== undefined ? { display_name: patch.displayName } : {}),
        ...(patch.locale !== undefined ? { locale: patch.locale } : {}),
        ...(patch.timezone !== undefined ? { timezone: patch.timezone } : {}),
        ...(patch.timezoneAuto !== undefined ? { timezone_auto: patch.timezoneAuto } : {}),
        ...(patch.theme !== undefined ? { theme: patch.theme } : {}),
        ...(patch.onboardingStep !== undefined ? { onboarding_step: patch.onboardingStep } : {}),
        ...(patch.onboarded !== undefined ? { onboarded_at: patch.onboarded ? new Date() : null } : {}),
      })
      .where('id', '=', actor.userId)
      .execute(),
  );
}

export interface MyPerson {
  person: { id: string; title: string | null } | null;
  /** A person whose e-mail is the account's, offered for confirmation — never linked on its own (invariant 14). */
  suggestion: { id: string; title: string | null } | null;
}

/** The person node that is this account ("Das bin ich"), or a suggestion when none is set. */
export async function myPerson(ctx: AppContext, actor: Actor): Promise<MyPerson> {
  return withTenant(ctx.db, actor, async (tx) => {
    const u = await tx.selectFrom('app_user').select(['person_id', 'email']).where('id', '=', actor.userId).executeTakeFirst();
    const person = u?.person_id
      ? ((await tx.selectFrom('node').select(['id', 'title']).where('id', '=', u.person_id).where('deleted_at', 'is', null).executeTakeFirst()) ?? null)
      : null;
    const suggestion =
      person || !u?.email
        ? null
        : ((await tx
            .selectFrom('node')
            .select(['id', 'title'])
            .where('type', '=', 'person')
            .where('deleted_at', 'is', null)
            .where(sql<boolean>`exists (select 1 from jsonb_array_elements_text(coalesce(props->'emails', '[]'::jsonb)) x where lower(x) = lower(${u.email}))`)
            .orderBy('created_at')
            .limit(1)
            .executeTakeFirst()) ?? null);
    return { person, suggestion };
  });
}

/** Links (or with null unlinks) the account to a person node. False when that is no visible person. */
export async function setMyPerson(ctx: AppContext, actor: Actor, personId: string | null): Promise<boolean> {
  return withTenant(ctx.db, actor, async (tx) => {
    if (personId) {
      const p = await tx.selectFrom('node').select('id').where('id', '=', personId).where('type', '=', 'person').where('deleted_at', 'is', null).executeTakeFirst();
      if (!p) return false;
    }
    const r = await tx.updateTable('app_user').set({ person_id: personId }).where('id', '=', actor.userId).executeTakeFirst();
    return Number(r.numUpdatedRows) > 0;
  });
}
