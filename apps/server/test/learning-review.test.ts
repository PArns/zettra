/**
 * Learning challenge — review of machine output (fields, edges, entities), the precision curve
 * ("Erkennungsqualität"), case suggestions and agent proposals. Signal in: confirm / reject /
 * correct (user) or propose_* (agent). Stored: review state on the row + feedback. Effect: re-runs
 * keep user decisions (inv. 5), rejected values are not re-created (inv. 4), precision is computed
 * from review states. Each test is one scenario and states its expectation.
 */
import { sql } from 'kysely';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { quality } from '../src/services/assistant.js';
import { caseCandidates, dismissCandidate } from '../src/services/case-suggest.js';
import { ingest } from '../src/services/ingest.js';
import { getNode, reviewEdge, reviewField } from '../src/services/nodes.js';
import { createNote } from '../src/services/pages.js';
import { setupTestApp } from './helpers.js';

const MCP_TOKEN = 'learning-review-0123456789';
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('learning_review', { MCP_TOKEN }));
});
afterAll(async () => {
  await close?.();
});

const invoice = (n: number, extra: string[] = []) =>
  [
    'Telekom Deutschland GmbH',
    'Rechnung für Ihren Mobilfunk Vertrag',
    `Rechnungsdatum: 0${(n % 9) + 1}.11.2026`,
    `Rechnungsnummer: RE-2026-${1000 + n}`,
    'Gesamtbetrag 39,95 €',
    'IBAN DE89 3704 0044 0532 0130 00',
    ...extra,
  ].join('\n');

async function add(text: string, filename: string) {
  const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(text), filename, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}

