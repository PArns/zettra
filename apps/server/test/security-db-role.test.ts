import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { sql } from 'kysely';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppContext } from '../src/app-context.js';
import { loadConfig } from '../src/config.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant } from '../src/db/db.js';
import { createTenant } from '../src/bootstrap.js';
import { ingest } from '../src/services/ingest.js';
import { BASE_URL } from './helpers.js';

// Audit L7 (the server connected as a Postgres superuser) and INFO (zettra_app could read every
// tenant row). With DATABASE_ADMIN_URL the server runs as a provisioned non-superuser role.
const dbName = `zettra_test_sec_role_${process.pid}`;
const role = `zettra_srv_${process.pid}`;
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

async function admin(q: string) {
  const c = new pg.Client({ connectionString: BASE_URL });
  await c.connect();
  try {
    await c.query(q);
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  await admin(`drop database if exists ${dbName} with (force)`);
  await admin(`create database ${dbName}`);
  const adminUrl = new URL(BASE_URL);
  adminUrl.pathname = `/${dbName}`;
  const appUrl = new URL(adminUrl);
  appUrl.username = role;
  appUrl.password = 'runtime-pass-123';
  const config = loadConfig({ DATABASE_URL: appUrl.toString(), DATABASE_ADMIN_URL: adminUrl.toString(), DATA_DIR: await mkdtemp(join(tmpdir(), 'zettra-test-')), ZETTRA_AUTH: 'off' } as NodeJS.ProcessEnv);
  ({ ctx, actor, close } = await createAppContext(config));
});
afterAll(async () => {
  await close?.();
  await admin(`drop database if exists ${dbName} with (force)`).catch(() => {});
  await admin(`drop role if exists ${role}`).catch(() => {});
});

describe('L7: the server connects as a non-superuser role', () => {
  it('is not a superuser, cannot run superuser-only SQL, and still works', async () => {
    const me = (await sql<{ user: string; su: boolean }>`select current_user as user, (select rolsuper from pg_roles where rolname = current_user) as su`.execute(ctx.db)).rows[0]!;
    expect(me).toEqual({ user: role, su: false });
    await expect(sql`copy (select 1) to program 'id'`.execute(ctx.db)).rejects.toThrow(/permission|superuser|privilege/i);
    await expect(sql`create role evil superuser`.execute(ctx.db)).rejects.toThrow(/permission/i);
    const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode('Hallo'), filename: 'a.txt', source: 'upload' });
    expect(r.duplicate).toBe(false);
  });

  it('a second boot (role exists, pg-boss schema owned) is fine', async () => {
    const appUrl = new URL(BASE_URL);
    appUrl.pathname = `/${dbName}`;
    const again = await createAppContext(loadConfig({ DATABASE_URL: ctx.config.DATABASE_URL, DATABASE_ADMIN_URL: appUrl.toString(), DATA_DIR: ctx.config.DATA_DIR, ZETTRA_AUTH: 'off' } as NodeJS.ProcessEnv));
    await again.close();
  });
});

describe('INFO: zettra_app sees only its own tenant row', () => {
  it('another tenant is invisible inside a tenant transaction', async () => {
    const other = await createTenant(ctx.db, 'Nachbarn');
    const seen = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('tenant').select('id').execute());
    expect(seen.map((t) => t.id)).toEqual([actor.tenantId]);
    expect((await ctx.db.selectFrom('tenant').select('id').execute()).map((t) => t.id)).toContain(other.tenantId);
  });
});
