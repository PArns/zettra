/**
 * Learning challenge — life domains (Bereiche). Signal in: the user sets a node's domain
 * (`setDomain`) or creates a rule (`updateDomainRules` / `applyLearning`). Stored: a user-origin
 * confirmed `in_domain` edge + feedback, or `rules` on the domain node. Effect: later nodes get votes
 * from rules (explicit), from confirmed decisions of the same sender / e-mail domain (learned) and
 * from neighbour guesses (weak). Each test is one scenario and states its expectation.
 */
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { json, newId, withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { learningSuggestions, listDomains, reclassifyAll, setDomain, updateDomainRules } from '../src/services/domains.js';
import { ingest } from '../src/services/ingest.js';
import { makeEml, setupTestApp } from './helpers.js';

const MCP_TOKEN = 'learning-token-0123456789';
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('learning_domains', { MCP_TOKEN }));
});
afterAll(async () => {
  await close?.();
});

let seq = 0;
/** A neutral mail (no domain keywords) from `from`. */
async function mail(from: string, opts: { subject?: string; body?: string; headers?: Record<string, string>; as?: Actor } = {}) {
  seq++;
  const a = opts.as ?? actor;
  const eml = makeEml({ subject: opts.subject ?? `Info ${seq}`, body: opts.body ?? `Hallo, kurze Info Nummer ${seq}.`, from, messageId: `<m${seq}@learning.test>`, ...(opts.headers ? { headers: opts.headers } : {}) });
  const r = await ingest(ctx, a, { bytes: eml, filename: `m${seq}.eml`, source: 'upload' });
  await runPipeline(ctx, a.tenantId, r.nodeId);
  return r.nodeId;
}

async function domainOf(nodeId: string, a: Actor = actor) {
  return withTenant(ctx.db, asSystem(a.tenantId), async (tx) => {
    const r = await sql<{ key: string; origin: string; review: string; evidence: Array<{ reason: string }> }>`
      select d.props->>'key' as key, e.origin, e.review, e.evidence from edge e join node d on d.id = e.dst
      where e.src = ${nodeId} and e.kind = 'in_domain' and e.review <> 'rejected'`.execute(tx);
    expect(r.rows.length, 'exactly one active domain').toBeLessThanOrEqual(1);
    return r.rows[0];
  });
}

const rulesOf = async (key: string, a: Actor = actor) => (await listDomains(ctx, a)).find((x) => x.key === key)!.rules;
const allRules = async (a: Actor = actor) => (await listDomains(ctx, a)).flatMap((d) => [...d.rules.emailDomains, ...d.rules.keywords, ...d.rules.entities]);
const feedbackCount = async (target: string) =>
  withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => Number((await sql<{ n: number }>`select count(*)::int as n from feedback where target_id = ${target}`.execute(tx)).rows[0]!.n));

describe('positive learning', () => {
  it('after the user files three Stadtwerke mails under Verein, the next mail from another Stadtwerke address lands there — without any rule being created', async () => {
    const ids = [await mail('Kasse <kasse@stadtwerke.de>'), await mail('Info <info@stadtwerke.de>'), await mail('Abrechnung <abrechnung@stadtwerke.de>')];
    expect((await domainOf(ids[0]!))?.key).toBe('privat'); // neutral text → default
    for (const id of ids) await setDomain(ctx, actor, id, 'verein');
    const next = await mail('Service <service@stadtwerke.de>');
    const d = (await domainOf(next))!;
    expect(d.key).toBe('verein');
    expect([d.origin, d.review]).toEqual(['heuristic', 'unreviewed']); // still only a guess
    expect(d.evidence.map((e) => e.reason).join(' ')).toMatch(/stadtwerke\.de: 3 bestätigte/);
    expect(await allRules()).toEqual([]); // invariant 14: learning from decisions, not a rule
  });
});

