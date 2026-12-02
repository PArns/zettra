import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { json, newId, withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ingest } from '../src/services/ingest.js';
import { setupTestApp } from './helpers.js';

/** The editor's richer blocks: embedded cards, date chips on to-dos, the open-tasks block. */
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('editorblocks'));
  api = createApi(ctx, actor);
});
afterAll(async () => close?.());

const text = (t: string) => ({ type: 'text', text: t });
const para = (...content: unknown[]) => ({ type: 'paragraph', content });
const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const embed = (id: string) => ({ type: 'embed', attrs: { id } });
const todo = (checked: boolean, ...content: unknown[]) => ({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked }, content: [para(...content)] }] });
const req = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
  api.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const put = (id: string, d: unknown, version: number) => req(`/api/nodes/${id}/page`, 'PUT', { doc: d }, { 'if-match': `"${version}"` });

async function newNote(title: string, d?: unknown): Promise<string> {
  const r = await req('/api/notes', 'POST', { title, ...(d ? { doc: d } : {}) });
  return ((await r.json()) as { nodeId: string }).nodeId;
}
async function upload(body: string, filename: string) {
  const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(body), filename, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}
const edges = (src: string, kind = 'mentions') =>
  withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select(['dst', 'origin', 'review', 'evidence']).where('src', '=', src).where('kind', '=', kind).execute());
type Task = { id: string; title: string; due: string | null; docId: string | null };
const tasks = async (q = '') => (await (await req(`/api/tasks${q}`)).json()) as Task[];

