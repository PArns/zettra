import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ask } from '../src/services/ask.js';
import { openTasks } from '../src/services/assistant.js';
import { ingest } from '../src/services/ingest.js';
import { listMemories, recall } from '../src/services/memory.js';
import { setupTestApp } from './helpers.js';

/** A fake local LLM (OpenAI-compatible) that answers and proposes one memory; it records prompts. */
let llm: Server;
const prompts: string[] = [];
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  llm = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const prompt = JSON.parse(body).messages.map((m: { content: string }) => m.content).join('\n');
      prompts.push(prompt);
      const content = 'Deine Miete beträgt 950 € [1] und geht am Ersten raus [M1].\n<remember kind="preference">Möchte Rechnungen lieber digital bekommen.</remember>';
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));
  ({ ctx, actor, close } = await setupTestApp('memory', { LLM_URL: `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1` }));
});
afterAll(async () => {
  await close?.();
  llm?.close();
});

describe("Zia's memory", () => {
  it('"merk dir" stores a confirmed memory; saying it again strengthens instead of duplicating', async () => {
    const r = await ask(ctx, actor, 'Merk dir, dass ich die Miete immer am Ersten zahle.');
    expect(r.mode).toBe('memory');
    expect(r.answer).toMatch(/^Gemerkt: Ich die Miete immer am Ersten zahle|^Gemerkt:/);
    const again = await ask(ctx, actor, 'Merk dir: ich die Miete immer am Ersten zahle');
    expect(again.answer).toMatch(/^Weiß ich schon/);
    const all = await listMemories(ctx, actor);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ origin: 'user', review: 'confirmed', kind: 'routine' });
  });

  it('Zia sees relevant memories, cites them, and notes new things unreviewed', async () => {
    const doc = await ingest(ctx, actor, { bytes: new TextEncoder().encode('Mietvertrag Wohnung Musterstraße 1. Monatliche Miete 950,00 €.'), filename: 'miete.txt', source: 'upload' });
    await runPipeline(ctx, actor.tenantId, doc.nodeId);
    const r = await ask(ctx, actor, 'Wie hoch ist meine Miete?');
    expect(r.mode).toBe('llm');
    expect(prompts.at(-1)).toMatch(/<memory id="M1" kind="routine" confirmed="yes">Ich die Miete immer am Ersten zahle<\/memory>|<memory id="M1"/);
    expect(r.answer).not.toMatch(/\[M1\]|<remember/);
    expect(r.memories?.[0]?.text).toMatch(/Miete/);
    expect(r.noted).toEqual([{ id: expect.any(String), text: 'Möchte Rechnungen lieber digital bekommen.' }]);
    const zia = (await listMemories(ctx, actor)).find((x) => x.origin === 'zia')!;
    expect(zia.review).toBe('unreviewed');
  });

  it('"vergiss" rejects a memory, and Zia never learns it again; recall answers "was weißt du"', async () => {
    const f = await ask(ctx, actor, 'Vergiss, dass ich Rechnungen lieber digital bekomme');
    expect(f.answer).toMatch(/^Vergessen: Möchte Rechnungen lieber digital bekommen/);
    await ask(ctx, actor, 'Wie hoch ist meine Miete?'); // the fake model proposes it again
    const digital = (await listMemories(ctx, actor, { includeForgotten: true })).filter((x) => /digital/.test(x.text));
    expect(digital.map((x) => x.review)).toEqual(['rejected']);
    expect((await recall(ctx, actor, 'digital Rechnungen')).some((x) => /digital/.test(x.text))).toBe(false);
    const w = await ask(ctx, actor, 'Was hast du dir gemerkt?');
    expect(w.answer).toMatch(/Miete/);
    expect(w.answer).not.toMatch(/digital/);
  });

  it('memories are managed over REST: edit confirms, pin, forget', async () => {
    const api = createApi(ctx, actor);
    const created = (await (await api.request('/api/memory', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Anna ist die Steuerberaterin' }) })).json()) as { memory: { id: string } };
    const id = created.memory.id;
    const patched = (await (await api.request(`/api/memory/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pinned: true, text: 'Anna Berg ist die Steuerberaterin' }) })).json()) as { pinned: boolean; text: string };
    expect(patched).toMatchObject({ pinned: true, text: 'Anna Berg ist die Steuerberaterin' });
    // Pinned memories are in every recall, even unrelated ones.
    expect((await recall(ctx, actor, 'Fahrrad')).some((x) => x.id === id)).toBe(true);
    expect((await api.request(`/api/memory/${id}`, { method: 'DELETE' })).status).toBe(200);
    expect((await recall(ctx, actor, 'Steuerberaterin')).some((x) => x.id === id)).toBe(false);
  });
});

describe('deleting documents', () => {
  it('a deleted document takes its attachments and open machine tasks to the trash; restore brings them back', async () => {
    const doc = await ingest(ctx, actor, {
      bytes: new TextEncoder().encode(['Stadtwerke Musterstadt GmbH', 'Rechnung', 'Gesamtbetrag 84,00 €', 'Bitte zu zahlen bis 20.12.2026', 'IBAN DE02120300000000202051'].join('\n')),
      filename: 'strom.txt',
      source: 'upload',
    });
    await runPipeline(ctx, actor.tenantId, doc.nodeId);
    expect((await openTasks(ctx, actor)).some((t) => t.docId === doc.nodeId)).toBe(true);
    const api = createApi(ctx, actor);
    expect((await api.request(`/api/nodes/${doc.nodeId}`, { method: 'DELETE' })).status).toBe(200);
    expect((await openTasks(ctx, actor)).some((t) => /Stadtwerke/.test(t.title))).toBe(false);
    expect((await api.request(`/api/nodes/${doc.nodeId}/restore`, { method: 'POST' })).status).toBe(200);
    expect((await openTasks(ctx, actor)).some((t) => t.docId === doc.nodeId)).toBe(true);
  });
});