describe('anti-patterns', () => {
  it('machine guesses repeated many times never become a rule or "confirmed" evidence (invariant 14)', async () => {
    for (let i = 0; i < 8; i++) await mail(`Team${i} <team${i}@firma-x.de>`, { subject: `Projekt Meeting ${i}`, body: 'Agenda für das Projekt-Meeting mit dem Kunden, Deadline Freitag.' });
    expect(await allRules()).toEqual([]);
    const fresh = await mail('Neu <neu@firma-x.de>');
    const d = (await domainOf(fresh))!;
    expect(d.review).toBe('unreviewed');
    expect(d.evidence.map((e) => e.reason).join(' ')).not.toMatch(/bestätigte/);
    const s = (await learningSuggestions(ctx, actor)).find((x) => x.ref === 'firma-x.de')!;
    expect(s.ruleFor).toBeNull(); // offered, never applied by itself
  });

  it('feedback poisoning: 3 wrong decisions against 8 right ones do not flip the sender (no tie at the cap)', async () => {
    const right = [];
    for (let i = 0; i < 8; i++) right.push(await mail('Club <post@tsv-poison.de>'));
    const wrong = [];
    for (let i = 0; i < 3; i++) wrong.push(await mail('Club <post@tsv-poison.de>'));
    for (const id of right) await setDomain(ctx, actor, id, 'verein');
    for (const id of wrong) await setDomain(ctx, actor, id, 'arbeit'); // the outliers come last (newest)
    const next = await mail('Club <post@tsv-poison.de>');
    expect((await domainOf(next))!.key).toBe('verein');
  });

  it('a single outlier does not flip a well-established rule', async () => {
    await updateDomainRules(ctx, actor, 'arbeit', { emailDomains: ['ruled.de'] });
    const a = await mail('A <a@ruled.de>');
    await setDomain(ctx, actor, a, 'privat'); // one exception
    const next = await mail('B <b@ruled.de>');
    expect((await domainOf(next))!.key).toBe('arbeit');
    expect((await domainOf(a))!.key).toBe('privat'); // the exception itself stays
  });

  it('conflicting rules (same e-mail domain under two Bereiche): the latest explicit rule wins', async () => {
    await updateDomainRules(ctx, actor, 'verein', { emailDomains: ['dual.de'] });
    await updateDomainRules(ctx, actor, 'arbeit', { emailDomains: [...(await rulesOf('arbeit')).emailDomains, 'dual.de'] });
    expect((await rulesOf('verein')).emailDomains).not.toContain('dual.de');
    const m = await mail('X <x@dual.de>');
    expect((await domainOf(m))!.key).toBe('arbeit');
  });

  it('generic signals: a freemail rule is refused, newsletters do not teach, a cross-domain tag is flagged generic', async () => {
    await updateDomainRules(ctx, actor, 'privat', { emailDomains: ['gmail.com', 'familie-meier.de'] });
    expect((await rulesOf('privat')).emailDomains).toEqual(['familie-meier.de']);

    for (let i = 0; i < 6; i++) await mail('Shop <news@mega-shop.de>', { subject: `Angebote der Woche ${i}`, headers: { 'List-Unsubscribe': '<mailto:unsub@mega-shop.de>', Precedence: 'bulk' } });
    expect((await learningSuggestions(ctx, actor)).some((s) => s.ref === 'mega-shop.de')).toBe(false);

    // A tag on documents the user filed under different Bereiche.
    const docs = [await mail('P <p1@x-one.de>'), await mail('P <p2@x-two.de>'), await mail('P <p3@x-three.de>'), await mail('P <p4@x-four.de>')];
    await setDomain(ctx, actor, docs[0]!, 'arbeit');
    await setDomain(ctx, actor, docs[1]!, 'privat');
    await setDomain(ctx, actor, docs[2]!, 'verein');
    await setDomain(ctx, actor, docs[3]!, 'privat');
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      const tag = newId();
      await tx.insertInto('node').values({ id: tag, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId, type: 'tag', title: 'rechnung', source: 'model', source_ref: 'tag:rechnung', status: 'ready', props: json({}) }).execute();
      for (const d of docs) await tx.insertInto('edge').values({ id: newId(), tenant_id: actor.tenantId, src: d, dst: tag, kind: 'tagged_with', origin: 'model', confidence: 0.8, review: 'unreviewed', evidence: json([]) }).execute();
    });
    const tag = (await learningSuggestions(ctx, actor)).find((s) => s.kind === 'tag' && s.label === 'rechnung')!;
    expect(tag.generic).toBe(true);
    const single = (await learningSuggestions(ctx, actor)).find((s) => s.ref === 'stadtwerke.de');
    expect(single?.generic ?? false).toBe(false);
  });

  it('drift: the user moves a sender from Arbeit to Verein — the latest decision wins and a re-run does not resurrect the old one', async () => {
    const old = [await mail('D <d@drift.de>'), await mail('D <d@drift.de>')];
    for (const id of old) await setDomain(ctx, actor, id, 'arbeit');
    const newer = [await mail('D <d@drift.de>'), await mail('D <d@drift.de>')];
    for (const id of newer) await setDomain(ctx, actor, id, 'verein');
    const next = await mail('D <d@drift.de>');
    expect((await domainOf(next))!.key).toBe('verein'); // even split → newest decision

    // Moving the old ones too, then re-running everything, keeps Verein everywhere.
    for (const id of old) await setDomain(ctx, actor, id, 'verein');
    for (const id of [...old, ...newer]) await runPipeline(ctx, actor.tenantId, id, true);
    await reclassifyAll(ctx, actor);
    for (const id of [...old, ...newer]) expect((await domainOf(id))!).toMatchObject({ key: 'verein', origin: 'user', review: 'confirmed' });
  });

  it('drift over time: newer mails filed under Verein move a sender with a year-old Arbeit history — one new outlier does not, and no rule appears', async () => {
    const age = async (ids: string[], days: number) =>
      withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
        sql`update edge set updated_at = now() - make_interval(days => ${days}) where src = any(${ids}::uuid[]) and kind = 'in_domain' and origin = 'user'`.execute(tx),
      );
    const history = async (from: string) => {
      const ids = [];
      for (let i = 0; i < 8; i++) ids.push(await mail(from));
      for (const id of ids) await setDomain(ctx, actor, id, 'arbeit');
      await age(ids, 365);
      return ids;
    };

    await history('Verband <info@moved.de>');
    for (let i = 0; i < 3; i++) await setDomain(ctx, actor, await mail('Verband <info@moved.de>'), 'verein');
    expect((await domainOf(await mail('Verband <info@moved.de>')))!.key).toBe('verein');

    await history('Firma <info@steady.de>');
    await setDomain(ctx, actor, await mail('Firma <info@steady.de>'), 'privat');
    expect((await domainOf(await mail('Firma <info@steady.de>')))!.key).toBe('arbeit');
    expect(await allRules()).not.toEqual(expect.arrayContaining(['moved.de']));
    expect(await allRules()).not.toEqual(expect.arrayContaining(['steady.de']));
  });

  it('an MCP agent flooding set_domain stays unreviewed, creates no feedback or rule, never overrides the user and does not teach', async () => {
    const call = async (name: string, args: Record<string, unknown>) =>
      (await (
        await createApi(ctx, actor).request('/mcp', {
          method: 'POST',
          headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${MCP_TOKEN}` },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
        })
      ).json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };

    const flooded = [];
    for (let i = 0; i < 6; i++) flooded.push(await mail('Agent <x@agentflood.de>'));
    for (const id of flooded) await call('set_domain', { id, domain: 'arbeit' });
    for (const id of flooded) {
      expect(await domainOf(id)).toMatchObject({ key: 'arbeit', origin: 'agent', review: 'unreviewed' });
      expect(await feedbackCount(id)).toBe(0);
    }
    expect(await allRules()).not.toContain('agentflood.de');
    const next = await mail('Agent <y@agentflood.de>');
    expect(((await domainOf(next))!.evidence ?? []).map((e) => e.reason).join(' ')).not.toMatch(/bestätigte/);

    // The user decided one; the agent cannot override it.
    await setDomain(ctx, actor, flooded[0]!, 'verein');
    const r = await call('set_domain', { id: flooded[0], domain: 'privat' });
    expect(r.result.content[0]!.text).toMatch(/user/i);
    expect(await domainOf(flooded[0]!)).toMatchObject({ key: 'verein', origin: 'user', review: 'confirmed' });

    // Nor can it suppress a user decision through review_link.
    const userEdge = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select('id').where('src', '=', flooded[0]!).where('kind', '=', 'in_domain').where('origin', '=', 'user').executeTakeFirstOrThrow());
    const rv = await call('review_link', { id: userEdge.id, verdict: 'rejected' });
    expect(rv.result.isError).toBe(true);
    expect(await domainOf(flooded[0]!)).toMatchObject({ key: 'verein', review: 'confirmed' });
  });

  it('idempotency: setting the same domain twice records one decision; re-running the pipeline and reclassify twice change nothing', async () => {
    const id = await mail('I <i@idem.de>');
    await setDomain(ctx, actor, id, 'arbeit');
    await setDomain(ctx, actor, id, 'arbeit');
    expect(await feedbackCount(id)).toBe(1);
    const before = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select(['id', 'dst', 'review']).where('kind', '=', 'in_domain').orderBy('id').execute());
    await reclassifyAll(ctx, actor);
    await reclassifyAll(ctx, actor);
    await runPipeline(ctx, actor.tenantId, id);
    await runPipeline(ctx, actor.tenantId, id);
    const after = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select(['id', 'dst', 'review']).where('kind', '=', 'in_domain').orderBy('id').execute());
    expect(after).toEqual(before);
    const counts = await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => (await sql<{ n: number }>`select count(*)::int as n from extraction where node_id = ${id}`.execute(tx)).rows[0]!.n);
    await runPipeline(ctx, actor.tenantId, id);
    expect(await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => (await sql<{ n: number }>`select count(*)::int as n from extraction where node_id = ${id}`.execute(tx)).rows[0]!.n)).toBe(counts);
  });

  it('cross-tenant: rules and decisions of tenant A never affect tenant B', async () => {
    const b = await createTenant(ctx.db, 'Tenant B');
    await updateDomainRules(ctx, actor, 'verein', { emailDomains: [...(await rulesOf('verein')).emailDomains, 'crossco.de'] });
    for (let i = 0; i < 3; i++) await setDomain(ctx, actor, await mail('C <c@crossco.de>'), 'verein');
    // B's mailbox: their own address is the recipient of most mails.
    const inB = [];
    for (let i = 0; i < 3; i++) inB.push(await mail('C <c@crossco.de>', { as: b }));
    const d = (await domainOf(inB[2]!, b))!;
    expect(d.key).toBe('privat');
    expect(d.evidence.map((e) => e.reason).join(' ')).not.toMatch(/crossco|bestätigte/);
    expect(await allRules(b)).toEqual([]);
  });
});
