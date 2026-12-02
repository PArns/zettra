import { randomUUID } from 'node:crypto';
import { parseFolderPath } from '@zettra/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { asSystem, withTenant } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ask } from '../src/services/ask.js';
import { ingest } from '../src/services/ingest.js';
import { reviewEdge } from '../src/services/nodes.js';
import { search } from '../src/services/search.js';
import { changeMembers, folderView, scanTag, tagPage } from '../src/services/tags.js';
import { seedTopics } from '../src/bootstrap.js';
import { tagNode as modelTag } from '../src/pipeline/apply.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;

const req = async (method: string, path: string, body?: unknown) => {
  const res = await api.request(path, { method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: (await res.json()) as any };
};

/** A document with a fixed date and amount (typed columns), run through the pipeline. */
async function doc(name: string, lines: string[], date: string) {
  const d = await ingest(ctx, actor, { bytes: new TextEncoder().encode(lines.join('\n')), filename: name, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, d.nodeId);
  await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ occurred_at: date, props: JSON.stringify({ dateSource: 'user' }) as never }).where('id', '=', d.nodeId).execute());
  return d.nodeId;
}
const tag = async (nodeId: string, name: string) => (await req('POST', `/api/nodes/${nodeId}/tags`, { name })).body.tagId as string;
const ids = (v: { items: Array<{ id: string }> }) => v.items.map((i) => i.id).sort();
const edgeTo = (src: string, dst: string) =>
  withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select(['id', 'review', 'origin']).where('src', '=', src).where('dst', '=', dst).executeTakeFirst());

let weber25 = '';
let labor25 = '';
let weber24 = '';
let telekom25 = '';
let arzt = '';

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('tags'));
  api = createApi(ctx, actor);
  weber25 = await doc('weber-2025.txt', ['Dr. Weber Zahnarztpraxis', 'Rechnung', 'Privatliquidation', 'Gesamtbetrag 120,00 €'], '2025-03-10');
  labor25 = await doc('labor-2025.txt', ['Labor Nord', 'Rechnung Blutbild', 'Gesamtbetrag 80,50 €'], '2025-06-01');
  weber24 = await doc('weber-2024.txt', ['Dr. Weber Zahnarztpraxis', 'Rechnung', 'Gesamtbetrag 99,00 €'], '2024-11-02');
  telekom25 = await doc('telekom-2025.txt', ['Telekom Deutschland GmbH', 'Rechnung Mobilfunk', 'Gesamtbetrag 39,99 €'], '2025-02-01');
  arzt = await tag(weber25, 'Arztrechnung');
  await tag(labor25, 'Arztrechnung');
  await tag(weber24, 'Arztrechnung');
});
afterAll(async () => close?.());

