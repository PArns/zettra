import { parseIcs } from '@zettra/core';
import { ImapFlow } from 'imapflow';
import { createDAVClient } from 'tsdav';
import type { Actor, AppContext } from '../context.js';
import { tenantActor } from '../bootstrap.js';
import { withTenant, asSystem } from '../db/db.js';
import { can } from '../services/groups.js';
import { reclassifyAll } from '../services/domains.js';
import { caldavConfig, icsConfig, imapConfig, loadAccount, saveSyncState } from './accounts.js';
import { syncCalendar, syncWindow } from './calendar.js';
import { syncImap } from './imap.js';
import { syncGoogle } from './google.js';
import { imapTarget, publicConnectorError, safeFetch } from '../security/net-guard.js';

export const SYNC_QUEUE = 'sync';

export interface SyncJob {
  tenantId: string;
  accountId: string;
}

/**
 * Runs one sync for an account; errors are stored on the account and re-thrown for the job.
 * `actor` decides visibility (a job passes a system actor). The sync itself runs as the account's
 * owner — their quota, their group's features — or, for a tenant-shared account, as the tenant's
 * first person (as before owners existed).
 */
export async function syncAccount(ctx: AppContext, actor: Actor, accountId: string) {
  const account = await loadAccount(ctx, actor, accountId);
  if (!account) throw new Error('account not found');
  const base = await tenantActor(ctx.db, actor.tenantId);
  if (!base) throw new Error(`tenant ${actor.tenantId} has no user or space`);
  actor = account.owner_id ? { ...base, userId: account.owner_id } : base;
  if (!(await can(ctx, actor, 'connectors'))) return { kind: account.kind, skipped: 'feature_disabled' as const };
  try {
    if (account.kind === 'imap') return { kind: 'imap', ...(await syncImap(ctx, actor, account)) };
    if (account.kind === 'google') return { kind: 'google', ...(await syncGoogle(ctx, actor, account)) };
    return { kind: account.kind, ...(await syncCalendar(ctx, actor, account)) };
  } catch (err) {
    await saveSyncState(ctx, actor, accountId, account.cursor, (err as Error).message.slice(0, 500));
    throw err;
  }
}

export async function enqueueSync(ctx: AppContext, actor: Actor, accountId: string): Promise<void> {
  await ctx.queue.boss.send(SYNC_QUEUE, { tenantId: actor.tenantId, accountId } satisfies SyncJob, { singletonKey: accountId, retryLimit: 1 });
}

/** Periodic sync: every enabled account of every tenant (one singleton job per account). */
export async function enqueueAllSyncs(ctx: AppContext): Promise<number> {
  let total = 0;
  for (const t of await ctx.db.selectFrom('tenant').select('id').execute()) {
    const ids = await withTenant(ctx.db, asSystem(t.id), (tx) => tx.selectFrom('account').select(['id', 'config']).execute());
    const enabled = ids.filter((a) => (a.config as { enabled?: boolean }).enabled !== false);
    for (const a of enabled) await ctx.queue.boss.send(SYNC_QUEUE, { tenantId: t.id, accountId: a.id } satisfies SyncJob, { singletonKey: a.id, retryLimit: 1 });
    total += enabled.length;
  }
  return total;
}

/** After an account's domain or its strength changed, everything not decided by the user is re-sorted. */
export async function reclassifyAfterAccountChange(ctx: AppContext, actor: Actor) {
  return reclassifyAll(ctx, actor);
}

export interface ConnectionTest {
  ok: boolean;
  message: string;
  /** IMAP: selectable folders (to pick from); CalDAV: calendar names. */
  folders?: Array<{ path: string; specialUse?: string; messages?: number }>;
  calendars?: string[];
  events?: number;
}

/** "Verbindung testen" in the admin UI — nothing is imported. */
export async function testConnection(input: { kind: string; config: unknown; password?: string }): Promise<ConnectionTest> {
  try {
    if (input.kind === 'imap') {
      const cfg = imapConfig.parse(input.config);
      const client = new ImapFlow({
        ...(await imapTarget(cfg.host, cfg.port)),
        secure: cfg.secure,
        auth: { user: cfg.user, pass: input.password ?? '' },
        logger: false,
        tls: { rejectUnauthorized: process.env.ZETTRA_IMAP_INSECURE_TLS === '1' ? false : true },
      });
      await client.connect();
      try {
        const list = await client.list();
        const folders = list
          .filter((f) => !f.flags.has('\\Noselect'))
          .map((f) => ({ path: f.path, ...(f.specialUse ? { specialUse: f.specialUse } : {}) }));
        return { ok: true, message: `Verbunden – ${folders.length} Ordner gefunden`, folders };
      } finally {
        await client.logout().catch(() => {});
      }
    }
    if (input.kind === 'ics') {
      const cfg = icsConfig.parse(input.config);
      const res = await safeFetch(cfg.url.replace(/^webcal:/i, 'https:'), { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
      const events = parseIcs(await res.text(), syncWindow());
      return { ok: true, message: `Kalender gelesen – ${events.length} Termine im Zeitfenster`, events: events.length };
    }
    if (input.kind === 'caldav') {
      const cfg = caldavConfig.parse(input.config);
      const client = await createDAVClient({
        serverUrl: cfg.serverUrl,
        credentials: { username: cfg.user, password: input.password ?? '' },
        authMethod: 'Basic',
        defaultAccountType: 'caldav',
        fetch: safeFetch,
      });
      const calendars = (await client.fetchCalendars()).map((c) => String(c.displayName ?? c.url));
      return { ok: true, message: `Verbunden – ${calendars.length} Kalender`, calendars };
    }
    return { ok: false, message: `unbekannter Kontotyp ${input.kind}` };
  } catch (err) {
    // Generic messages only: the test must not tell open ports from closed ones.
    return { ok: false, message: publicConnectorError(err) };
  }
}
