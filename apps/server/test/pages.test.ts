import { createHash } from 'node:crypto';
import type { PageDoc } from '@zettra/core';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { HIDDEN_LABEL, keepStoredLabels, reindexMentioners, relabelRefs, titleChangedInTx } from '../src/services/pages.js';
import { updateTask } from '../src/services/assistant.js';
import { updateCase } from '../src/services/cases.js';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { newId, withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ask } from '../src/services/ask.js';
import { ingest } from '../src/services/ingest.js';
import { updateNode } from '../src/services/nodes.js';
import { search } from '../src/services/search.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('pages'));
  api = createApi(ctx, actor);
});
afterAll(async () => close?.());

const para = (...parts: Array<string | { id: string; label: string }>) => ({
  type: 'paragraph',
  content: parts.map((p) => (typeof p === 'string' ? { type: 'text', text: p } : { type: 'mention', attrs: p })),
});
const doc = (...blocks: unknown[]) => ({ type: 'doc', content: blocks });
const req = (path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) =>
  api.request(path, { method, headers: { 'content-type': 'application/json', ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
const put = (id: string, d: unknown, version: number) => req(`/api/nodes/${id}/page`, 'PUT', { doc: d }, { 'if-match': `"${version}"` });

async function newNote(title?: string, d?: unknown): Promise<string> {
  const r = await req('/api/notes', 'POST', { ...(title ? { title } : {}), ...(d ? { doc: d } : {}) });
  expect(r.status).toBe(201);
  return ((await r.json()) as { nodeId: string }).nodeId;
}
async function mentionEdges(id: string) {
  return withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
    tx.selectFrom('edge').select(['dst', 'origin', 'review']).where('src', '=', id).where('kind', '=', 'mentions').execute(),
  );
}
async function upload(text: string, filename: string, a = actor) {
  const r = await ingest(ctx, a, { bytes: new TextEncoder().encode(text), filename, source: 'upload' });
  await runPipeline(ctx, a.tenantId, r.nodeId);
  return r.nodeId;
}

describe('pages (§16j)', () => {
  it('saves and loads a note page; versions are optimistic (409 with the server version)', async () => {
    const id = await newNote('Umzugsplanung');
    const empty = (await (await req(`/api/nodes/${id}/page`)).json()) as { version: number; doc: unknown };
    expect(empty).toMatchObject({ version: 0, doc: null });

    const v1 = doc(para('Zählerstand Wasser notieren'));
    const s1 = await put(id, v1, 0);
    expect(s1.status).toBe(200);
    expect(await s1.json()).toEqual({ version: 1 });
    expect(s1.headers.get('etag')).toBe('"1"');

    const got = await req(`/api/nodes/${id}/page`);
    expect(got.headers.get('etag')).toBe('"1"');
    expect(await got.json()).toMatchObject({ version: 1, doc: v1, origin: 'user' });

    // A second tab still on version 0 loses — and gets the server version to rebase on.
    const stale = await put(id, doc(para('anderer Stand')), 0);
    expect(stale.status).toBe(409);
    expect(await stale.json()).toMatchObject({ error: 'conflict', current: { version: 1, doc: v1 } });

    expect((await req(`/api/nodes/${id}/page`, 'PUT', { doc: v1 })).status).toBe(428);
    expect((await put(id, { type: 'doc', content: [{ text: 'no type' }] }, 1)).status).toBe(400);
    expect((await put('00000000-0000-7000-8000-000000000000', v1, 0)).status).toBe(404);
  });

  it('keeps a version history; restore creates a new version', async () => {
    const id = await newNote('Verlauf', doc(para('eins')));
    expect((await put(id, doc(para('zwei')), 1)).status).toBe(200);
    expect((await put(id, doc(para('drei')), 2)).status).toBe(200);

    const list = (await (await req(`/api/nodes/${id}/page/versions`)).json()) as Array<{ version: number; origin: string }>;
    expect(list.map((v) => v.version)).toEqual([3, 2, 1]);
    expect(await (await req(`/api/nodes/${id}/page/versions/1`)).json()).toMatchObject({ version: 1, doc: doc(para('eins')) });

    expect((await req(`/api/nodes/${id}/page/restore`, 'POST', { version: 1, baseVersion: 2 })).status).toBe(409);
    const r = await req(`/api/nodes/${id}/page/restore`, 'POST', { version: 1, baseVersion: 3 });
    expect(await r.json()).toEqual({ version: 4 });
    expect(await (await req(`/api/nodes/${id}/page`)).json()).toMatchObject({ version: 4, doc: doc(para('eins')), origin: 'restore' });
    const after = (await (await req(`/api/nodes/${id}/page/versions`)).json()) as Array<{ version: number; origin: string; restored_from: number | null }>;
    expect(after[0]).toMatchObject({ version: 4, origin: 'restore', restored_from: 1 });
  });

  it('@-mentions become confirmed user edges and disappear with the mention', async () => {
    const a = await newNote('Stadtwerke Kontakt');
    const b = await newNote('Vermieter');
    const id = await newNote('Kündigung', doc(para('An ', { id: a, label: 'Stadtwerke Kontakt' }, ' und ', { id: b, label: 'Vermieter' })));
    expect((await mentionEdges(id)).sort((x, y) => x.dst.localeCompare(y.dst))).toEqual(
      [a, b].sort().map((dst) => ({ dst, origin: 'user', review: 'confirmed' })),
    );
    // Unknown ids and self-mentions are ignored.
    await put(id, doc(para('Nur ', { id: b, label: 'Vermieter' }, { id, label: 'self' }, { id: '00000000-0000-7000-8000-000000000001', label: 'x' })), 1);
    expect(await mentionEdges(id)).toEqual([{ dst: b, origin: 'user', review: 'confirmed' }]);
    await put(id, doc(para('Niemand')), 2);
    expect(await mentionEdges(id)).toEqual([]);
  });

  it('edited note text is found by search and cited by Ask (extractive)', async () => {
    const id = await newNote('Garten');
    await put(id, doc({ type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: 'Hecke' }] }, para('Der Kirschlorbeer wird im Oktober von Gärtnerei Grünfink geschnitten.')), 0);
    const out = await runPipeline(ctx, actor.tenantId, id);
    expect(out.steps.find((s) => s.step === 'page_text')).toMatchObject({ status: 'succeeded', note: 'v1' });
    expect((await search(ctx, actor, { q: 'Kirschlorbeer' })).hits.map((h) => h.node.id)).toContain(id);

    const r = await ask(ctx, actor, 'Wer schneidet den Kirschlorbeer?');
    expect(r.mode).toBe('extractive');
    expect(r.citations.map((c) => c.nodeId)).toContain(id);

    // The next edit replaces the indexed text; the step is keyed by the text hash.
    await put(id, doc(para('Die Thuja schneidet jetzt Gärtnerei Blattwerk.')), 1);
    await runPipeline(ctx, actor.tenantId, id);
    expect((await search(ctx, actor, { q: 'Kirschlorbeer' })).hits.map((h) => h.node.id)).not.toContain(id);
    expect((await search(ctx, actor, { q: 'Blattwerk' })).hits.map((h) => h.node.id)).toContain(id);
    const steps = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('extraction').select('input_hash').where('node_id', '=', id).where('step', '=', 'page_text').execute());
    expect(steps).toHaveLength(2);
  });

  it('a note names companies but never gets an issuer, a sender or a new organisation from them', async () => {
    const orgs = () => withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('type', '=', 'org').execute());
    const before = (await orgs()).length;
    const id = await newNote('Anruf Werkstatt');
    await put(id, doc(para('Stadtwerke Notizhausen GmbH'), para('Anruf mit Autohaus Meier wegen Inspektion. Siehe ', { id, label: 'x' }, ' und [[Rech')), 0);
    await runPipeline(ctx, actor.tenantId, id);
    const fields = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node_field').select('key').where('node_id', '=', id).execute());
    expect(fields.map((f) => f.key)).not.toContain('issuer');
    const sender = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select('id').where('src', '=', id).where('kind', '=', 'sender').execute());
    expect(sender).toEqual([]);
    expect((await orgs()).length).toBe(before);
  });

  it('everyday questions: filler words dropped, any-term fallback, dates filter on typed columns, cards without a model', async () => {
    const id = await newNote('Wagen');
    await put(id, doc(para('Beim Auto quietschen die Bremsen, Termin bei Autohaus Kranich.')), 0);
    await runPipeline(ctx, actor.tenantId, id);
    expect((await search(ctx, actor, { q: 'was habe ich zum Auto notiert' })).hits.map((h) => h.node.id)).toContain(id);
    // No passage has all terms: any term counts.
    expect((await search(ctx, actor, { q: 'Kranich Bremsen Vergaser' })).hits.map((h) => h.node.id)).toContain(id);
    // Written today: found for "heute", not for "letztes Jahr" (that falls back to the best matches, flagged).
    const today = await search(ctx, actor, { q: 'Kranich heute' });
    expect(today.hits.map((h) => h.node.id)).toContain(id);
    expect(today.signals).toContain('date');
    expect((await search(ctx, actor, { q: 'Kranich letztes Jahr' })).signals).toContain('date-relaxed');
    expect((await search(ctx, actor, { q: 'heute' })).hits.map((h) => h.node.id)).toContain(id);

    const r = await ask(ctx, actor, 'Was habe ich zum Auto notiert?');
    expect(r.results?.map((x) => x.nodeId)).toContain(id);
  });

  it("guesses about a note's tags and topic stay unreviewed but are not queued; badge = queue", async () => {
    const id = await newNote('Steuer');
    await put(id, doc(para('Steuererklärung beim Finanzamt abgeben, Steuerberater anrufen.')), 0);
    await runPipeline(ctx, actor.tenantId, id);
    const guesses = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.selectFrom('edge').select(['id', 'review']).where('src', '=', id).where('kind', 'in', ['about_topic', 'tagged_with']).execute(),
    );
    expect(guesses.length).toBeGreaterThan(0);
    expect(guesses.every((g) => g.review === 'unreviewed')).toBe(true);
    const queue = (await (await req('/api/review?limit=200')).json()) as { edges: Array<{ id: string }>; counts: { edges: number; fields: number } };
    expect(queue.edges.map((e) => e.id)).not.toEqual(expect.arrayContaining([guesses[0]!.id]));
    const dash = (await (await req('/api/dashboard')).json()) as { reviewPending: number };
    expect(dash.reviewPending).toBe(queue.counts.edges + queue.counts.fields);
  });

  it("a note's checkboxes are the user's own tasks: confirmed, linked, ticked from the note", async () => {
    const todo = (text: string, checked: boolean) => ({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked }, content: [para(text)] }] });
    const id = await newNote('Werkstatt', doc(todo('Reifen bestellen', false), todo('Rückruf Werkstatt', false)));
    const open = async () => ((await (await req('/api/tasks')).json()) as Array<{ title: string; docId: string | null }>).filter((t) => t.docId === id).map((t) => t.title).sort();
    expect(await open()).toEqual(['Reifen bestellen', 'Rückruf Werkstatt']);
    const edge = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.selectFrom('edge').innerJoin('node', 'node.id', 'edge.src').select(['edge.origin', 'edge.review']).where('edge.dst', '=', id).where('edge.kind', '=', 'due_for').execute(),
    );
    expect(edge).toEqual([{ origin: 'user', review: 'confirmed' }, { origin: 'user', review: 'confirmed' }]);
    // Ticking one in the note finishes it; removing the other drops it.
    await put(id, doc(todo('Reifen bestellen', true)), 1);
    expect(await open()).toEqual([]);
    await put(id, doc(todo('Reifen bestellen', false)), 2);
    expect(await open()).toEqual(['Reifen bestellen']);
  });

  it('finishing a note to-do on the dashboard ticks its box in the note, without touching the rest', async () => {
    const todo = (text: string, checked: boolean) => ({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked }, content: [para(text)] }] });
    const id = await newNote('Umzug', doc(para('Vorher'), todo('Kartons kaufen', false), todo('Strom ummelden', false)));
    const tasks = ((await (await req('/api/tasks')).json()) as Array<{ id: string; title: string; docId: string | null }>).filter((t) => t.docId === id);
    const boxes = async () => {
      const page = (await (await req(`/api/nodes/${id}/page`)).json()) as { version: number; doc: { content: Array<{ type: string; content?: Array<{ attrs?: { checked?: boolean } }> }> } };
      return { version: page.version, checked: page.doc.content.filter((b) => b.type === 'taskList').map((b) => b.content![0]!.attrs!.checked), first: page.doc.content[0] };
    };
    const kartons = tasks.find((t) => t.title === 'Kartons kaufen')!;
    expect((await req(`/api/tasks/${kartons.id}`, 'PATCH', { done: true })).status).toBe(200);
    let b = await boxes();
    expect([b.version, b.checked, b.first]).toEqual([2, [true, false], para('Vorher')]);
    // The note's own resync agrees: still done, and an editor on the old version gets a conflict.
    expect(((await (await req('/api/tasks')).json()) as Array<{ id: string }>).some((t) => t.id === kartons.id)).toBe(false);
    expect((await put(id, doc(para('Vorher, geändert'), todo('Kartons kaufen', false), todo('Strom ummelden', false)), 1)).status).toBe(409);
    // Reopened on the dashboard: unticked again.
    expect((await req(`/api/tasks/${kartons.id}`, 'PATCH', { done: false })).status).toBe(200);
    b = await boxes();
    expect([b.version, b.checked]).toEqual([3, [false, false]]);
    expect(((await (await req('/api/tasks')).json()) as Array<{ id: string }>).some((t) => t.id === kartons.id)).toBe(true);
  });

  it('lists notes by last edit with pinned ones first; recent mixes notes and documents', async () => {
    const a = await newNote('Alte Notiz', doc(para('eins')));
    const b = await newNote('Neue Notiz', doc(para('zwei')));
    const list = async () => ((await (await req('/api/notes')).json()) as Array<{ id: string; pinned: boolean }>).filter((n) => n.id === a || n.id === b);
    expect((await list()).map((n) => n.id)).toEqual([b, a]);
    expect((await req(`/api/nodes/${a}/state`, 'PUT', { pinned: true })).status).toBe(200);
    expect(await list()).toEqual([expect.objectContaining({ id: a, pinned: true }), expect.objectContaining({ id: b, pinned: false })]);
    await put(b, doc(para('zwei, geändert')), 1);
    const recent = (await (await req('/api/recent?limit=3')).json()) as Array<{ id: string; type: string }>;
    expect(recent[0]).toMatchObject({ id: b, type: 'note' });
  });

  it("a document's page annotates the original: blob unchanged, both texts searchable, re-runs keep user content", async () => {
    const id = await upload('Versicherungsschein Hausrat Police 4711. Beitrag 120,00 € jährlich.', 'hausrat.txt');
    const node = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['blob_sha256']).where('id', '=', id).executeTakeFirstOrThrow());
    const before = createHash('sha256').update(await ctx.blobs.get(node.blob_sha256!)).digest('hex');

    const page = (await (await req(`/api/nodes/${id}/page`)).json()) as { version: number; seed?: { text: string; extractionId: string } };
    expect(page.version).toBe(0);
    expect(page.seed?.text).toMatch(/Police 4711/);

    // Working copy: the user starts from the extracted text and edits it.
    const r = await req(`/api/nodes/${id}/page`, 'PUT', { doc: doc(para('Police 4711 — Fahrrad ist mitversichert, Rückfrage bei Maklerin Wiesenthal.')), baseVersion: 0, origin: 'working_copy', basedOn: page.seed!.extractionId });
    expect(r.status).toBe(200);
    await updateNode(ctx, actor, id, { title: 'Meine Hausrat', summary: 'Eigene Zusammenfassung' });

    await runPipeline(ctx, actor.tenantId, id, true); // forced re-run, as after a model upgrade
    const hits = async (q: string) => (await search(ctx, actor, { q })).hits.map((h) => h.node.id);
    expect(await hits('Wiesenthal')).toContain(id);
    expect(await hits('Versicherungsschein')).toContain(id);

    const after = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['title', 'summary', 'blob_sha256']).where('id', '=', id).executeTakeFirstOrThrow());
    expect(after).toMatchObject({ title: 'Meine Hausrat', summary: 'Eigene Zusammenfassung', blob_sha256: node.blob_sha256 });
    expect(createHash('sha256').update(await ctx.blobs.get(node.blob_sha256!)).digest('hex')).toBe(before);
    expect(await (await req(`/api/nodes/${id}/page`)).json()).toMatchObject({ version: 1, origin: 'working_copy' });
    const file = await req(`/api/nodes/${id}/file`);
    expect(await file.text()).toMatch(/^Versicherungsschein Hausrat/);
  });

  it('a note created from a file keeps its original; its page supersedes the text in the index', async () => {
    const r = await req('/api/inbox/note', 'POST', { text: 'Einkaufsliste: Milch und Brot', title: 'Einkauf' });
    const { nodeId } = (await r.json()) as { nodeId: string };
    await runPipeline(ctx, actor.tenantId, nodeId);
    expect(((await (await req(`/api/nodes/${nodeId}/page`)).json()) as { seed?: { text: string } }).seed?.text).toMatch(/Milch/);
    await put(nodeId, doc(para('Einkaufsliste: Hafermilch und Brot')), 0);
    await runPipeline(ctx, actor.tenantId, nodeId);
    expect((await search(ctx, actor, { q: 'Hafermilch' })).hits.map((h) => h.node.id)).toContain(nodeId);
    expect(await (await req(`/api/nodes/${nodeId}/file`)).text()).toBe('Einkaufsliste: Milch und Brot');
  });

  it('pages are tenant-isolated (RLS)', async () => {
    const other = await createTenant(ctx.db, 'Other');
    const otherApi = createApi(ctx, other);
    const r = await otherApi.request('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Geheim', doc: doc(para('Projekt Okapi')) }) });
    const { nodeId } = (await r.json()) as { nodeId: string };
    await runPipeline(ctx, other.tenantId, nodeId);

    expect((await req(`/api/nodes/${nodeId}/page`)).status).toBe(404);
    expect((await put(nodeId, doc(para('übernommen')), 1)).status).toBe(404);
    expect(await (await req(`/api/nodes/${nodeId}/page/versions`)).json()).toEqual([]);
    expect((await search(ctx, actor, { q: 'Okapi' })).hits).toHaveLength(0);
    const raw = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('page_version').select('id').where('node_id', '=', nodeId).execute());
    expect(raw).toHaveLength(0);
    // Mentioning another tenant's node creates no edge.
    const mine = await newNote('Meins', doc(para({ id: nodeId, label: 'Geheim' })));
    expect(await mentionEdges(mine)).toEqual([]);
  });

  it('a renamed node shows its new title in every mention and embed; the stored page is not rewritten', async () => {
    const a = await newNote('Herr Altmann');
    const todo = { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [para('Rückruf ', { id: a, label: 'Herr Altmann' })] }] };
    const id = await newNote('Telefonnotiz', doc(para('Anruf von ', { id: a, label: 'Herr Altmann' }), { type: 'embed', attrs: { id: a, label: 'Herr Altmann' } }, todo));
    const taskIds = async () => (await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('source', '=', 'note').where('source_ref', 'like', `${id}:%`).where('deleted_at', 'is', null).execute())).map((r) => r.id);
    const before = await taskIds();
    const labels = (d: unknown) => JSON.stringify(d).match(/"label":"[^"]*"/g);

    // A rename queues one `mentioners` job (after the commit); the same title again queues none.
    const job = vi.spyOn(ctx.queue, 'enqueueMentioners');
    expect(await updateNode(ctx, actor, a, { title: 'Frau Neumann' })).toBe(true);
    expect(await updateNode(ctx, actor, a, { title: 'Frau Neumann' })).toBe(true);
    expect(job.mock.calls.map(([j, tx]) => [j.nodeId, tx])).toEqual([[a, undefined]]);
    job.mockRestore();
    // The job: the page that mentions it re-indexes (as system: any owner's page), the node itself does not.
    const enqueued = vi.spyOn(ctx.queue, 'enqueuePageIndex');
    expect(await reindexMentioners(ctx, actor.tenantId, a)).toBe(1);
    expect(enqueued.mock.calls.map(([, j]) => j.nodeId)).toEqual([id]);
    enqueued.mockRestore();

    const served = (await (await req(`/api/nodes/${id}/page`)).json()) as { version: number; doc: unknown };
    expect(labels(served.doc)).toEqual(['"label":"Frau Neumann"', '"label":"Frau Neumann"', '"label":"Frau Neumann"']);
    const stored = async () => (await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('page_version').select('doc').where('node_id', '=', id).orderBy('version', 'desc').limit(1).executeTakeFirstOrThrow())).doc;
    expect(labels(await stored())).toEqual(['"label":"Herr Altmann"', '"label":"Herr Altmann"', '"label":"Herr Altmann"']);

    // Saving what was served keeps the stored labels: the to-do (its task key) is untouched.
    expect((await put(id, served.doc, served.version)).status).toBe(200);
    expect(labels(await stored())).toEqual(['"label":"Herr Altmann"', '"label":"Herr Altmann"', '"label":"Herr Altmann"']);
    expect(await taskIds()).toEqual(before);

    // A to-do typed after the rename carries the new name (a new block: nothing to restore).
    const fresh = { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [para('Termin mit ', { id: a, label: 'Frau Neumann' })] }] };
    const served2 = (await (await req(`/api/nodes/${id}/page`)).json()) as { version: number; doc: { content: unknown[] } };
    expect((await put(id, { ...served2.doc, content: [...served2.doc.content, fresh] }, served2.version)).status).toBe(200);
    const titles = (await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('title').where('source_ref', 'like', `${id}:%`).where('deleted_at', 'is', null).execute())).map((r) => r.title).sort();
    expect(titles).toEqual(['Rückruf Herr Altmann', 'Termin mit Frau Neumann']);
    expect((await taskIds()).filter((x) => before.includes(x))).toEqual(before);

    // History reads as it was written: an old version keeps its labels.
    expect(labels(((await (await req(`/api/nodes/${id}/page/versions/1`)).json()) as { doc: unknown }).doc)).toEqual(['"label":"Herr Altmann"', '"label":"Herr Altmann"', '"label":"Herr Altmann"']);

    // The index follows the live title (same idempotent pipeline run the queue would make).
    await runPipeline(ctx, actor.tenantId, id);
    expect((await search(ctx, actor, { q: 'Neumann Anruf' })).hits.map((h) => h.node.id)).toContain(id);

    // The batched live-title lookup; a deleted target falls back to the stored label.
    expect(await (await req(`/api/nodes/refs?ids=${a},00000000-0000-7000-8000-000000000009`)).json()).toEqual([{ id: a, type: 'note', title: 'Frau Neumann' }]);
    expect((await req('/api/nodes/refs?ids=nope')).status).toBe(400);
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ deleted_at: new Date() }).where('id', '=', a).execute());
    expect(labels(((await (await req(`/api/nodes/${id}/page`)).json()) as { doc: unknown }).doc)).toEqual(['"label":"Herr Altmann"', '"label":"Herr Altmann"', '"label":"Herr Altmann"', '"label":"Frau Neumann"']);
    expect(await (await req(`/api/nodes/refs?ids=${a}`)).json()).toEqual([]);
  });

  it('only a real title change queues the mentioners job; machine renames queue it in their transaction', async () => {
    const insert = (type: string, title: string, props: object = {}) =>
      withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
        const id = newId();
        await tx.insertInto('node').values({ id, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: null, type, title, source: type, status: 'ready', props: JSON.stringify(props) }).execute();
        return id;
      });
    const task = await insert('task', 'Steuer machen', { kind: 'todo' });
    const kase = await insert('case', 'Umzug', { titleSource: 'user' });
    const job = vi.spyOn(ctx.queue, 'enqueueMentioners');
    await updateTask(ctx, actor, task, { title: 'Steuer machen' });
    await updateTask(ctx, actor, task, { done: true });
    await updateCase(ctx, actor, kase, { title: 'Umzug' });
    expect(job).not.toHaveBeenCalled();
    await updateTask(ctx, actor, task, { title: 'Steuererklärung 2026' });
    await updateCase(ctx, actor, kase, { title: 'Umzug Berlin' });
    expect(job.mock.calls.map(([j, tx]) => [j.nodeId, tx])).toEqual([[task, undefined], [kase, undefined]]);
    job.mockClear();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => titleChangedInTx(tx, actor.tenantId, kase));
    expect(job.mock.calls[0]?.[1]).toBeDefined();
    job.mockRestore();
  });
});