describe('the shared tag filter', () => {
  it('tag AND year: both folder orders give the same set, with an SQL sum', async () => {
    const a = await folderView(ctx, actor, parseFolderPath(['arztrechnung', '2025']));
    const b = await folderView(ctx, actor, parseFolderPath(['2025', 'Arztrechnungen']));
    expect(ids(a)).toEqual([weber25, labor25].sort());
    expect(ids(b)).toEqual(ids(a));
    expect(a.totals).toEqual({ count: 2, sums: [{ currency: 'EUR', amount: 200.5 }], withAmount: 2 });
    // The path shows names; a year folder is not offered again, a tag folder is.
    expect(a.path.map((p) => p.title)).toEqual(['arztrechnung', '2025']);
    expect(a.years).toEqual([]);
  });

  it('root lists tags and years with counts; a level hides facets that do not narrow', async () => {
    const root = await folderView(ctx, actor, []);
    expect(root.tags.find((t) => t.id === arzt)?.count).toBe(3);
    expect(root.years.map((y) => y.year)).toEqual(expect.arrayContaining([2025, 2024]));
    const lvl = await folderView(ctx, actor, parseFolderPath(['arztrechnung']));
    expect(lvl.years).toEqual([{ year: 2025, count: 2 }, { year: 2024, count: 1 }]);
    // Every member is an invoice: the type does not narrow, so it is not offered.
    expect(lvl.types.find((t) => t.key === 'invoice')).toBeUndefined();
  });

  it('search reads #tags, bare tag words and years into the same filter, with the sum', async () => {
    const r = await search(ctx, actor, { q: '#Arztrechnung 2025' });
    expect(r.hits.map((h) => h.node.id).sort()).toEqual([weber25, labor25].sort());
    expect(r.totals).toMatchObject({ count: 2, sums: [{ currency: 'EUR', amount: 200.5 }] });
    const bare = await search(ctx, actor, { q: 'Arztrechnungen 2025' });
    expect(bare.hits.map((h) => h.node.id).sort()).toEqual([weber25, labor25].sort());
    expect(bare.filters?.tags[0]).toMatchObject({ name: 'arztrechnung', bare: true });
    // The user turned the chip into text: no tag filter, the word is searched (and finds nothing here).
    const literal = await search(ctx, actor, { q: 'Arztrechnungen 2025', literal: ['arztrechnung'] });
    expect(literal.filters?.tags ?? []).toEqual([]);
    // Type word + year without a tag.
    const telekom = await search(ctx, actor, { q: 'Rechnungen Telekom 2025' });
    expect(telekom.hits.map((h) => h.node.id)).toContain(telekom25);
    expect(telekom.hits.map((h) => h.node.id)).not.toContain(weber24);
  });

  it('Ask sums a tag and year in SQL', async () => {
    const r = await ask(ctx, actor, 'Was habe ich 2025 für Arztrechnungen ausgegeben?');
    expect(r.mode).toBe('facts');
    expect(r.answer).toContain('200,50');
  });

  it('a parent includes its descendants; cycles are refused', async () => {
    const parent = await tag(telekom25, 'Gesundheitskosten');
    // Gesundheitskosten › Arztrechnung
    expect((await req('PATCH', `/api/tags/${arzt}`, { parentId: parent })).status).toBe(200);
    const v = await folderView(ctx, actor, parseFolderPath(['gesundheitskosten', '2025']));
    expect(ids(v)).toEqual([weber25, labor25, telekom25].sort());
    // Under the parent, the child is a subfolder first.
    const lvl = await folderView(ctx, actor, parseFolderPath(['gesundheitskosten']));
    expect(lvl.tags[0]).toMatchObject({ id: arzt, child: true });
    expect((await req('PATCH', `/api/tags/${parent}`, { parentId: arzt })).status).toBe(400);
    expect((await req('PATCH', `/api/tags/${arzt}`, { parentId: arzt })).status).toBe(400);
    expect((await req('PATCH', `/api/tags/${arzt}`, { parentId: null })).status).toBe(200);
  });

  it('counts respect personal visibility (RLS)', async () => {
    const secret = await doc('privat.txt', ['Dr. Geheim', 'Rechnung', 'Gesamtbetrag 1000,00 €'], '2025-04-04');
    await tag(secret, 'Arztrechnung');
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ visibility: 'personal', owner_id: actor.userId }).where('id', '=', secret).execute());
    const mine = await folderView(ctx, actor, parseFolderPath(['arztrechnung', '2025']));
    expect(mine.totals).toMatchObject({ count: 3, sums: [{ currency: 'EUR', amount: 1200.5 }] });
    const other: Actor = { ...actor, userId: randomUUID() };
    const theirs = await folderView(ctx, other, parseFolderPath(['arztrechnung', '2025']));
    expect(theirs.totals).toMatchObject({ count: 2, sums: [{ currency: 'EUR', amount: 200.5 }] });
    expect(ids(theirs)).not.toContain(secret);
    expect((await folderView(ctx, other, [])).tags.find((t) => t.id === arzt)?.count).toBe(3);
    const s = await search(ctx, other, { q: '#arztrechnung 2025' });
    expect(s.totals?.count).toBe(2);
  });
});

