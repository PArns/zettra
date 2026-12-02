import { z } from 'zod';
import type { Actor, AppContext } from '../context.js';
import { sql } from 'kysely';
import { json, newId, withTenant } from '../db/db.js';
import { SecretBox } from '../secrets.js';

/**
 * Connector accounts (design doc §11): IMAP mailboxes, ICS/webcal subscriptions and CalDAV
 * calendars. Each account can be bound to a life domain ("Arbeits-Postfach" → Arbeit), which is
 * the strongest domain signal for everything it delivers. Secrets are encrypted; the API never
 * returns them.
 */

export const imapConfig = z.object({
  host: z.string().min(1).max(255),
  port: z.number().int().min(1).max(65535).default(993),
  secure: z.boolean().default(true),
  user: z.string().min(1).max(255),
  folders: z.array(z.string().min(1).max(200)).max(20).default(['INBOX']),
  /** First sync only imports this many days back. */
  sinceDays: z.number().int().min(1).max(3650).default(90),
});

export const icsConfig = z.object({ url: z.string().url().max(2000) });

export const caldavConfig = z.object({ serverUrl: z.string().url().max(2000), user: z.string().min(1).max(255) });

export const domainMode = z.enum(['always', 'mostly', 'sometimes', 'none']);
const common = {
  name: z.string().min(1).max(80),
  /** One or more life domains (e.g. a family mailbox that is Privat, Familie and Verein). */
  domains: z.array(z.string().max(60)).max(10).optional(),
  /** Single domain — kept for older clients; `domains` wins. */
  domain: z.string().max(60).optional(),
  domainMode: domainMode.default('mostly'),
};

/** The domains an account config names: the `domains` list, or the older single `domain`. */
export function accountDomains(config: Record<string, unknown>): string[] {
  if (Array.isArray(config.domains)) return [...new Set((config.domains as unknown[]).filter((d): d is string => typeof d === 'string' && d.length > 0))];
  return typeof config.domain === 'string' && config.domain ? [config.domain] : [];
}
export const accountInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('imap'), ...common, password: z.string().min(1).max(500), config: imapConfig }),
  z.object({ kind: z.literal('ics'), ...common, config: icsConfig }),
  z.object({ kind: z.literal('caldav'), ...common, password: z.string().min(1).max(500), config: caldavConfig }),
]);
export type AccountInput = z.infer<typeof accountInput>;

export interface AccountView {
  id: string;
  kind: string;
  name: string;
  /** First of `domains` (for older clients). */
  domain: string | null;
  domains: string[];
  domainMode: string;
  enabled: boolean;
  config: Record<string, unknown>;
  hasSecret: boolean;
  lastSyncAt: Date | null;
  lastError: string | null;
  stats: Record<string, unknown>;
  /** Tenant-shared (no owner): everyone in the tenant sees and syncs into it. */
  shared: boolean;
  /** The viewer shared it, so they (besides admins) may make it personal again. */
  sharedByYou: boolean;
}

/**
 * Accounts a person may see and manage: their own and the tenant-shared ones (owner null). A
 * system actor (no user) sees all. Personal accounts of others are invisible, also by id.
 */
const visibleTo = (actor: Actor) => sql<boolean>`(owner_id is null or ${actor.userId || null}::uuid is null or owner_id = ${actor.userId || null}::uuid)`;

export interface AccountRow {
  id: string;
  kind: string;
  name: string;
  config: Record<string, unknown>;
  secret_ref: string | null;
  cursor: Record<string, unknown>;
  owner_id: string | null;
}

function view(r: { id: string; kind: string; name: string; config: unknown; secret_ref: string | null; last_sync_at: Date | null; last_error: string | null; cursor: unknown; owner_id: string | null; shared_by: string | null }, viewer = ''): AccountView {
  const config = { ...(r.config as Record<string, unknown>) };
  const domains = accountDomains(config);
  const meta = { domain: domains[0] ?? null, domains, domainMode: (config.domainMode as string | undefined) ?? 'mostly', enabled: config.enabled !== false };
  delete config.domain;
  delete config.domains;
  delete config.domainMode;
  delete config.enabled;
  return {
    id: r.id,
    kind: r.kind,
    name: r.name,
    ...meta,
    config,
    hasSecret: !!r.secret_ref,
    lastSyncAt: r.last_sync_at,
    lastError: r.last_error,
    stats: ((r.cursor as Record<string, unknown>)?.stats as Record<string, unknown>) ?? {},
    shared: r.owner_id === null,
    sharedByYou: r.owner_id === null && !!viewer && r.shared_by === viewer,
  };
}

export async function listAccounts(ctx: AppContext, actor: Actor): Promise<AccountView[]> {
  return withTenant(ctx.db, actor, async (tx) =>
    (await tx.selectFrom('account').select(['id', 'kind', 'name', 'config', 'secret_ref', 'last_sync_at', 'last_error', 'cursor', 'owner_id', 'shared_by']).where(visibleTo(actor)).orderBy('created_at').execute()).map((r) => view(r, actor.userId)),
  );
}