describe('editor blocks', () => {
  it('a card shows the typed facts of the embedded node; unknown and foreign ids are 404', async () => {
    const id = await upload('Stadtwerke Musterstadt\nRechnung Nr. 4711\nBitte zahlen Sie bis 15.12.2026.', 'rechnung.txt');
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.insertInto('node_field').values({ id: newId(), tenant_id: actor.tenantId, node_id: id, key: 'amount_gross', value_num: '84.00', origin: 'user', review: 'confirmed', evidence: json([]) }).execute(),
    );
    const r = await req(`/api/nodes/${id}/card`);
    expect(r.status).toBe(200);
    const card = (await r.json()) as { id: string; title: string | null; excerpt: string; meta: { amount: number } };
    expect(card).toMatchObject({ id, meta: { amount: 84 } });
    expect(card.excerpt).toContain('Rechnung Nr. 4711');
    expect((await req('/api/nodes/00000000-0000-7000-8000-000000000000/card')).status).toBe(404);

    const other = await createTenant(ctx.db, 'Other');
    const r2 = await createApi(ctx, other).request('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Geheim' }) });
    const { nodeId } = (await r2.json()) as { nodeId: string };
    expect((await req(`/api/nodes/${nodeId}/card`)).status).toBe(404);
  });

  it('an embed links the note to the node; removing it takes back only what the page added', async () => {
    const pdf = await upload('Mietvertrag Wohnung', 'mietvertrag.txt');
    const mail = await upload('Betreff: Nebenkosten', 'nebenkosten.txt');
    const id = await newNote('Wohnung', doc(embed(pdf), embed(mail)));
    expect((await edges(id)).map((e) => [e.dst, e.origin, e.review]).sort()).toEqual([pdf, mail].sort().map((d) => [d, 'user', 'confirmed']));

    // The user had linked the mail by hand before (own evidence): removing the card keeps that link.
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.updateTable('edge').set({ evidence: json([{ reason: 'von Hand verknüpft' }, { source: 'page', reason: 'Auf der Seite erwähnt' }]) }).where('src', '=', id).where('dst', '=', mail).execute(),
    );
    expect((await put(id, doc(para(text('leer'))), 1)).status).toBe(200);
    const left = await edges(id);
    expect(left).toEqual([{ dst: mail, origin: 'user', review: 'confirmed', evidence: [{ reason: 'von Hand verknüpft' }] }]);

    // Embedding it again re-adds the page marker without losing the hand-made reason.
    await put(id, doc(embed(mail)), 2);
    expect((await edges(id))[0]!.evidence).toEqual([{ reason: 'von Hand verknüpft' }, { source: 'page', reason: 'Auf der Seite erwähnt' }]);
  });

  it("a to-do's date chip is its due date; moving the chip moves it, the task stays the same", async () => {
    const id = await newNote('Planung', doc(todo(false, text('Angebot schicken '), { type: 'date', attrs: { date: '2026-12-04' } })));
    let mine = (await tasks()).filter((t) => t.docId === id);
    expect(mine.map((t) => [t.title, t.due])).toEqual([['Angebot schicken', '2026-12-04']]);
    const taskId = mine[0]!.id;
    await put(id, doc(todo(false, text('Angebot schicken '), { type: 'date', attrs: { date: '2026-12-11' } })), 1);
    mine = (await tasks()).filter((t) => t.docId === id);
    expect(mine.map((t) => [t.id, t.due])).toEqual([[taskId, '2026-12-11']]);
    // A date set elsewhere (dashboard) stays until the chip itself changes.
    await req(`/api/tasks/${taskId}`, 'PATCH', { due: '2026-12-20' });
    await put(id, doc(para(text('Vorher')), todo(false, text('Angebot schicken '), { type: 'date', attrs: { date: '2026-12-11' } })), 2);
    expect((await tasks()).find((t) => t.id === taskId)!.due).toBe('2026-12-20');
  });

  it('an @-mentioned person on a to-do is its confirmed assignee', async () => {
    const anna = newId();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.insertInto('node').values({ id: anna, tenant_id: actor.tenantId, space_id: actor.spaceId, type: 'person', title: 'Anna Berg', source: 'user', status: 'ready', props: json({}) }).execute(),
    );
    const id = await newNote('Team', doc(todo(false, text('Folien bauen '), { type: 'mention', attrs: { id: anna, label: 'Anna Berg' } })));
    const task = (await tasks()).find((t) => t.docId === id)!;
    expect(task.title).toBe('Folien bauen Anna Berg');
    expect((await edges(task.id, 'assigned_to')).map((e) => [e.dst, e.origin, e.review])).toEqual([[anna, 'user', 'confirmed']]);
  });

  it('open tasks for a note, and for what it links to', async () => {
    const doc1 = await upload('Kfz-Versicherung Beitrag', 'kfz.txt');
    await req('/api/tasks', 'POST', { title: 'Beitrag prüfen', forNode: doc1 });
    const id = await newNote('Auto', doc(embed(doc1), todo(false, text('Reifen wechseln'))));
    expect((await tasks(`?for=${id}&scope=note`)).map((t) => t.title)).toEqual(['Reifen wechseln']);
    expect((await tasks(`?for=${id}&scope=linked`)).map((t) => t.title).sort()).toEqual(['Beitrag prüfen', 'Reifen wechseln']);
    expect((await req('/api/tasks?for=nope')).status).toBe(400);
  });

  it('a quick note with rich text: mentions become links, to-dos tasks; the same text again is the same note', async () => {
    const anna = newId();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.insertInto('node').values({ id: anna, tenant_id: actor.tenantId, space_id: actor.spaceId, type: 'person', title: 'Anna Kern', source: 'user', status: 'ready', props: json({}) }).execute(),
    );
    const rich = doc(para(text('Mit '), { type: 'mention', attrs: { id: anna, label: 'Anna Kern' } }, text(' sprechen')), todo(false, text('Stand buchen '), { type: 'date', attrs: { date: '2026-12-09' } }));
    const body = { text: 'Mit @Anna Kern sprechen\n- [ ] Stand buchen 2026-12-09', doc: rich };
    const r = await req('/api/inbox/note', 'POST', body);
    expect(r.status).toBe(201);
    const { nodeId, duplicate } = (await r.json()) as { nodeId: string; duplicate: boolean };
    expect(duplicate).toBe(false);
    expect((await edges(nodeId)).map((e) => [e.dst, e.origin, e.review])).toEqual([[anna, 'user', 'confirmed']]);
    expect((await tasks()).filter((t) => t.docId === nodeId).map((t) => [t.title, t.due])).toEqual([['Stand buchen', '2026-12-09']]);
    const page = (await (await req(`/api/nodes/${nodeId}/page`)).json()) as { version: number; doc: unknown };
    expect(page).toMatchObject({ version: 1, doc: rich });

    // Same text again (even with other rich content): the existing note, its page untouched.
    const again = await req('/api/inbox/note', 'POST', { ...body, doc: doc(para(text('anders'))) });
    expect(await again.json()).toMatchObject({ nodeId, duplicate: true });
    expect(((await (await req(`/api/nodes/${nodeId}/page`)).json()) as { version: number }).version).toBe(1);
    // Plain text only still works as before.
    expect((await req('/api/inbox/note', 'POST', { text: 'Nur Text, kein Editor' })).status).toBe(201);
  });
});