describe('the description guides suggestions', () => {
  it('a scan suggests unreviewed members; a rejection is never suggested again', async () => {
    const zahn = await doc('zahn.txt', ['Zahnärzte am Markt', 'Privatliquidation nach GOZ', 'Gesamtbetrag 55,00 €'], '2025-09-09');
    const lab = await doc('lab.txt', ['Laborpraxis Süd', 'Privatliquidation Laborleistungen', 'Gesamtbetrag 12,00 €'], '2025-09-10');
    const strom = await doc('strom.txt', ['Stadtwerke', 'Stromrechnung', 'Gesamtbetrag 70,00 €'], '2025-09-11');
    expect((await req('PATCH', `/api/tags/${arzt}`, { description: 'Rechnungen von Ärzten, Zahnärzten, Laboren, Apotheken mit Privatliquidation' })).status).toBe(200);
    const r = await scanTag(ctx, actor, arzt);
    expect(r.suggested).toBeGreaterThanOrEqual(2);
    expect(await edgeTo(zahn, arzt)).toMatchObject({ review: 'unreviewed', origin: 'heuristic' });
    expect(await edgeTo(strom, arzt)).toBeUndefined();
    // Same description: the step is idempotent.
    expect((await scanTag(ctx, actor, arzt)).skipped).toBe('already scanned');
    const page = await req('GET', `/api/tags/${arzt}`);
    expect(page.body.suggestions.map((s: { src: string }) => s.src)).toEqual(expect.arrayContaining([zahn, lab]));

    await reviewEdge(ctx, actor, (await edgeTo(lab, arzt))!.id, 'rejected');
    await req('PATCH', `/api/tags/${arzt}`, { description: 'Rechnungen von Ärzten, Zahnärzten, Laboren und Apotheken (Privatliquidation)' });
    await scanTag(ctx, actor, arzt);
    expect(await edgeTo(lab, arzt)).toMatchObject({ review: 'rejected' });
    // The pipeline (no model) sees the description too, and also keeps the rejection.
    await runPipeline(ctx, actor.tenantId, lab, true);
    expect(await edgeTo(lab, arzt)).toMatchObject({ review: 'rejected' });
  });

  it("the pipeline suggests a described tag for new entries, and a user's removal survives a re-run", async () => {
    const neu = await doc('neu.txt', ['Zahnärzte Nord', 'Privatliquidation', 'Gesamtbetrag 33,00 €'], '2025-10-01');
    expect(await edgeTo(neu, arzt)).toMatchObject({ review: 'unreviewed', origin: 'heuristic' });
    // Re-runs keep the scan's suggestions too.
    const zahn = (await search(ctx, actor, { q: 'Zahnärzte am Markt' })).hits[0]!.node.id;
    await runPipeline(ctx, actor.tenantId, zahn, true);
    expect(await edgeTo(zahn, arzt)).toBeDefined();

    expect(await changeMembers(ctx, actor, arzt, { remove: [neu] })).toEqual({ added: 0, removed: 1 });
    await runPipeline(ctx, actor.tenantId, neu, true);
    expect(await edgeTo(neu, arzt)).toMatchObject({ review: 'rejected' });
    expect(ids(await folderView(ctx, actor, parseFolderPath([arzt])))).not.toContain(neu);
    // Adding it back is a new, explicit decision.
    expect(await changeMembers(ctx, actor, arzt, { add: [neu] })).toEqual({ added: 1, removed: 0 });
    expect(await edgeTo(neu, arzt)).toMatchObject({ review: 'confirmed', origin: 'user' });
  });
});

// ---- Review fixes (critic, PR #29) -----------------------------------------------------------------

/** A user-set fact (wins over machine values, as everywhere). */
async function fact(nodeId: string, key: string, v: { text?: string; num?: number; date?: string }) {
  await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
    tx
      .insertInto('node_field')
      .values({ id: randomUUID(), tenant_id: actor.tenantId, node_id: nodeId, key, value_text: v.text ?? null, value_num: v.num ?? null, value_date: v.date ?? null, value_node: null, value_bool: null, origin: 'user', confidence: 1, review: 'confirmed', extraction_id: null, evidence: JSON.stringify([]) as never })
      .execute(),
  );
}
const sumsOf = (t: { sums: Array<{ currency: string; amount: number }> }) => Object.fromEntries(t.sums.map((s) => [s.currency, s.amount]));

