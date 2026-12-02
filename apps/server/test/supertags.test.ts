import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ingest } from '../src/services/ingest.js';
import { search } from '../src/services/search.js';
import { suggest } from '../src/services/search.js';
import { listSupertags, nodeSupertags, supertagInstances } from '../src/services/supertags.js';
import { setupTestApp } from './helpers.js';

const MCP_TOKEN = 'test-token-0123456789abcdef';
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;

const req = async (method: string, path: string, body?: unknown) => {
  const res = await api.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: (await res.json()) as any };
};
const mcp = async (name: string, args: Record<string, unknown>) => {
  const res = await api.request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${MCP_TOKEN}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const r = (await res.json()) as { result: { content: Array<{ text: string }>; isError?: boolean } };
  const t = r.result.content[0]!.text;
  return { isError: !!r.result.isError, value: (() => { try { return JSON.parse(t); } catch { return t; } })() };
};

async function doc(name: string, lines: string[]) {
  const d = await ingest(ctx, actor, { bytes: new TextEncoder().encode(lines.join('\n')), filename: name, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, d.nodeId);
  return d.nodeId;
}

const invoiceLines = (who: string, amount: string, iban = 'DE02120300000000202051') => [
  `${who} GmbH`, 'Rechnung', 'Rechnungsnummer: R-2026-001', `Gesamtbetrag ${amount} €`, 'Bitte zu zahlen bis 20.12.2026', `IBAN ${iban}`,
];

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('supertags', { MCP_TOKEN }));
  api = createApi(ctx, actor);
});
afterAll(async () => close?.());

describe('supertag definitions', () => {
  it('seeds built-ins with inheritance; names are localised; only users define new ones', async () => {
    const de = await listSupertags(ctx, actor, 'de');
    expect(de.map((d) => d.key)).toEqual(expect.arrayContaining(['invoice', 'contract', 'policy', 'person', 'org', 'event', 'task', 'case', 'project', 'car', 'home']));
    const policy = de.find((d) => d.key === 'policy')!;
    expect(policy.parentId).toBe(de.find((d) => d.key === 'contract')!.id);
    expect(policy.allFields.map((f) => f.key)).toEqual(expect.arrayContaining(['contract_no', 'cancel_by', 'insurer', 'premium']));
    expect((await listSupertags(ctx, actor, 'en')).find((d) => d.key === 'invoice')!.name).toBe('Invoice');

    const car = de.find((d) => d.key === 'car')!;
    const created = await req('POST', '/api/supertags', {
      name: 'E-Auto',
      parentId: car.id,
      fields: [{ key: 'range_km', label: 'Reichweite', type: 'number' }, { key: 'wallbox', label: 'Wallbox', type: 'checkbox' }],
    });
    expect(created.status).toBe(201);
    const ev = await req('GET', `/api/supertags/${created.body.id}`);
    expect(ev.body).toMatchObject({ key: 'e_auto', builtin: false });
    expect(ev.body.allFields.map((f: { key: string }) => f.key)).toEqual(['license_plate', 'model', 'first_registration', 'inspection_due', 'insurer', 'range_km', 'wallbox']);

    // a key is one typed column everywhere; cycles are refused
    expect((await req('POST', '/api/supertags', { name: 'Kaputt', fields: [{ key: 'amount_gross', label: 'Betrag', type: 'date' }] })).status).toBe(400);
    expect((await req('PATCH', `/api/supertags/${car.id}`, { parentId: created.body.id })).body.error).toMatch(/cycle/);

    // built-ins: editable and hideable, never deletable
    expect((await req('DELETE', `/api/supertags/${car.id}`)).status).toBe(400);
    expect((await req('PATCH', `/api/supertags/${de.find((d) => d.key === 'home')!.id}`, { hidden: true, name: 'Mietwohnung' })).status).toBe(200);
    const after = await req('GET', '/api/supertags');
    expect(after.body.some((d: { key: string }) => d.key === 'home')).toBe(false);
    expect((await req('GET', '/api/supertags?hidden=1')).body.find((d: { key: string }) => d.key === 'home').name).toBe('Mietwohnung');
  });
});

