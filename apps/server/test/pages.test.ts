import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant } from '../src/db/db.js';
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
  return withTenant(ctx.db, actor.tenantId, (tx) =>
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
    const steps = await withTenant(ctx.db, actor.tenantId, (tx) => tx.selectFrom('extraction').select('input_hash').where('node_id', '=', id).where('step', '=', 'page_text').execute());
    expect(steps).toHaveLength(2);
  });

  it("a document's page annotates the original: blob unchanged, both texts searchable, re-runs keep user content", async () => {
    const id = await upload('Versicherungsschein Hausrat Police 4711. Beitrag 120,00 € jährlich.', 'hausrat.txt');
    const node = await withTenant(ctx.db, actor.tenantId, (tx) => tx.selectFrom('node').select(['blob_sha256']).where('id', '=', id).executeTakeFirstOrThrow());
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

    const after = await withTenant(ctx.db, actor.tenantId, (tx) => tx.selectFrom('node').select(['title', 'summary', 'blob_sha256']).where('id', '=', id).executeTakeFirstOrThrow());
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
    const raw = await withTenant(ctx.db, actor.tenantId, (tx) => tx.selectFrom('page_version').select('id').where('node_id', '=', nodeId).execute());
    expect(raw).toHaveLength(0);
    // Mentioning another tenant's node creates no edge.
    const mine = await newNote('Meins', doc(para({ id: nodeId, label: 'Geheim' })));
    expect(await mentionEdges(mine)).toEqual([]);
  });
});
