import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { getCase, listCases } from '../src/services/cases.js';
import { ingest } from '../src/services/ingest.js';
import { makeEml, setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('cases'));
});
afterAll(async () => {
  await close?.();
});

async function add(bytes: Uint8Array | string, filename: string) {
  const r = await ingest(ctx, actor, { bytes: typeof bytes === 'string' ? new TextEncoder().encode(bytes) : bytes, filename, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}
/** Runs queued work (mail attachments) until nothing is left. */
async function settle() {
  for (let i = 0; i < 4; i++) {
    const pending = await ctx.db.selectFrom('node').select('id').where('status', '=', 'ingesting').execute();
    if (!pending.length) return;
    for (const p of pending) await runPipeline(ctx, actor.tenantId, p.id);
  }
}
const caseOf = async (nodeId: string) =>
  (await ctx.db.selectFrom('edge').select(['dst', 'review']).where('src', '=', nodeId).where('kind', '=', 'in_case').where('review', '<>', 'rejected').executeTakeFirst())?.dst;
const api = () => createApi(ctx, actor);
const createCaseVia = async (title: string) =>
  (await (await api().request('/api/cases', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title }) })).json()) as { id: string };

describe('cases assemble themselves', () => {
  let contract = '';
  let invoice = '';

  it('a shared contract number joins contract and invoice into one case, titled by sender and number', async () => {
    contract = await add(['Telekom Deutschland GmbH', 'Auftragsbestätigung MagentaMobil M', 'Vertragsnummer: MM-2024-991', 'Vertragsbeginn: 31.12.2024'].join('\n'), 'vertrag.txt');
    invoice = await add(['Telekom Deutschland GmbH', 'Rechnung', 'Vertragsnummer: MM-2024-991', 'Gesamtbetrag 39,95 €', 'Zahlbar bis 20.12.2026'].join('\n'), 'rechnung.txt');
    const id = await caseOf(invoice);
    expect(id).toBeTruthy();
    expect(await caseOf(contract)).toBe(id);
    const c = (await getCase(ctx, actor, id!))!;
    expect(c.title).toBe('Telekom Deutschland GmbH · MM-2024-991');
    expect(c.timeline.map((t) => t.id).sort()).toEqual([contract, invoice].sort());
    expect(c.tasks.length).toBeGreaterThan(0);
    // The pay task carries its amount for a column of its own.
    expect(c.tasks.find((t) => t.taskKind === 'pay')?.amount).toBe(39.95);
    expect(c.status).toBe('open');
  });

  it('a mail thread of three becomes a case; one mail with one attachment does not', async () => {
    const from = 'Werkstatt Huber <service@huber.example>';
    const m1 = await add(makeEml({ subject: 'Kostenvoranschlag Kupplung', body: 'Anbei der Kostenvoranschlag.', from, messageId: '<kv-1@huber.example>' }), 'm1.eml');
    const m2 = await add(
      makeEml({ subject: 'AW: Kostenvoranschlag Kupplung', body: 'Passt, bitte machen.', from: 'Alex <alex@example.org>', messageId: '<kv-2@example.org>', headers: { 'In-Reply-To': '<kv-1@huber.example>', References: '<kv-1@huber.example>' } }),
      'm2.eml',
    );
    const m3 = await add(
      makeEml({ subject: 'AW: AW: Kostenvoranschlag Kupplung', body: 'Termin am Montag.', from, messageId: '<kv-3@huber.example>', headers: { 'In-Reply-To': '<kv-2@example.org>', References: '<kv-1@huber.example> <kv-2@example.org>' } }),
      'm3.eml',
    );
    const id = await caseOf(m3);
    expect(id).toBeTruthy();
    expect(new Set([await caseOf(m1), await caseOf(m2)])).toEqual(new Set([id]));
    expect((await getCase(ctx, actor, id!))!.title).toMatch(/Kostenvoranschlag Kupplung$/);

    const lone = await add(makeEml({ subject: 'Foto vom Schaden', body: 'Siehe Anhang.', from: 'nachbar@example.net', messageId: '<foto-1@example.net>', attachment: { name: 'notiz.txt', content: 'Wasserfleck an der Decke' } }), 'lone.eml');
    await settle();
    expect(await caseOf(lone)).toBeUndefined();
  });

  it('user decisions win: a removed member stays out, a renamed case keeps its name', async () => {
    const id = (await caseOf(invoice))!;
    const res = await api().request(`/api/cases/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Handyvertrag', status: 'waiting' }) });
    expect(res.status).toBe(200);
    const third = await add(['Telekom Deutschland GmbH', 'Preisanpassung zum 01.02.2027', 'Vertragsnummer: MM-2024-991'].join('\n'), 'preis.txt');
    expect(await caseOf(third)).toBe(id);
    let c = (await getCase(ctx, actor, id))!;
    expect([c.title, c.status, c.statusSource, c.members]).toEqual(['Handyvertrag', 'waiting', 'user', 3]);

    // Lists and search rows know the case.
    const rows = (await (await api().request('/api/nodes?type=document')).json()) as Array<{ id: string; case: { id: string } | null }>;
    expect(rows.find((r) => r.id === third)!.case?.id).toBe(id);

    expect((await api().request(`/api/cases/${id}/members/${third}`, { method: 'DELETE' })).status).toBe(200);
    await runPipeline(ctx, actor.tenantId, third, true);
    expect(await caseOf(third)).toBeUndefined();
    c = (await getCase(ctx, actor, id))!;
    expect(c.members).toBe(2);
  });

  it('a title handed back to automatic is recomputed', async () => {
    const id = (await caseOf(invoice))!;
    await api().request(`/api/cases/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: null }) });
    expect((await getCase(ctx, actor, id))!.title).toBe('Telekom Deutschland GmbH · MM-2024-991');
    expect((await getCase(ctx, actor, id))!.tasks.every((t) => typeof t.taskKind === 'string')).toBe(true);
  });

  it('a link the user draws between two loose documents creates a case', async () => {
    const a = await add('Kaufvertrag Gebrauchtwagen VW Golf, Kaufpreis 12.500 €', 'kauf.txt');
    const b = await add('Zulassungsbescheinigung Teil II, VW Golf', 'zulassung.txt');
    expect(await caseOf(a)).toBeUndefined();
    const res = await api().request('/api/edges', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ src: a, dst: b, kind: 'related' }) });
    expect(res.status).toBe(201);
    const id = await caseOf(a);
    expect(id).toBeTruthy();
    expect(await caseOf(b)).toBe(id);
    expect((await listCases(ctx, actor)).some((x) => x.id === id && x.members === 2)).toBe(true);
  });

  it('a machine case dissolves when the link that formed it is rejected', async () => {
    const x = await add(['Allianz Versicherungs-AG', 'Schadenmeldung', 'Policennummer: AS-883-221'].join('\n'), 'schaden.txt');
    const y = await add(['Allianz Versicherungs-AG', 'Regulierung', 'Policennummer: AS-883-221'].join('\n'), 'regulierung.txt');
    const id = await caseOf(y);
    expect(id).toBeTruthy();
    const edge = await ctx.db.selectFrom('edge').select('id').where('kind', '=', 'related').where((eb) => eb.or([eb.and([eb('src', '=', x), eb('dst', '=', y)]), eb.and([eb('src', '=', y), eb('dst', '=', x)])])).executeTakeFirstOrThrow();
    await api().request(`/api/review/edges/${edge.id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ verdict: 'rejected' }) });
    await runPipeline(ctx, actor.tenantId, y, true);
    expect((await listCases(ctx, actor)).some((c) => c.id === id)).toBe(false);
  });

  it('a security-blocked attachment is never a case member, nor its name', async () => {
    const from = 'Unbekannt <rechnung@phish.example>';
    const m1 = await add(makeEml({ subject: 'Ihre Rechnung', body: 'Anbei.', from, messageId: '<q-1@phish.example>', attachment: { name: 'eicar.pdf.js', content: 'var x = 1;' } }), 'q1.eml');
    await settle();
    const att = (await ctx.db.selectFrom('edge').select('src').where('dst', '=', m1).where('kind', '=', 'attachment_of').executeTakeFirstOrThrow()).src;
    expect((await ctx.db.selectFrom('node').select('security').where('id', '=', att).executeTakeFirstOrThrow()).security).toBe('quarantined');
    // mail + reply + blocked file would be three; without the file it is a plain reply pair.
    const m2 = await add(makeEml({ subject: 'AW: Ihre Rechnung', body: 'Welche Rechnung?', from: 'Alex <alex@example.org>', messageId: '<q-2@example.org>', headers: { 'In-Reply-To': '<q-1@phish.example>' } }), 'q2.eml');
    expect([await caseOf(att), await caseOf(m1), await caseOf(m2)]).toEqual([undefined, undefined, undefined]);
    expect((await listCases(ctx, actor)).some((c) => /eicar/i.test(c.title ?? ''))).toBe(false);
    const { caseCandidates } = await import('../src/services/case-suggest.js');
    expect((await caseCandidates(ctx, actor, 50)).some((c) => c.nodeIds.includes(att))).toBe(false);
  });

  it('a file quarantined after the case formed leaves it, and the case is re-evaluated', async () => {
    const from = 'Kanzlei Weber <post@weber.example>';
    const m1 = await add(makeEml({ subject: 'Akte 17/2026', body: 'Anbei die Unterlagen.', from, messageId: '<w-1@weber.example>', attachment: { name: 'unterlagen.txt', content: 'Schriftsatz' } }), 'w1.eml');
    await settle();
    const att = (await ctx.db.selectFrom('edge').select('src').where('dst', '=', m1).where('kind', '=', 'attachment_of').executeTakeFirstOrThrow()).src;
    const m2 = await add(makeEml({ subject: 'AW: Akte 17/2026', body: 'Danke.', from: 'Alex <alex@example.org>', messageId: '<w-2@example.org>', headers: { 'In-Reply-To': '<w-1@weber.example>' } }), 'w2.eml');
    expect(await caseOf(att)).toBeTruthy();
    expect((await api().request(`/api/nodes/${att}/security`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'quarantine' }) })).status).toBe(200);
    expect([await caseOf(att), await caseOf(m1), await caseOf(m2)]).toEqual([undefined, undefined, undefined]);
  });

  it('the startup backfill runs once per tenant', async () => {
    const { backfillCases } = await import('../src/services/cases.js');
    await backfillCases(ctx);
    const t = await ctx.db.selectFrom('tenant').select('settings').where('id', '=', actor.tenantId).executeTakeFirstOrThrow();
    expect((t.settings as { casesBackfilled?: boolean }).casesBackfilled).toBe(true);
    // With the flag set, a second start does not touch the tenant: a case-less pair stays case-less.
    const a = await add('Kaufvertrag Fahrrad', 'fahrrad.txt');
    const b = await add('Rechnung Fahrradhändler', 'fahrrad-rechnung.txt');
    await ctx.db.insertInto('edge').values({ id: crypto.randomUUID(), tenant_id: actor.tenantId, src: a, dst: b, kind: 'related', origin: 'user', confidence: 1, review: 'confirmed' }).execute();
    await backfillCases(ctx);
    expect(await caseOf(a)).toBeUndefined();
  });

  it('a drop can be undone: only a link or membership the user just created is deleted', async () => {
    const json = { 'content-type': 'application/json' };
    const a = await add('Gartenplan Frühjahr: Beete, Hochbeet, Kompost', 'garten-plan.txt');
    const b = await add('Rechnung Baumarkt: Hochbeet Lärche 120 x 80 cm', 'garten-rechnung.txt');
    const first = (await (await api().request('/api/edges', { method: 'POST', headers: json, body: JSON.stringify({ src: a, dst: b, kind: 'related' }) })).json()) as { id: string; created: boolean };
    expect(first.created).toBe(true);
    // The same link again confirms what is there: nothing new to undo.
    const again = (await (await api().request('/api/edges', { method: 'POST', headers: json, body: JSON.stringify({ src: a, dst: b, kind: 'related' }) })).json()) as { id: string; created: boolean };
    expect(again).toEqual({ id: first.id, created: false });
    expect((await api().request(`/api/edges/${first.id}`, { method: 'DELETE' })).status).toBe(200);
    expect(await ctx.db.selectFrom('edge').select('id').where('id', '=', first.id).executeTakeFirst()).toBeUndefined();
    expect((await api().request(`/api/edges/${first.id}`, { method: 'DELETE' })).status).toBe(404);

    // Machine edges and rejections are never deleted this way.
    const machine = crypto.randomUUID();
    const rejected = crypto.randomUUID();
    await ctx.db
      .insertInto('edge')
      .values([
        { id: machine, tenant_id: actor.tenantId, src: b, dst: a, kind: 'related', origin: 'heuristic', confidence: 0.6, review: 'unreviewed' },
        { id: rejected, tenant_id: actor.tenantId, src: a, dst: b, kind: 'mentions', origin: 'user', confidence: 1, review: 'rejected' },
      ])
      .execute();
    expect((await api().request(`/api/edges/${machine}`, { method: 'DELETE' })).status).toBe(404);
    expect((await api().request(`/api/edges/${rejected}`, { method: 'DELETE' })).status).toBe(404);

    // Adding to a case answers the membership edge; deleting it takes the node out again.
    const caseId = (await createCaseVia('Garten 2026')).id;
    const put = (await (await api().request(`/api/cases/${caseId}/members/${a}`, { method: 'PUT' })).json()) as { ok: boolean; edgeId: string; created: boolean };
    expect(put.created).toBe(true);
    const inCase = async () => !!(await ctx.db.selectFrom('edge').select('id').where('src', '=', a).where('dst', '=', caseId).where('kind', '=', 'in_case').executeTakeFirst());
    expect(await inCase()).toBe(true);
    expect((await getCase(ctx, actor, caseId))!.members).toBe(1);
    expect((await api().request(`/api/edges/${put.edgeId}`, { method: 'DELETE' })).status).toBe(200);
    expect(await inCase()).toBe(false);
    expect((await getCase(ctx, actor, caseId))!.members).toBe(0);
  });
});
