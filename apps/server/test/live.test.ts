import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { createApi } from '../src/api/app.js';
import { newId, withTenant } from '../src/db/db.js';
import { createTask, updateTask } from '../src/services/assistant.js';
import { LiveHub, MAX_STREAMS_PER_USER, type LiveEvent } from '../src/services/live.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let hub: LiveHub;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('live'));
  hub = new LiveHub(ctx.config.DATABASE_URL);
  await hub.ready();
});
afterAll(async () => {
  await hub?.stop();
  await close?.();
});

/** Collects what one subscriber hears. */
function listen(scope: { tenantId: string; userId: string }) {
  const got: LiveEvent[] = [];
  const unsub = hub.subscribe(scope, (e) => got.push(e), () => undefined)!;
  return { got, unsub, ids: () => got.flatMap((e) => ('ids' in e ? e.ids : [])) };
}
const settle = () => new Promise((r) => setTimeout(r, 300));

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

  it("never tells another member about a person's personal node", async () => {
    const member = { ...actor, userId: newId() };
    await withTenant(ctx.db, { tenantId: actor.tenantId, userId: '' }, (tx) =>
      tx.insertInto('app_user').values({ id: member.userId, tenant_id: actor.tenantId, email: `m-${member.userId}@example.org`, display_name: 'M', role: 'member' }).execute(),
    );
    const id = (await createTask(ctx, actor, { title: 'Private', origin: 'user' }))!;
    await withTenant(ctx.db, actor, (tx) => tx.updateTable('node').set({ visibility: 'personal', owner_id: actor.userId }).where('id', '=', id).execute());
    await settle();
    const owner = listen(actor);
    const them = listen(member);
    await updateTask(ctx, actor, id, { title: 'Still private' });
    await updateTask(ctx, actor, id, { status: 'doing' });
    await settle();
    expect(owner.ids()).toContain(id);
    expect(them.ids()).not.toContain(id);
    owner.unsub();
    them.unsub();
  });

  it('limits open streams per person', () => {
    const subs = Array.from({ length: MAX_STREAMS_PER_USER }, () => hub.subscribe(actor, () => undefined, () => undefined));
    expect(subs.every(Boolean)).toBe(true);
    expect(hub.subscribe(actor, () => undefined, () => undefined)).toBeNull();
    for (const u of subs) u!();
    expect(hub.subscribe(actor, () => undefined, () => undefined)).not.toBeNull();
  });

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