export async function createAccount(ctx: AppContext, actor: Actor, input: AccountInput): Promise<AccountView> {
  const id = newId();
  const secret = 'password' in input ? ctx.secrets.encrypt(input.password, `account:${id}`) : null;
  return withTenant(ctx.db, actor, async (tx) => {
    const row = await tx
      .insertInto('account')
      .values({
        id,
        tenant_id: actor.tenantId,
        kind: input.kind,
        name: input.name,
        config: json({ ...input.config, domains: input.domains ?? (input.domain ? [input.domain] : []), domainMode: input.domainMode, enabled: true }),
        secret_ref: secret,
        privacy: 'local_only',
        owner_id: actor.userId || null,
      })
      .returning(['id', 'kind', 'name', 'config', 'secret_ref', 'last_sync_at', 'last_error', 'cursor', 'owner_id', 'shared_by'])
      .executeTakeFirstOrThrow();
    return view(row);
  });
}

export async function updateAccount(
  ctx: AppContext,
  actor: Actor,
  id: string,
  patch: { name?: string; domain?: string | null; domains?: string[]; domainMode?: z.infer<typeof domainMode>; enabled?: boolean; password?: string; config?: Record<string, unknown>; shared?: boolean },
  /** Tenant admin (or no login): may make any shared account personal. */
  admin = false,
): Promise<boolean | 'forbidden'> {
  return withTenant(ctx.db, actor, async (tx) => {
    const row = await tx.selectFrom('account').select(['config', 'owner_id', 'shared_by']).where('id', '=', id).where(visibleTo(actor)).executeTakeFirst();
    if (!row) return false;
    // Sharing is the owner's decision. Making a shared account personal again is the decision of
    // whoever shared it, or a tenant admin; it then belongs to the person who does it.
    const unshare = patch.shared === false && row.owner_id === null;
    if (unshare && !admin && !(row.shared_by && row.shared_by === actor.userId)) return 'forbidden';
    const share = patch.shared === true && row.owner_id !== null && row.owner_id === actor.userId;
    const owner = share ? null : unshare ? actor.userId || null : row.owner_id;
    const config = { ...(row.config as Record<string, unknown>) };
    if (patch.domains !== undefined || patch.domain !== undefined) {
      config.domains = patch.domains ?? (patch.domain ? [patch.domain] : []);
      delete config.domain;
    }
    if (patch.enabled !== undefined) config.enabled = patch.enabled;
    if (patch.domainMode) config.domainMode = patch.domainMode;
    if (patch.config) Object.assign(config, patch.config);
    await tx
      .updateTable('account')
      .set({
        config: json(config),
        ...(patch.name ? { name: patch.name } : {}),
        ...(patch.password ? { secret_ref: ctx.secrets.encrypt(patch.password, `account:${id}`) } : {}),
        owner_id: owner,
        ...(share ? { shared_by: actor.userId || null } : unshare ? { shared_by: null } : {}),
      })
      .where('id', '=', id)
      .execute();
    // Personal ↔ shared: what the account synced (and what was made from it) follows.
    if (owner !== row.owner_id) await sql`select zettra_apply_account_visibility(${id}::uuid)`.execute(tx);
    return true;
  });
}

export async function deleteAccount(ctx: AppContext, actor: Actor, id: string) {
  // Synced items stay (they are the user's documents); only the connection goes away.
  return withTenant(ctx.db, actor, async (tx) => Number((await tx.deleteFrom('account').where('id', '=', id).where(visibleTo(actor)).executeTakeFirst()).numDeletedRows) > 0);
}

/** An account the actor may see (background jobs run as a system actor and see all). */
export async function loadAccount(ctx: AppContext, actor: Actor, id: string): Promise<AccountRow | undefined> {
  return withTenant(ctx.db, actor, async (tx) => {
    const r = await tx.selectFrom('account').select(['id', 'kind', 'name', 'config', 'secret_ref', 'cursor', 'owner_id']).where('id', '=', id).where(visibleTo(actor)).executeTakeFirst();
    // Secrets sealed in the old format (no AAD) are sealed again on first use.
    if (r && SecretBox.isLegacy(r.secret_ref)) {
      r.secret_ref = ctx.secrets.encrypt(ctx.secrets.decrypt(r.secret_ref!, `account:${id}`), `account:${id}`);
      await tx.updateTable('account').set({ secret_ref: r.secret_ref }).where('id', '=', id).execute();
    }
    return r ? { ...r, config: r.config as Record<string, unknown>, cursor: (r.cursor ?? {}) as Record<string, unknown> } : undefined;
  });
}

export async function saveSyncState(ctx: AppContext, actor: Actor, id: string, cursor: Record<string, unknown>, error: string | null) {
  await withTenant(ctx.db, actor, (tx) =>
    tx.updateTable('account').set({ cursor: json(cursor), last_sync_at: new Date(), last_error: error }).where('id', '=', id).execute(),
  );
}
