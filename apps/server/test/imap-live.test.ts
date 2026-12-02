import { execFileSync } from 'node:child_process';
import { ImapFlow } from 'imapflow';
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAccount, listAccounts } from '../src/connectors/accounts.js';
import { syncAccount } from '../src/connectors/sync.js';
import type { Actor, AppContext } from '../src/context.js';
import { newId, withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { FEATURES, saveGroup } from '../src/services/groups.js';
import { getNode } from '../src/services/nodes.js';
import { accountUsage } from '../src/services/quota.js';
import { makeEml, setupTestApp } from './helpers.js';

/**
 * Mail sync against a real IMAP server (opt-in: IMAP_LIVE_TEST=1, needs Docker). The test starts a
 * GreenMail container on a free port and removes it again. sync.test.ts covers the same code with
 * an in-process IMAP server on every run.
 *
 *   IMAP_LIVE_TEST=1 TEST_DATABASE_URL=… pnpm -C apps/server exec vitest run test/imap-live.test.ts
 */
const live = process.env.IMAP_LIVE_TEST === '1';
const IMAGE = process.env.IMAP_LIVE_IMAGE ?? 'greenmail/standalone:2.1.3';
const USER = 'zia';
const PASS = 'imap-live-secret';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let container = '';
let port = 0;

const docker = (...args: string[]) => execFileSync('docker', args, { encoding: 'utf8' }).trim();

async function imap<T>(fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const c = new ImapFlow({ host: '127.0.0.1', port, secure: false, auth: { user: USER, pass: PASS }, logger: false });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.logout().catch(() => {});
  }
}

const mail = (n: number, attachment?: { name: string; content: string }) =>
  Buffer.from(
    makeEml({
      subject: `Live-Test ${n}`,
      body: `Nachricht Nummer ${n} aus dem echten Postfach.`,
      messageId: `<live-${n}-${container.slice(0, 8)}@example.org>`,
      date: new Date().toUTCString(),
      ...(attachment ? { attachment } : {}),
    }),
  );

/** Runs the pipeline until nothing is left in `ingesting` (attachments spawn more nodes). */
async function drain() {
  for (let round = 0; round < 6; round++) {
    const pending = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('status', '=', 'ingesting').execute());
    if (!pending.length) return;
    for (const p of pending) await runPipeline(ctx, actor.tenantId, p.id);
  }
}

describe.skipIf(!live)('real IMAP server (GreenMail)', () => {
  beforeAll(async () => {
    container = docker(
      'run', '-d', '--rm', '-p', '127.0.0.1::3143',
      '-e', `GREENMAIL_OPTS=-Dgreenmail.setup.test.imap -Dgreenmail.hostname=0.0.0.0 -Dgreenmail.users=${USER}:${PASS}@example.org`,
      IMAGE,
    );
    port = Number(docker('port', container, '3143/tcp').split('\n')[0]!.split(':').pop());
    for (let i = 0; ; i++) {
      try {
        await imap(async () => {});
        break;
      } catch (err) {
        if (i > 120) throw err;
        await new Promise((r) => setTimeout(r, 500));
      }
    }
    ({ ctx, actor, close } = await setupTestApp('imap_live', { ZETTRA_SECRET_KEY: 'c'.repeat(64) }));
  }, 120_000);
  afterAll(async () => {
    await close?.();
    if (container) docker('rm', '-f', container);
  });

  it('syncs mails with attachments as the account owner, stops at the limit and resumes once there is room', async () => {
    // Bea, a second person with her own group, owns the account.
    const groupId = (await saveGroup(ctx, actor.tenantId, { name: 'Live', maxBytes: null, maxDocs: null, features: [...FEATURES] })) as string;
    const bea = newId();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.insertInto('app_user').values({ id: bea, tenant_id: actor.tenantId, email: 'bea-live@example.org', group_id: groupId }).execute());
    const asBea: Actor = { ...actor, userId: bea };
    const acc = await createAccount(ctx, asBea, {
      kind: 'imap',
      name: 'Echtes Postfach',
      password: PASS,
      domainMode: 'mostly',
      config: { host: '127.0.0.1', port, secure: false, user: USER, folders: ['INBOX'], sinceDays: 30 },
    });
    const system: Actor = { tenantId: actor.tenantId, userId: '', spaceId: '' };
    const emails = () =>
      withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
        tx.selectFrom('node').select(['id', 'title', 'owner_id']).where('type', '=', 'email').where(sql<boolean>`props->>'accountId' = ${acc.id}`).orderBy('created_at').execute(),
      );

    // 1. Sync + attachment, stored as Bea's.
    await imap((c) => c.append('INBOX', mail(1, { name: 'vertrag.txt', content: 'Mietvertrag Wohnung Kaltmiete 900 Euro' })));
    expect(await syncAccount(ctx, system, acc.id)).toMatchObject({ kind: 'imap', imported: 1 });
    await drain();
    const [first] = await emails();
    expect(first).toMatchObject({ title: 'Live-Test 1', owner_id: bea });
    const att = (await getNode(ctx, asBea, first!.id))!.edges.find((e) => e.kind === 'attachment_of' && e.direction === 'in');
    expect(att?.other_title).toMatch(/^vertrag/);
    const attNode = (await getNode(ctx, asBea, att!.other_id))!.node;
    expect(attNode.owner_id).toBe(bea);
    expect(attNode.status).toBe('ready');
    // Not visible as anyone else's: the account is Bea's alone.
    expect((await listAccounts(ctx, actor)).some((a) => a.id === acc.id)).toBe(false);

    // 2. Room for exactly one more document: the second mail comes in, the third waits.
    const used = (await accountUsage(ctx, asBea)).usedDocs;
    await saveGroup(ctx, actor.tenantId, { name: 'Live', maxBytes: null, maxDocs: used + 1, features: [...FEATURES] }, groupId);
    await imap(async (c) => {
      await c.append('INBOX', mail(2));
      await c.append('INBOX', mail(3));
    });
    expect(await syncAccount(ctx, system, acc.id)).toMatchObject({ imported: 1, quotaBlocked: 'docs' });
    expect((await emails()).map((e) => e.title.replace(/\.eml$/, ''))).toEqual(['Live-Test 1', 'Live-Test 2']);
    expect((await listAccounts(ctx, asBea)).find((a) => a.id === acc.id)?.stats).toMatchObject({ quotaBlocked: 'docs' });

    // 3. Limit lifted: the next sync picks up exactly where it stopped, nothing twice.
    await saveGroup(ctx, actor.tenantId, { name: 'Live', maxBytes: null, maxDocs: null, features: [...FEATURES] }, groupId);
    const resumed = await syncAccount(ctx, system, acc.id);
    expect(resumed).toMatchObject({ imported: 1 });
    expect(resumed).not.toHaveProperty('quotaBlocked');
    expect((await emails()).map((e) => e.title.replace(/\.eml$/, ''))).toEqual(['Live-Test 1', 'Live-Test 2', 'Live-Test 3']);
    expect(await syncAccount(ctx, system, acc.id)).toMatchObject({ imported: 0, skipped: 0 });
    expect((await listAccounts(ctx, asBea)).find((a) => a.id === acc.id)?.stats).not.toHaveProperty('quotaBlocked');
  }, 120_000);
});