describe('applying supertags', () => {
  it('the pipeline suggests the doc_type supertag unreviewed; existing facts are its fields at once', async () => {
    const id = await doc('strom.txt', invoiceLines('Stadtwerke Musterstadt', '84,00'));
    const tags = (await nodeSupertags(ctx, actor, id, 'de'))!;
    const inv = tags.find((t) => t.key === 'invoice')!;
    expect(inv.edge).toMatchObject({ origin: 'heuristic', review: 'unreviewed' });
    const values = Object.fromEntries(inv.fields.map((f) => [f.key, f.value?.value]));
    expect(values).toMatchObject({ amount_gross: 84, due_date: '2026-12-20', iban: 'DE02120300000000202051', invoice_no: 'R-2026-001' });
    // it shows up in the review queue like every machine edge
    const review = await req('GET', '/api/review');
    expect(review.body.edges.some((e: { kind: string; src_id: string }) => e.kind === 'has_supertag' && e.src_id === id)).toBe(true);
  });

  it('a removed supertag stays rejected and is not suggested again; the user can apply several', async () => {
    const id = await doc('wasser.txt', invoiceLines('Wasserwerke', '42,00'));
    const all = await listSupertags(ctx, actor, 'de');
    const invoice = all.find((d) => d.key === 'invoice')!;
    const project = all.find((d) => d.key === 'project')!;
    expect((await req('DELETE', `/api/nodes/${id}/supertags/${invoice.id}`)).status).toBe(200);
    expect((await req('PUT', `/api/nodes/${id}/supertags/${project.id}`)).body.status).toBe('applied');
    await runPipeline(ctx, actor.tenantId, id, true);
    const keys = (await req('GET', `/api/nodes/${id}/supertags`)).body.map((t: { key: string }) => t.key);
    expect(keys).toEqual(['project']);
    const edge = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select('review').where('src', '=', id).where('dst', '=', invoice.id).executeTakeFirstOrThrow());
    expect(edge.review).toBe('rejected');
    // explicitly re-applying by the user is allowed (a new decision)
    expect((await req('PUT', `/api/nodes/${id}/supertags/${invoice.id}`)).body.status).toBe('applied');
    expect((await req('GET', `/api/nodes/${id}/supertags`)).body.map((t: { key: string }) => t.key).sort()).toEqual(['invoice', 'project']);
  });

  it('node-type supertags are intrinsic and cannot be removed', async () => {
    const person = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('type', '=', 'person').executeTakeFirst());
    const id =
      person?.id ??
      (await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
        const { newId } = await import('../src/db/db.js');
        const nid = newId();
        await tx.insertInto('node').values({ id: nid, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId, type: 'person', title: 'Anna Berg', source: 'user', status: 'ready', props: '{}' }).execute();
        return nid;
      }));
    const tags = (await nodeSupertags(ctx, actor, id, 'de'))!;
    expect(tags.find((t) => t.key === 'person')).toMatchObject({ intrinsic: true, edge: null });
    const personDef = (await listSupertags(ctx, actor, 'de')).find((d) => d.key === 'person')!;
    expect((await req('DELETE', `/api/nodes/${id}/supertags/${personDef.id}`)).status).toBe(400);
  });
});

