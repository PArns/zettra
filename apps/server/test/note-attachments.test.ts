import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;

beforeAll(async () => {
  ({ ctx, close } = await setupTestApp('note_attachments'));
  actor = await createTenant(ctx.db, 'quick');
  api = createApi(ctx, actor);
});
afterAll(async () => close?.());

const json = (path: string, body: unknown, a = api) => a.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
async function upload(name: string, text: string, a = api): Promise<string> {
  const form = new FormData();
  form.append('file', new File([text], name, { type: 'text/plain' }));
  const r = await a.request('/api/inbox', { method: 'POST', body: form });
  expect(r.status).toBe(201);
  return ((await r.json()) as { results: Array<{ nodeId: string }> }).results[0]!.nodeId;
}
const attachments = (noteId: string) =>
  withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('edge').select(['src', 'origin', 'review']).where('dst', '=', noteId).where('kind', '=', 'attachment_of').orderBy('src').execute());

describe('quick note with files', () => {
  it('links the uploaded files to the note as one capture; the same text again reuses the note', async () => {
    const a = await upload('quittung.txt', 'Quittung Baumarkt 42 Euro');
    const b = await upload('zaehler.txt', 'Zählerstand Wasser 1234');
    const r = await json('/api/inbox/note', { text: 'Belege vom Samstag', attachments: [a, b, a] });
    expect(r.status).toBe(201);
    const { nodeId, duplicate } = (await r.json()) as { nodeId: string; duplicate: boolean };
    expect(duplicate).toBe(false);
    expect(await attachments(nodeId)).toEqual(
      [a, b].sort().map((src) => ({ src, origin: 'user', review: 'confirmed' })),
    );

    // Node detail: the note lists its files with what a chip needs, each file points back.
    const note = (await (await api.request(`/api/nodes/${nodeId}`)).json()) as { edges: Array<Record<string, unknown>> };
    expect(note.edges.filter((e) => e.kind === 'attachment_of' && e.direction === 'in')).toHaveLength(2);
    expect(note.edges.find((e) => e.other_id === a)).toMatchObject({ other_type: 'document', other_security: null, other_thumb: false });
    const file = (await (await api.request(`/api/nodes/${a}`)).json()) as { edges: Array<Record<string, unknown>> };
    expect(file.edges.find((e) => e.kind === 'attachment_of')).toMatchObject({ direction: 'out', other_id: nodeId, other_type: 'note' });

    // Dedupe: the same text is the same note, and new files join it.
    const c = await upload('foto.txt', 'Foto vom Zählerkasten');
    const again = (await (await json('/api/inbox/note', { text: 'Belege vom Samstag', attachments: [c] })).json()) as { nodeId: string; duplicate: boolean };
    expect(again).toEqual({ nodeId, duplicate: true });
    expect((await attachments(nodeId)).map((e) => e.src)).toEqual([a, b, c].sort());
  });

  it('refuses unknown or foreign attachments before anything is written', async () => {
    const other = await createTenant(ctx.db, 'other');
    const foreign = await upload('fremd.txt', 'Fremde Datei', createApi(ctx, other));
    const before = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('type', '=', 'note').execute());
    expect((await json('/api/inbox/note', { text: 'Mit fremder Datei', attachments: [foreign] })).status).toBe(404);
    expect((await json('/api/notes', { title: 'Editor', attachments: [foreign] })).status).toBe(404);
    expect((await json('/api/inbox/note', { text: 'x', attachments: ['nope'] })).status).toBe(400);
    const after = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('type', '=', 'note').execute());
    expect(after).toHaveLength(before.length);
  });

  it('"Im Editor öffnen" carries the files into the new note', async () => {
    const f = await upload('skizze.txt', 'Skizze Gartenhaus');
    const r = await json('/api/notes', { title: 'Gartenhaus', attachments: [f] });
    expect(r.status).toBe(201);
    const { nodeId } = (await r.json()) as { nodeId: string };
    expect((await attachments(nodeId)).map((e) => e.src)).toEqual([f]);
  });
});

describe('a fresh quick note', () => {
  it('has its title and its text right away, before the pipeline ran', async () => {
    const r = (await (await json('/api/inbox/note', { text: '# Anruf Autohaus Meier.\n\nTermin am Montag um 9.' })).json()) as { nodeId: string };
    const node = (await (await api.request(`/api/nodes/${r.nodeId}`)).json()) as { node: { title: string; status: string } };
    expect(node.node).toMatchObject({ title: 'Anruf Autohaus Meier', status: 'ingesting' });
    const page = (await (await api.request(`/api/nodes/${r.nodeId}/page`)).json()) as { version: number; seed?: { text: string } };
    expect(page).toMatchObject({ version: 0, seed: { text: '# Anruf Autohaus Meier.\n\nTermin am Montag um 9.' } });
  });
});
