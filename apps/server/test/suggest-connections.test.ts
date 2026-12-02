import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AppContext } from '../src/context.js';
import { json, newId, withTenant, asSystem } from '../src/db/db.js';
import { nodeMeta } from '../src/services/node-meta.js';
import { addEdge, getNode } from '../src/services/nodes.js';
import { suggest } from '../src/services/search.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('suggestconn'));
});
afterAll(async () => {
  await close?.();
});

async function node(title: string, type = 'note', deleted = false): Promise<string> {
  const id = newId();
  await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
    tx
      .insertInto('node')
      .values({ id, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId || null, type, title, source: 'user', source_ref: `t:${id}`, status: 'ready', props: json({}), ...(deleted ? { deleted_at: new Date() } : {}) })
      .execute(),
  );
  return id;
}

describe('suggest and connection counts', () => {
  it('typeahead matches word starts and close typos, not unrelated words that share letters', async () => {
    await node('Black Week: 30 % auf alles');
    await node('Allianz Versicherung Beitrag');
    const titles = (await suggest(ctx, actor, 'Alli')).map((s) => s.title);
    expect(titles).toContain('Allianz Versicherung Beitrag');
    expect(titles).not.toContain('Black Week: 30 % auf alles');
    expect((await suggest(ctx, actor, 'Versicherng')).map((s) => s.title)).toContain('Allianz Versicherung Beitrag');
  });

  it('the node page and cards count the same connections', async () => {
    const a = await node('Rechnung A');
    const b = await node('Vertrag B');
    const gone = await node('Gelöscht', 'note', true);
    const topic = await node('Finanzen', 'topic');
    await addEdge(ctx, actor, a, b, 'mentions');
    await addEdge(ctx, actor, a, gone, 'mentions');
    await addEdge(ctx, actor, a, topic, 'about_topic');
    const detail = await getNode(ctx, actor, a);
    const meta = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => nodeMeta(tx, [a]));
    expect(detail?.connections).toBe(1);
    expect(meta.get(a)?.connections).toBe(1);
  });
});