describe('supertag fields', () => {
  it('a user edit survives a pipeline re-run; clearing rejects the machine value for good', async () => {
    const id = await doc('gas.txt', invoiceLines('Gaswerk', '99,00'));
    expect((await req('PUT', `/api/nodes/${id}/fields/amount_gross`, { value: '101,50' })).body.status).toBe('set');
    expect((await req('PUT', `/api/nodes/${id}/fields/due_date`, { value: 'kein Datum' })).status).toBe(400);
    expect((await req('PUT', `/api/nodes/${id}/fields/range_km`, { value: 3 })).status).toBe(400); // not a field of #Rechnung
    expect((await req('DELETE', `/api/nodes/${id}/fields/iban`)).status).toBe(200);
    await runPipeline(ctx, actor.tenantId, id, true);
    const inv = (await nodeSupertags(ctx, actor, id, 'de'))!.find((t) => t.key === 'invoice')!;
    const v = Object.fromEntries(inv.fields.map((f) => [f.key, f.value]));
    expect(v.amount_gross).toMatchObject({ value: 101.5, origin: 'user', review: 'corrected' });
    expect(v.iban).toBeNull();
    const feedback = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('feedback').select('previous').where('target_id', '=', v.amount_gross!.fieldId).executeTakeFirstOrThrow());
    expect(Number((feedback.previous as { num: string }).num)).toBe(99);
  });

  it('ref fields link a node or keep a name; checkbox and select are typed', async () => {
    const id = await doc('notiz.txt', ['Projekt Gartenhaus', 'Baubeginn im Frühjahr']);
    const defs = await listSupertags(ctx, actor, 'de');
    const project = defs.find((d) => d.key === 'project')!;
    await req('PUT', `/api/nodes/${id}/supertags/${project.id}`);
    const org = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['id', 'title']).where('type', '=', 'org').executeTakeFirstOrThrow());
    expect((await req('PUT', `/api/nodes/${id}/fields/owner`, { value: { id: org.id } })).status).toBe(200);
    expect((await req('PUT', `/api/nodes/${id}/fields/status`, { value: 'aktiv' })).status).toBe(200);
    expect((await req('PUT', `/api/nodes/${id}/fields/status`, { value: 'unsinn' })).status).toBe(400);
    const p = (await nodeSupertags(ctx, actor, id, 'de'))!.find((t) => t.key === 'project')!;
    const v = Object.fromEntries(p.fields.map((f) => [f.key, f.value?.value]));
    expect(v).toMatchObject({ owner: { id: org.id, title: org.title, type: 'org' }, status: 'aktiv' });
  });
});

describe('instances', () => {
  it('lists instances incl. inheriting supertags, sorted and filtered on typed columns, paginated', async () => {
    const invoice = (await listSupertags(ctx, actor, 'de')).find((d) => d.key === 'invoice')!;
    const byAmount = (await supertagInstances(ctx, actor, invoice.id, { sort: 'amount_gross', dir: 'asc' }, 'de'))!;
    expect(byAmount.rows.map((r) => r.values.amount_gross?.value)).toEqual([42, 84, 101.5]);
    expect(byAmount.columns.map((c) => c.key)).toContain('due_date');
    const page = await req('GET', `/api/supertags/invoice/instances?sort=amount_gross&dir=desc&limit=1&offset=1`);
    expect(page.body).toMatchObject({ total: 3, offset: 1 });
    expect(page.body.rows.map((r: any) => r.values.amount_gross.value)).toEqual([84]);
    const gt = await req('GET', `/api/supertags/invoice/instances?filter=${encodeURIComponent(JSON.stringify([{ key: 'amount_gross', op: 'gt', value: 50 }]))}`);
    expect(gt.body.rows.map((r: any) => r.values.amount_gross.value).sort()).toEqual([101.5, 84]);
    const noIban = await req('GET', `/api/supertags/invoice/instances?filter=${encodeURIComponent(JSON.stringify([{ key: 'iban', op: 'empty' }]))}`);
    expect(noIban.body.rows.map((r: any) => r.node.title)).toHaveLength(1);
    expect((await req('GET', `/api/supertags/invoice/instances?sort=nope`)).status).toBe(400);

    // a #Versicherung instance is also a #Vertrag instance
    const id = await doc('kfz.txt', ['Allianz', 'Versicherungsschein', 'Versicherungsnummer: KFZ-778899', 'Versicherungsnehmer Max Muster', 'Deckung Vollkasko']);
    const policy = (await nodeSupertags(ctx, actor, id, 'de'))!.map((t) => t.key);
    expect(policy).toContain('policy');
    const contracts = await req('GET', `/api/supertags/contract/instances`);
    expect(contracts.body.rows.find((r: any) => r.node.id === id).values.policy_no).toBeUndefined(); // columns are the contract's
    expect(contracts.body.rows.some((r: any) => r.node.id === id)).toBe(true);
  });

  it('search filters by supertag and the typeahead finds supertags', async () => {
    const hits = await search(ctx, actor, { q: 'Rechnung', supertag: 'invoice' });
    expect(hits.hits.length).toBeGreaterThan(0);
    expect(hits.hits.every((h) => h.node.type === 'document')).toBe(true);
    expect((await search(ctx, actor, { q: 'Rechnung', supertag: 'car' })).hits).toHaveLength(0);
    expect((await suggest(ctx, actor, 'Rechn')).some((s) => s.type === 'supertag')).toBe(true);
  });
});

