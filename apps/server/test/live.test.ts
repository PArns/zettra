import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { createApi } from '../src/api/app.js';
import { json, newId, withTenant } from '../src/db/db.js';
import { createTask, updateTask } from '../src/services/assistant.js';
import { LiveHub, MAX_STREAMS_PER_USER, type LiveEvent } from '../src/services/live.js';
import { BASE_URL, setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let hub: LiveHub;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('live'));
  hub = new LiveHub(ctx.config.DATABASE_URL, 20);
  await hub.ready();
});
afterAll(async () => {
  await hub?.stop();
  await close?.();
});

/** Collects what one subscriber hears (each message is a list of events). */
function listen(scope: { tenantId: string; userId: string; session?: string }, h = hub) {
  const got: LiveEvent[] = [];
  const messages: LiveEvent[][] = [];
  let closed = false;
  const unsub = h.subscribe(
    scope,
    (e) => {
      messages.push(e);
      got.push(...e);
    },
    () => {
      closed = true;
    },
  )!;
  return { got, messages, unsub, closed: () => closed, ids: () => got.flatMap((e) => ('ids' in e ? e.ids : [])) };
}
const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));
const until = async (ok: () => boolean, ms = 10_000) => {
  for (const end = Date.now() + ms; !ok() && Date.now() < end; ) await settle(100);
  return ok();
};
const addMember = async () => {
  const member = { ...actor, userId: newId() };
  await withTenant(ctx.db, { tenantId: actor.tenantId, userId: '' }, (tx) =>
    tx.insertInto('app_user').values({ id: member.userId, tenant_id: actor.tenantId, email: `m-${member.userId}@example.org`, display_name: 'M', role: 'member' }).execute(),
  );
  return member;
};

describe('live channel', () => {
  it("delivers a change to its tenant's streams only, ids and kinds without content", async () => {
    const other = await createTenant(ctx.db, 'Live neighbour');
    await settle(); // its own setup (domains) is not what this test listens for
    const mine = listen(actor);
    const theirs = listen(other);
    const id = (await createTask(ctx, actor, { title: 'Secret title', origin: 'user', status: 'doing' }))!;
    await updateTask(ctx, actor, id, { status: 'backlog' });
    await settle();
    expect(mine.ids()).toContain(id);
    expect(mine.got.some((e) => e.k === 'node' && e.ty === 'task')).toBe(true);
    expect(mine.got.some((e) => e.k === 'board')).toBe(true);
    expect(JSON.stringify(mine.got)).not.toContain('Secret');
    expect(theirs.got).toEqual([]);
    mine.unsub();
    theirs.unsub();
  });

  it("never tells another member about a person's personal node, but does when it stops being shared", async () => {
    const member = await addMember();
    const id = (await createTask(ctx, actor, { title: 'Private', origin: 'user' }))!;
    await settle();
    const owner = listen(actor);
    const them = listen(member);
    // Shared → personal: the others hear the id once, so their views drop the card.
    await withTenant(ctx.db, actor, (tx) => tx.updateTable('node').set({ visibility: 'personal', owner_id: actor.userId }).where('id', '=', id).execute());
    await settle();
    expect(them.ids()).toContain(id);
    them.got.length = 0;
    owner.got.length = 0;
    await updateTask(ctx, actor, id, { title: 'Still private' });
    await updateTask(ctx, actor, id, { status: 'doing' });
    await settle();
    expect(owner.ids()).toContain(id);
    expect(them.ids()).not.toContain(id);
    owner.unsub();
    them.unsub();
  });

  it('coalesces a bulk statement: one NOTIFY, and a resync instead of thousands of ids', async () => {
    const ids = await Promise.all(Array.from({ length: 300 }, (_, i) => createTask(ctx, actor, { title: `Bulk ${i}`, origin: 'user' })));
    await settle();
    const sub = listen(actor);
    const notified: string[] = [];
    const spy = new pg.Client({ connectionString: ctx.config.DATABASE_URL });
    await spy.connect();
    spy.on('notification', (m) => notified.push(m.payload ?? ''));
    await spy.query('listen zettra_change');
    await withTenant(ctx.db, actor, (tx) => tx.updateTable('node').set({ props: json({ kind: 'todo', bulk: true }) }).where('id', 'in', ids as string[]).execute());
    await settle();
    await spy.end();
    expect(notified).toHaveLength(1);
    expect(JSON.parse(notified[0]!)).toMatchObject({ k: 'node', r: true });
    expect(sub.messages).toEqual([[{ k: 'resync' }]]);
    sub.unsub();
  });

  it('sends a burst of small changes as one message', async () => {
    const sub = listen(actor);
    const a = (await createTask(ctx, actor, { title: 'One', origin: 'user' }))!;
    const b = (await createTask(ctx, actor, { title: 'Two', origin: 'user' }))!;
    await settle();
    expect(sub.messages.length).toBeLessThanOrEqual(2);
    expect(sub.ids()).toEqual(expect.arrayContaining([a, b]));
    sub.unsub();
  });

  it('limits open streams per person and closes a session on logout', () => {
    const subs = Array.from({ length: MAX_STREAMS_PER_USER }, () => hub.subscribe(actor, () => undefined, () => undefined));
    expect(subs.every(Boolean)).toBe(true);
    expect(hub.subscribe(actor, () => undefined, () => undefined)).toBeNull();
    for (const u of subs) u!();
    const s = listen({ ...actor, session: 'tok-1' });
    const other = listen({ ...actor, session: 'tok-2' });
    hub.closeSession('tok-1');
    expect(s.closed()).toBe(true);
    expect(other.closed()).toBe(false);
    s.unsub();
    other.unsub();
  });

  it('sends a resync only once LISTEN is up — also after a failed first start', async () => {
    // A hub whose database does not exist yet: the first connect fails.
    const name = `zettra_test_live_late_${process.pid}`;
    const admin = new pg.Client({ connectionString: BASE_URL });
    await admin.connect();
    await admin.query(`drop database if exists ${name} with (force)`);
    const url = new URL(BASE_URL);
    url.pathname = `/${name}`;
    const late = new LiveHub(url.toString(), 20);
    const sub = listen(actor, late);
    await settle(500);
    expect(sub.got).toEqual([]);
    await admin.query(`create database ${name}`);
    expect(await until(() => sub.got.some((e) => e.k === 'resync'))).toBe(true);
    // Lost connection: no resync while down, one once it is back.
    sub.got.length = 0;
    await admin.query(`alter database ${name} allow_connections false`);
    await admin.query(`select pg_terminate_backend(pid) from pg_stat_activity where datname = $1`, [name]);
    await settle(4000);
    expect(sub.got).toEqual([]);
    await admin.query(`alter database ${name} allow_connections true`);
    expect(await until(() => sub.got.some((e) => e.k === 'resync'))).toBe(true);
    sub.unsub();
    await late.stop();
    await admin.query(`drop database if exists ${name} with (force)`);
    await admin.end();
  }, 30_000);

  it('serves the stream at /api/events', async () => {
    const api = createApi(ctx, actor, hub);
    const res = await api.request('/api/events');
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const first = new TextDecoder().decode((await reader.read()).value);
    expect(first).toContain('event: ready');
    const id = (await createTask(ctx, actor, { title: 'Pushed', origin: 'user' }))!;
    let text = '';
    while (!text.includes(id)) text += new TextDecoder().decode((await reader.read()).value);
    await reader.cancel();
  });
});