describe('relabelRefs', () => {
  const ref = (type: string, id: string, label: string) => ({ type, attrs: { id, label } });
  const A = '11111111-1111-4111-8111-111111111111';
  const B = '22222222-2222-4222-8222-222222222222';
  it('visible refs show the live title, unknown titles keep the stored label, invisible ones the lock', () => {
    const d = { type: 'doc', content: [{ type: 'paragraph', content: [ref('mention', A, 'alt'), ref('mention', B, 'geheim')] }, ref('embed', A, 'alt'), ref('embed', 'x', 'kaputt')] } as PageDoc;
    const out = relabelRefs(d, new Map([[A, 'neu']]), new Set([A]));
    expect(JSON.stringify(out).match(/"label":"[^"]*"/g)).toEqual(['"label":"neu"', `"label":"${HIDDEN_LABEL}"`, '"label":"neu"', `"label":"${HIDDEN_LABEL}"`]);
    expect(relabelRefs(d, new Map(), new Set([A, B, 'x']))).toEqual(d);
  });
  const p = (...c: unknown[]) => ({ type: 'paragraph', content: c });
  const t = (text: string) => ({ type: 'text', text });
  it('a save restores stored labels per occurrence where a block still reads as served', () => {
    // One node under two old labels (two to-dos written at different times), served under its new name.
    const stored = { type: 'doc', content: [p(t('Ruf '), ref('mention', A, 'Herr A')), p(t('Mail an '), ref('mention', A, 'Dr. A'))] } as PageDoc;
    const served = relabelRefs(stored, new Map([[A, 'Frau B']]), new Set([A]));
    expect(keepStoredLabels(served, stored, served)).toEqual(stored);
    // An edited block and a new one keep what they arrive with; an untouched block gets its labels back.
    const edited = { type: 'doc', content: [p(t('Ruf bald '), ref('mention', A, 'Frau B')), p(t('Mail an '), ref('mention', A, 'Frau B')), p(t('Neu: '), ref('mention', A, 'Frau B'))] } as PageDoc;
    expect(keepStoredLabels(edited, stored, served)).toEqual({
      type: 'doc',
      content: [p(t('Ruf bald '), ref('mention', A, 'Frau B')), p(t('Mail an '), ref('mention', A, 'Dr. A')), p(t('Neu: '), ref('mention', A, 'Frau B'))],
    });
  });
  it('a ref still showing the lock gets its stored label back, also in an edited block', () => {
    const stored = { type: 'doc', content: [p(t('Siehe '), ref('mention', B, 'geheim'))] } as PageDoc;
    const served = relabelRefs(stored, new Map(), new Set());
    const edited = { type: 'doc', content: [p(t('Siehe auch '), ref('mention', B, HIDDEN_LABEL))] } as PageDoc;
    expect(keepStoredLabels(edited, stored, served)).toEqual({ type: 'doc', content: [p(t('Siehe auch '), ref('mention', B, 'geheim'))] });
  });
});