describe('MCP supertag tools', () => {
  it('lists supertags and instances; agent writes are unreviewed proposals that respect rejections', async () => {
    const list = await mcp('list_supertags', {});
    expect(list.value.find((d: { key: string }) => d.key === 'invoice').fields.map((f: { key: string }) => f.key)).toContain('amount_gross');
    const inst = await mcp('supertag_instances', { supertag: 'invoice', sort: 'amount_gross', dir: 'desc', limit: 1 });
    expect(inst.value).toMatchObject({ total: 3, rows: [{ amount_gross: 101.5 }] });

    const id = await doc('memo.txt', ['Notiz zum neuen Wagen', 'Kennzeichen M-ZT 2026']);
    expect((await mcp('apply_supertag', { id, supertag: 'car', reason: 'mentions a licence plate' })).value).toBe('proposed');
    expect((await mcp('set_field', { id, key: 'license_plate', value: 'M-ZT 2026' })).value).toBe('proposed');
    expect((await mcp('set_field', { id, key: 'first_registration', value: 'gestern' })).isError).toBe(true);
    const car = (await nodeSupertags(ctx, actor, id, 'de'))!.find((t) => t.key === 'car')!;
    expect(car.edge).toMatchObject({ origin: 'agent', review: 'unreviewed' });
    expect(car.fields.find((f) => f.key === 'license_plate')!.value).toMatchObject({ origin: 'agent', review: 'unreviewed' });
    // an agent proposal survives a pipeline re-run
    await runPipeline(ctx, actor.tenantId, id, true);
    expect((await nodeSupertags(ctx, actor, id, 'de'))!.some((t) => t.key === 'car')).toBe(true);
    // the user removes it; the agent cannot bring it back
    await req('DELETE', `/api/nodes/${id}/supertags/${car.id}`);
    expect((await mcp('apply_supertag', { id, supertag: 'car' })).value).toBe('rejected_before');
    // agents never overwrite the user's value
    const gas = (await supertagInstances(ctx, actor, 'invoice', { sort: 'amount_gross', dir: 'desc', limit: 1 }, 'de'))!.rows[0]!;
    expect((await mcp('set_field', { id: gas.node.id, key: 'amount_gross', value: 5 })).value).toBe('proposed');
    const after = (await nodeSupertags(ctx, actor, gas.node.id, 'de'))!.find((t) => t.key === 'invoice')!;
    expect(after.fields.find((f) => f.key === 'amount_gross')!.value!.value).toBe(101.5);
  });
});

describe('tenant isolation', () => {
  it("another tenant sees its own built-ins only, never this tenant's supertags or instances", async () => {
    const other = await createTenant(ctx.db, 'Other');
    const mine = await listSupertags(ctx, actor, 'de');
    const theirs = await listSupertags(ctx, other, 'de');
    expect(theirs.some((d) => d.key === 'e_auto')).toBe(false);
    expect(theirs.some((t) => mine.some((m) => m.id === t.id))).toBe(false);
    expect(theirs.find((d) => d.key === 'invoice')!.count).toBe(0);
    expect(await supertagInstances(ctx, other, mine.find((d) => d.key === 'invoice')!.id, {}, 'de')).toBeUndefined();
    expect(await nodeSupertags(ctx, other, (await supertagInstances(ctx, actor, 'invoice', {}, 'de'))!.rows[0]!.node.id, 'de')).toBeUndefined();
  });
});
