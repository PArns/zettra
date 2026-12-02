/**
 * Performance regression suite (design doc §7.5). Seeds a synthetic graph into its own tenant
 * and times the benchmark queries. Usage: pnpm bench [docs=20000] [--vectors]
 */
import { sql } from 'kysely';
import { createTenant, seedTopics } from '../bootstrap.js';
import { loadConfig } from '../config.js';
import { createDb, json, newId, vectorLiteral, withTenant, asSystem, type Db } from '../db/db.js';
import { migrate } from '../db/migrate.js';
import { ModelRouter } from '../ai/model-router.js';
import type { Actor, AppContext } from '../context.js';
import { neighbors, reviewQueue } from '../services/nodes.js';
import { search } from '../services/search.js';

const N = Number(process.argv.find((a) => /^\d+$/.test(a)) ?? 20000);
const WITH_VECTORS = process.argv.includes('--vectors');
const RUNS = 20;

const WORDS = ('rechnung vertrag versicherung kündigung miete nebenkosten finanzamt steuer bescheid arzt befund rezept ' +
  'auto werkstatt inspektion reifen telekom mobilfunk internet strom gas heizung bank konto überweisung kredit ' +
  'urlaub flug hotel buchung schule kita kindergeld gehalt arbeitgeber bewerbung garantie bestellung lieferung').split(' ');
const ORGS = ['Telekom', 'Allianz', 'Vodafone', 'Sparkasse', 'AOK', 'Finanzamt Berlin', 'Stadtwerke', 'ADAC', 'Amazon', 'IKEA'];

const rnd = (n: number) => Math.floor(Math.random() * n);
const pick = <T,>(a: T[]): T => a[rnd(a.length)]!;

// Realistic corpus: domain words plus 5000 synthetic tokens, drawn Zipf-distributed (s≈1) so
// that common words are frequent and specific words are rare — like real documents.
const SYLLABLES = ['ka', 'ber', 'lin', 'to', 'mar', 'sen', 'dor', 'fi', 'ga', 'ren', 'stu', 'vo', 'hel', 'mo', 'tra', 'pe'];
const VOCAB = [...WORDS];
while (VOCAB.length < 5000 + WORDS.length) VOCAB.push(Array.from({ length: 2 + rnd(3) }, () => pick(SYLLABLES)).join('') + VOCAB.length);
for (let i = VOCAB.length - 1; i > 0; i--) {
  const j = rnd(i + 1);
  [VOCAB[i], VOCAB[j]] = [VOCAB[j]!, VOCAB[i]!];
}
const HARMONIC = VOCAB.reduce((s, _w, i) => s + 1 / (i + 1), 0);
function zipfWord(): string {
  let r = Math.random() * HARMONIC;
  for (let i = 0; i < VOCAB.length; i++) {
    r -= 1 / (i + 1);
    if (r <= 0) return VOCAB[i]!;
  }
  return VOCAB[VOCAB.length - 1]!;
}
const sentence = (len: number) => Array.from({ length: len }, zipfWord).join(' ');

