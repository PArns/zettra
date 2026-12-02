/**
 * Timing of the tag filter engine (design §16l) on a synthetic tenant: 20k entries, 60 tags, one
 * tag with ~800 members. Usage (on a throwaway database only):
 *   DATABASE_URL=postgres://…/zettra_bench_tags pnpm -C apps/server exec tsx src/cli/bench-tags.ts [nodes=20000]
 */
import { parseFolderPath } from '@zettra/core';
import { sql } from 'kysely';
import { createAppContext } from '../app-context.js';
import { loadConfig } from '../config.js';
import { asSystem, withTenant } from '../db/db.js';
import { search } from '../services/search.js';
import { folderView, tagPage } from '../services/tags.js';

const N = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 20000);
const RUNS = 7;

const { ctx, actor, close } = await createAppContext(loadConfig(process.env));
const t = actor.tenantId;
const seeded = await withTenant(ctx.db, asSystem(t), (tx) => sql<{ n: number }>`select count(*)::int as n from node where source = 'bench-tags'`.execute(tx));
if (!seeded.rows[0]?.n) {
  await withTenant(ctx.db, asSystem(t), async (tx) => {
    await sql`insert into node (id, tenant_id, space_id, owner_id, type, title, source, source_ref, status)
      select gen_random_uuid(), ${t}, ${actor.spaceId}, ${actor.userId}, 'tag', 'gen-tag-' || i, 'bench-tags', 'gtag:' || i, 'ready' from generate_series(1, 60) i`.execute(tx);
    await sql`insert into node (id, tenant_id, space_id, owner_id, type, title, source, status, occurred_at)
      select gen_random_uuid(), ${t}, ${actor.spaceId}, ${actor.userId}, 'document', 'Gen-Dok ' || i, 'bench-tags', 'ready',
             timestamptz '2020-01-01' + (random() * 2500) * interval '1 day'
      from generate_series(1, ${N}) i`.execute(tx);
    // Every entry gets two random tags; gen-tag-1 gets ~800 members.
    await sql`insert into edge (id, tenant_id, src, dst, kind, origin, confidence, review)
      select gen_random_uuid(), ${t}, d.id, g.id, 'tagged_with', 'user', 1, 'confirmed'
      from (select id, row_number() over () as rn from node where source = 'bench-tags' and type = 'document') d
      cross join generate_series(0, 1) k
      join lateral (select id from node where source = 'bench-tags' and type = 'tag'
                    and title = 'gen-tag-' || (case when d.rn % 25 = 0 and k = 0 then 1 else 2 + (d.rn * 7 + k) % 59 end)) g on true
      on conflict do nothing`.execute(tx);
    await sql`insert into node_field (id, tenant_id, node_id, key, value_text, value_num, origin, confidence, review)
      select gen_random_uuid(), ${t}, id, k.key, case when k.key = 'doc_type' then 'invoice' when k.key = 'currency' then 'EUR' end,
             case when k.key = 'amount_gross' then round((random() * 300)::numeric, 2) end, 'heuristic', 0.8, 'unreviewed'
      from node, (values ('doc_type'), ('amount_gross'), ('currency')) k(key)
      where source = 'bench-tags' and type = 'document' and random() < 0.4`.execute(tx);
    await sql`analyze`.execute(tx);
  });
}
const tagId = (await withTenant(ctx.db, asSystem(t), (tx) => sql<{ id: string }>`select id from node where title = 'gen-tag-1'`.execute(tx))).rows[0]!.id;
const members = (await withTenant(ctx.db, asSystem(t), (tx) => sql<{ n: number }>`select count(*)::int as n from edge where dst = ${tagId}`.execute(tx))).rows[0]!.n;

async function time(label: string, fn: () => Promise<unknown>) {
  const ms: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const s = performance.now();
    await fn();
    ms.push(performance.now() - s);
  }
  ms.sort((a, b) => a - b);
  console.log(`${label.padEnd(44)} median ${ms[Math.floor(RUNS / 2)]!.toFixed(0).padStart(5)} ms   max ${ms[RUNS - 1]!.toFixed(0).padStart(5)} ms`);
}

console.log(`${N} entries, gen-tag-1 has ${members} members, ${RUNS} runs each`);
await time('folder root', () => folderView(ctx, actor, [], { limit: 20 }));
await time('folder gen-tag-1 (800)', () => folderView(ctx, actor, parseFolderPath(['gen-tag-1']), { limit: 100 }));
await time('folder gen-tag-1/2022', () => folderView(ctx, actor, parseFolderPath(['gen-tag-1', '2022']), { limit: 100 }));
await time('folder 2022', () => folderView(ctx, actor, parseFolderPath(['2022']), { limit: 100 }));
await time('folder typ:invoice', () => folderView(ctx, actor, parseFolderPath(['typ:invoice']), { limit: 100 }));
await time('tag page (tagPage + folder with tagId)', async () => {
  await tagPage(ctx, actor, tagId, 'de');
  await folderView(ctx, actor, [{ kind: 'tag', name: tagId }], { tagId, limit: 200 });
});
await time('search #gen-tag-1 2022', () => search(ctx, actor, { q: '#gen-tag-1 2022' }));
await time('search 2022', () => search(ctx, actor, { q: '2022' }));
await close();