const mcp = async (name: string, args: Record<string, unknown>) =>
  (await (
    await createApi(ctx, actor).request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${MCP_TOKEN}` },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
    })
  ).json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };

const feedbackFor = async (id: string) => withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => (await sql<{ n: number }>`select count(*)::int as n from feedback where target_id = ${id}`.execute(tx)).rows[0]!.n);

describe('corrections survive re-runs (invariants 4 + 5)', () => {
  it('a corrected amount survives a forced re-run (same input, as after a step_version bump)', async () => {
    const id = await add(invoice(1), 'inv1.txt');
    const amount = (await getNode(ctx, actor, id))!.fields.find((f) => f.key === 'amount_gross')!;
    expect(Number(amount.value_num)).toBe(39.95);
    await reviewField(ctx, actor, amount.id, 'corrected', { num: 41 });
    await runPipeline(ctx, actor.tenantId, id, true);
    await runPipeline(ctx, actor.tenantId, id, true);
    const after = (await getNode(ctx, actor, id))!.fields.filter((f) => f.key === 'amount_gross' && f.review !== 'rejected');
    expect(after.map((f) => [Number(f.value_num), f.review, f.origin])).toEqual([[41, 'corrected', 'user']]);
  });

  it('a corrected IBAN (multi-valued slot) does not bring the wrong IBAN back on re-run, and counts once in precision', async () => {
    const id = await add(invoice(2), 'inv2.txt');
    const iban = (await getNode(ctx, actor, id))!.fields.find((f) => f.key === 'iban')!;
    expect(iban).toBeDefined();
    const ibanRows = async () => (await quality(ctx, actor)).fields.filter((r) => r.task === 'iban');
    const sum = (rows: Awaited<ReturnType<typeof ibanRows>>, k: 'corrected' | 'rejected' | 'confirmed') => rows.reduce((s, r) => s + r[k], 0);
    const before = await ibanRows();
    await reviewField(ctx, actor, iban.id, 'corrected', { text: 'DE02120300000000202051' });
    const after = await ibanRows();
    expect(sum(after, 'corrected') - sum(before, 'corrected')).toBe(1);
    expect(sum(after, 'rejected') - sum(before, 'rejected')).toBe(0);
    await runPipeline(ctx, actor.tenantId, id, true);
    const active = (await getNode(ctx, actor, id))!.fields.filter((f) => f.key === 'iban' && f.review !== 'rejected');
    expect(active.map((f) => f.value_text)).toEqual(['DE02120300000000202051']);
  });

  it('a rejected org (sender) and topic are not re-created by a re-run', async () => {
    const id = await add(invoice(3), 'inv3.txt');
    const d = (await getNode(ctx, actor, id))!;
    const sender = d.edges.find((e) => e.kind === 'sender')!;
    const topic = d.edges.find((e) => e.kind === 'about_topic')!;
    await reviewEdge(ctx, actor, sender.id, 'rejected');
    await reviewEdge(ctx, actor, topic.id, 'rejected');
    await runPipeline(ctx, actor.tenantId, id, true);
    const after = (await getNode(ctx, actor, id))!.edges;
    expect(after.filter((e) => e.kind === 'sender' && e.review !== 'rejected')).toEqual([]);
    expect(after.filter((e) => e.kind === 'about_topic' && e.other_title === topic.other_title).map((e) => e.review)).toEqual(['rejected']);
  });
});

describe('precision ("Erkennungsqualität") and idempotency', () => {
  it('one early rejection followed by nine confirmations: precision recovers to 0.9; repeating a verdict counts once', async () => {
    const before = (await quality(ctx, actor)).links.find((r) => r.task === 'about_topic' && r.origin === 'heuristic');
    const ids = [];
    for (let i = 10; i < 20; i++) ids.push(await add(invoice(i, [`Kundennummer K-${i}`]), `p${i}.txt`));
    const edges = [];
    for (const id of ids) edges.push((await getNode(ctx, actor, id))!.edges.find((e) => e.kind === 'about_topic' && e.review === 'unreviewed')!);
    await reviewEdge(ctx, actor, edges[0]!.id, 'rejected');
    for (const e of edges.slice(1)) await reviewEdge(ctx, actor, e.id, 'confirmed');
    const row = (await quality(ctx, actor)).links.find((r) => r.task === 'about_topic' && r.origin === 'heuristic')!;
    expect(row.confirmed - (before?.confirmed ?? 0)).toBe(9);
    expect(row.rejected - (before?.rejected ?? 0)).toBe(1);
    // Repeating verdicts (double click, retry) changes neither precision nor the feedback log.
    for (const e of edges.slice(1)) await reviewEdge(ctx, actor, e.id, 'confirmed');
    expect((await quality(ctx, actor)).links.find((r) => r.task === 'about_topic' && r.origin === 'heuristic')).toEqual(row);
    expect(await feedbackFor(edges[1]!.id)).toBe(1);
  });
});

describe('agents (invariant 13)', () => {
  it('an agent cannot add a competing value to a field the user corrected, nor re-propose the wrong one', async () => {
    const id = await add(invoice(4), 'inv4.txt');
    const amount = (await getNode(ctx, actor, id))!.fields.find((f) => f.key === 'amount_gross')!;
    await reviewField(ctx, actor, amount.id, 'corrected', { num: 41 });
    for (let i = 0; i < 5; i++) {
      const r = await mcp('propose_field', { id, key: 'amount_gross', number: 39.95, agent: 'flood' });
      expect(r.result.content[0]!.text).toMatch(/user/);
    }
    const r2 = await mcp('propose_field', { id, key: 'amount_gross', number: 77, agent: 'flood' });
    expect(r2.result.content[0]!.text).toMatch(/user/);
    const active = (await getNode(ctx, actor, id))!.fields.filter((f) => f.key === 'amount_gross' && f.review !== 'rejected');
    expect(active.map((f) => Number(f.value_num))).toEqual([41]);
  });

  it('an agent "confirming" or "rejecting" a machine suggestion only records an opinion: no state change, no feedback, no precision change', async () => {
    const id = await add(invoice(6), 'inv6.txt');
    const topic = (await getNode(ctx, actor, id))!.edges.find((e) => e.kind === 'about_topic' && e.review === 'unreviewed')!;
    const q0 = await quality(ctx, actor);
    for (const verdict of ['confirmed', 'rejected', 'confirmed']) {
      const r = await mcp('review_link', { id: topic.id, verdict });
      expect(r.result.isError).not.toBe(true);
      expect(r.result.content[0]!.text).toMatch(/opinion/);
    }
    const edge = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select(['review', 'evidence']).where('id', '=', topic.id).executeTakeFirstOrThrow());
    expect(edge.review).toBe('unreviewed');
    expect((edge.evidence as Array<{ opinion?: string }>).filter((e) => e.opinion).map((e) => e.opinion)).toEqual(['confirmed', 'rejected', 'confirmed']);
    expect(await feedbackFor(topic.id)).toBe(0);
    expect(await quality(ctx, actor)).toEqual(q0);
    // A re-run keeps the suggestion (it was not rejected) and the user still decides.
    await runPipeline(ctx, actor.tenantId, id, true);
    expect((await getNode(ctx, actor, id))!.edges.find((e) => e.id === topic.id)?.review).toBe('unreviewed');
  });

  it('agent proposals on open fields stay unreviewed, however often repeated', async () => {
    const id = await add(invoice(5), 'inv5.txt');
    for (let i = 0; i < 5; i++) await mcp('propose_field', { id, key: 'customer_no', text: 'K-555', agent: 'flood' });
    const f = (await getNode(ctx, actor, id))!.fields.filter((x) => x.key === 'customer_no' && x.value_text === 'K-555');
    expect(f.map((x) => [x.origin, x.review])).toEqual([['agent', 'unreviewed']]);
  });
});

describe('junk entities from notes (regression)', () => {
  it('a half-typed note ("Siehe @Stadtwerke … und [[Rech") creates no organisation, sender or issuer', async () => {
    const orgsBefore = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('type', '=', 'org').execute());
    const id = await createNote(ctx, actor, {
      doc: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Siehe @Stadtwerke GmbH … und [[Rech' }] }] },
    });
    await runPipeline(ctx, actor.tenantId, id);
    await runPipeline(ctx, actor.tenantId, id, true);
    const orgsAfter = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['id', 'title']).where('type', '=', 'org').execute());
    expect(orgsAfter.length).toBe(orgsBefore.length);
    const d = (await getNode(ctx, actor, id))!;
    expect(d.edges.filter((e) => e.kind === 'sender')).toEqual([]);
    expect(d.fields.filter((f) => ['issuer', 'sender', 'recipient'].includes(f.key))).toEqual([]);
  });
});

describe('case suggestions', () => {
  const letter = (date: string, text: string) => ['Stadtwerke Musterstadt GmbH', `Datum: ${date}`, text, 'Ihr Stromvertrag, Abschlag Strom und Zählerstand.'].join('\n');

  it('a dismissed candidate is not offered again — also not when a new letter joins the group; a separate later run is offered', async () => {
    await add(letter('03.02.2026', 'Neuer Abschlag ab März.'), 'sw1.txt');
    await add(letter('10.03.2026', 'Bitte Zählerstand melden.'), 'sw2.txt');
    await add(letter('20.04.2026', 'Bestätigung Ihres Zählerstands.'), 'sw3.txt');
    const offered = (await caseCandidates(ctx, actor)).find((c) => c.title.startsWith('Stadtwerke'));
    expect(offered?.nodeIds).toHaveLength(3);
    await dismissCandidate(ctx, actor, offered!.key);
    expect((await caseCandidates(ctx, actor)).some((c) => c.title.startsWith('Stadtwerke'))).toBe(false);

    // A fourth letter in the same run: the user already said "no case" for this group.
    await add(letter('15.05.2026', 'Rechnung Abschlag Mai.'), 'sw4.txt');
    expect((await caseCandidates(ctx, actor)).some((c) => c.title.startsWith('Stadtwerke'))).toBe(false);

    // A new run half a year later is a different matter and is offered.
    await add(letter('01.12.2026', 'Jahresabrechnung Strom.'), 'sw5.txt');
    await add(letter('20.12.2026', 'Korrektur der Jahresabrechnung.'), 'sw6.txt');
    await add(letter('28.12.2026', 'Neuer Abschlag ab Januar.'), 'sw7.txt');
    const later = (await caseCandidates(ctx, actor)).find((c) => c.title.startsWith('Stadtwerke'));
    expect(later?.nodeIds).toHaveLength(3);
  });
});