async function seed(db: Db, actor: Actor): Promise<void> {
  const topics = await withTenant(db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('type', '=', 'topic').execute());
  const people: string[] = [];
  await withTenant(db, asSystem(actor.tenantId), async (tx) => {
    for (let i = 0; i < 300; i++) {
      const id = newId();
      people.push(id);
      await tx.insertInto('node').values({ id, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId, type: 'person', title: `Person ${i} ${pick(ORGS)}`, source: 'bench', status: 'ready' }).execute();
    }
  });
  const batch = 1000;
  for (let start = 0; start < N; start += batch) {
    await withTenant(db, asSystem(actor.tenantId), async (tx) => {
      const nodes = [];
      const chunks = [];
      const edges = [];
      const fields = [];
      for (let i = start; i < Math.min(start + batch, N); i++) {
        const id = newId();
        const org = pick(ORGS);
        const date = new Date(Date.UTC(2018 + rnd(9), rnd(12), 1 + rnd(28)));
        nodes.push({
          id, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId,
          type: i % 7 === 0 ? 'email' : 'document', title: `${org} ${pick(WORDS)} ${i}`, summary: sentence(12),
          occurred_at: date, source: 'bench', status: 'ready',
        });
        for (let c = 0; c < 3; c++) {
          chunks.push({
            id: newId(), tenant_id: actor.tenantId, node_id: id, extraction_id: null, ord: c,
            text: `${org} ${sentence(120)}`, anchor: json({ page: c + 1 }),
            embedding: WITH_VECTORS ? vectorLiteral(Array.from({ length: 1024 }, () => Math.random() - 0.5)) : null,
            embedding_model: WITH_VECTORS ? 'random' : null,
          });
        }
        const topic = pick(topics).id;
        edges.push({ id: newId(), tenant_id: actor.tenantId, src: id, dst: topic, kind: 'about_topic', origin: 'heuristic', confidence: Math.random(), review: 'unreviewed', evidence: json([]) });
        edges.push({ id: newId(), tenant_id: actor.tenantId, src: id, dst: pick(people), kind: 'sender', origin: 'connector', confidence: 1, review: 'confirmed', evidence: json([]) });
        fields.push({ id: newId(), tenant_id: actor.tenantId, node_id: id, key: 'amount_gross', value_text: null, value_num: Math.round(Math.random() * 100000) / 100, value_date: null, value_node: null, value_bool: null, origin: 'heuristic', confidence: Math.random(), review: 'unreviewed', extraction_id: null, evidence: json([]) });
      }
      await tx.insertInto('node').values(nodes).execute();
      await tx.insertInto('chunk').values(chunks).execute();
      await tx.insertInto('edge').values(edges).onConflict((oc) => oc.doNothing()).execute();
      await tx.insertInto('node_field').values(fields).execute();
    });
    process.stdout.write(`\rseeded ${Math.min(start + batch, N)}/${N}`);
  }
  process.stdout.write('\n');
  await sql`analyze`.execute(db);
}

async function time(name: string, budgetMs: number, fn: () => Promise<unknown>): Promise<boolean> {
  await fn(); // warm-up
  const samples: number[] = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    await fn();
    samples.push(performance.now() - t);
  }
  samples.sort((a, b) => a - b);
  const p50 = samples[Math.floor(RUNS * 0.5)]!;
  const p95 = samples[Math.floor(RUNS * 0.95) - 1]!;
  const ok = p95 <= budgetMs;
  console.log(`${ok ? '✓' : '✗'} ${name.padEnd(42)} p50 ${p50.toFixed(1).padStart(7)} ms   p95 ${p95.toFixed(1).padStart(7)} ms   (budget ${budgetMs} ms)`);
  return ok;
}

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_URL);
await migrate(pool);
const actor = await createTenant(db, `bench-${Date.now()}`);
await seedTopics(db, actor);
console.log(`seeding ${N} documents (${N * 3} chunks${WITH_VECTORS ? ', random vectors' : ''}) …`);
await seed(db, actor);

const ctx = { config: { ...config, EMBED_URL: undefined }, db, router: new ModelRouter({ ...config, EMBED_URL: undefined }) } as unknown as AppContext;
const sample = await withTenant(db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('type', '=', 'document').limit(1).executeTakeFirstOrThrow());

const results = [
  await time('1 hybrid search (fts + title)', 100, () => search(ctx, actor, { q: 'telekom kündigung', limit: 20 })),
  await time('1b hybrid search with type filter', 100, () => search(ctx, actor, { q: 'versicherung miete', types: ['email'], limit: 20 })),
  await time('2 neighbourhood, 2 hops', 100, () => neighbors(ctx, actor, sample.id, 2)),
  await time('3 facet counts (type × year) for a query', 150, () =>
    withTenant(db, asSystem(actor.tenantId), (tx) =>
      sql`select n.type, extract(year from n.occurred_at) as y, count(distinct n.id)
          from chunk c join node n on n.id = c.node_id
          where c.tsv @@ websearch_to_tsquery('german', 'rechnung')
          group by 1, 2`.execute(tx),
    )),
  await time('6 review queue (most uncertain first)', 100, () => reviewQueue(ctx, actor, 50)),
];
if (WITH_VECTORS) {
  const v = vectorLiteral(Array.from({ length: 1024 }, () => Math.random() - 0.5));
  results.push(
    await time('4 vector kNN (HNSW) top 50', 100, () =>
      withTenant(db, asSystem(actor.tenantId), (tx) =>
        sql`select node_id from chunk where embedding is not null order by embedding <=> ${v}::halfvec limit 50`.execute(tx),
      )),
  );
}
console.log(results.every(Boolean) ? '\nall benchmarks within budget' : '\nsome benchmarks exceeded their budget');
await db.destroy();