describe('review fixes', () => {
  it('a topic parent the user cleared stays cleared when topics are seeded again', async () => {
    const kfz = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['id', 'parent_id']).where('source_ref', '=', 'topic:versicherung-kfz').executeTakeFirstOrThrow());
    expect(kfz.parent_id).not.toBeNull();
    expect((await req('PATCH', `/api/tags/${kfz.id}`, { parentId: null })).status).toBe(200);
    await seedTopics(ctx.db, actor);
    const again = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('parent_id').where('id', '=', kfz.id).executeTakeFirstOrThrow());
    expect(again.parent_id).toBeNull();
  });

  it("a person's described tag never becomes shared because the model proposes its name elsewhere", async () => {
    const mine = randomUUID();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.insertInto('node').values({ id: mine, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId, visibility: 'personal', type: 'tag', title: 'therapie', summary: 'Meine Psychotherapie-Rechnungen', source: 'user', source_ref: 'tag:therapie', status: 'ready' }).execute(),
    );
    const used = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => modelTag(tx, actor, 'therapie', null));
    expect(used).not.toBe(mine);
    const rows = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['id', 'visibility', 'summary']).where('type', '=', 'tag').where('title', '=', 'therapie').execute());
    expect(rows.find((r) => r.id === mine)).toMatchObject({ visibility: 'personal', summary: 'Meine Psychotherapie-Rechnungen' });
    expect(rows.find((r) => r.id === used)).toMatchObject({ visibility: 'shared', summary: null });
  });

  it('a shared tag cannot go under a personal one; an invisible parent is neither shown nor kept as a level', async () => {
    const own = randomUUID();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.insertInto('node').values({ id: own, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId, visibility: 'personal', type: 'tag', title: 'privatordner', source: 'user', source_ref: 'tag:privatordner', status: 'ready' }).execute(),
    );
    expect((await req('PATCH', `/api/tags/${arzt}`, { parentId: own })).status).toBe(400);
    // Set behind the API's back (an older row): another person sees the tag top-level, without the parent id.
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ parent_id: own }).where('id', '=', arzt).execute());
    const other: Actor = { ...actor, userId: randomUUID() };
    const root = await folderView(ctx, other, []);
    expect(root.tags.find((t) => t.id === arzt)).toMatchObject({ parentId: null });
    expect((await tagPage(ctx, other, arzt, 'de'))!.parentId).toBeNull();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ parent_id: null }).where('id', '=', arzt).execute());
  });

  it("a period in search also finds deadlines; folders keep the entry's own date", async () => {
    const frist = await doc('frist.txt', ['Finanzamt Musterstadt', 'Bescheid', 'Einspruch möglich'], '2026-11-03');
    await fact(frist, 'response_deadline', { date: '2026-12-15' });
    const s = await search(ctx, actor, { q: 'Finanzamt Dezember 2026' });
    expect(s.hits.map((h) => h.node.id)).toContain(frist);
    expect(s.signals).toContain('date');
    expect(ids(await folderView(ctx, actor, parseFolderPath(['2026-12'])))).not.toContain(frist);
  });

  it('a period that found nothing is dropped: no chip, no sum', async () => {
    const r = await search(ctx, actor, { q: 'Zahnarztpraxis 2019' });
    expect(r.signals).toContain('date-relaxed');
    expect(r.filters).toBeUndefined();
    expect(r.totals).toBeUndefined();
  });

  it('sums count invoices once, per currency, and Ask gives the search sum', async () => {
    const t = 'summen';
    const inv = await doc('a.txt', ['Shop A', 'Rechnung', 'Gesamtbetrag 100,00 €'], '2027-02-01');
    const dun = await doc('b.txt', ['Shop A', 'Mahnung zur Rechnung', 'Gesamtbetrag 100,00 €'], '2027-03-01');
    const usd = await doc('c.txt', ['US Store', 'Invoice', 'Total 12.00'], '2027-02-02');
    const mail = await doc('d.txt', ['Ihre Rechnung als Anhang', 'Gesamtbetrag 50,00 €'], '2027-02-03');
    const att = await doc('e.txt', ['Shop B', 'Rechnung', 'Gesamtbetrag 50,00 €', 'Anhang'], '2027-02-03');
    const contract = await doc('f.txt', ['Vertrag', 'Monatlich 30,00 €'], '2027-02-04');
    const rows: Array<[string, number, string | null, string | null, string, string]> = [
      [inv, 100, 'R-1', 'Shop A', 'invoice', 'EUR'],
      [dun, 100, 'R-1', 'Shop A', 'invoice', 'EUR'],
      [usd, 12, 'U-9', 'US Store', 'invoice', 'USD'],
      [mail, 50, null, null, 'invoice', 'EUR'],
      [att, 50, 'B-7', 'Shop B', 'invoice', 'EUR'],
      [contract, 30, null, null, 'contract', 'EUR'],
    ];
    for (const [id, amount, no, issuer, type, cur] of rows) {
      await fact(id, 'amount_gross', { num: amount });
      await fact(id, 'doc_type', { text: type });
      await fact(id, 'currency', { text: cur });
      if (no) await fact(id, 'invoice_no', { text: no });
      if (issuer) await fact(id, 'issuer', { text: issuer });
      await tag(id, t);
    }
    await req('POST', '/api/edges', { src: att, dst: mail, kind: 'attachment_of' });
    const v = await folderView(ctx, actor, parseFolderPath([t, '2027']));
    expect(sumsOf(v.totals)).toEqual({ EUR: 150, USD: 12 });
    expect(v.totals.withAmount).toBe(3);
    const s = await search(ctx, actor, { q: 'Rechnungen 2027' });
    expect(s.filters?.types).toEqual(['invoice']);
    expect(sumsOf(s.totals!)).toEqual({ EUR: 150, USD: 12 });
    const a = await ask(ctx, actor, 'Wie viel habe ich 2027 für Rechnungen ausgegeben?');
    expect(a.answer).toContain('150,00');
    expect(a.answer).toContain('12,00');
  });

  it("a year is the person's local year; a bare document date keeps its date", async () => {
    const late = await doc('silvester.txt', ['Taxi Rechnung', 'Gesamtbetrag 20,00 €'], '2027-12-31T23:30:00Z'); // 00:30 on 1 Jan 2028 in Berlin
    const bare = await doc('bare.txt', ['Kiosk Beleg', 'Gesamtbetrag 3,00 €'], '2028-01-01T00:00:00Z');
    await tag(late, 'silvester');
    await tag(bare, 'silvester');
    expect(ids(await folderView(ctx, actor, parseFolderPath(['silvester', '2028'])))).toEqual([late, bare].sort());
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('app_user').set({ timezone: 'America/New_York' }).where('id', '=', actor.userId).execute());
    expect(ids(await folderView(ctx, actor, parseFolderPath(['silvester', '2027'])))).toEqual([late]);
    expect(ids(await folderView(ctx, actor, parseFolderPath(['silvester', '2028'])))).toEqual([bare]);
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('app_user').set({ timezone: null }).where('id', '=', actor.userId).execute());
  });

  it("a scan is per person; one person's scan stats are not another's", async () => {
    const other: Actor = { ...actor, userId: randomUUID() };
    expect((await tagPage(ctx, actor, arzt, 'de'))!.lastScan).not.toBeNull();
    expect((await tagPage(ctx, other, arzt, 'de'))!.lastScan).toBeNull();
  });

  it('a member through a sub-tag says so and is removed there, not here', async () => {
    const parent = await tag(weber24, 'heilkosten');
    expect((await req('PATCH', `/api/tags/${arzt}`, { parentId: parent })).status).toBe(200);
    const v = await folderView(ctx, actor, parseFolderPath([parent]), { tagId: parent });
    expect(v.items.find((i) => i.id === labor25)!.via).toMatchObject({ id: arzt });
    expect(v.items.find((i) => i.id === weber24)!.via).toBeNull();
    expect(await changeMembers(ctx, actor, parent, { remove: [labor25] })).toEqual({ added: 0, removed: 0 });
    await req('PATCH', `/api/tags/${arzt}`, { parentId: null });
  });

  it('a bare tag word with a year keeps the entries that merely mention it; #tag stays strict', async () => {
    const mention = await doc('erwaehnt.txt', ['Notiz zur Arztrechnung von Dr. Weber'], '2025-07-07');
    const r = await search(ctx, actor, { q: 'Arztrechnung 2025' });
    expect(r.hits.map((h) => h.node.id)).toEqual(expect.arrayContaining([weber25, labor25, mention]));
    expect((await search(ctx, actor, { q: '#Arztrechnung 2025' })).hits.map((h) => h.node.id)).not.toContain(mention);
    // A keyword the model coined is no bare filter: "telekom 2025" is a word and a year.
    expect((await search(ctx, actor, { q: 'telekom 2025' })).filters?.tags ?? []).toEqual([]);
  });
});
