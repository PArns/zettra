import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ask } from '../src/services/ask.js';
import { createTask, openTasks } from '../src/services/assistant.js';
import { ingest } from '../src/services/ingest.js';
import { createMcpToken } from '../src/services/mcp-tokens.js';
import { listMemories, setReview } from '../src/services/memory.js';
import { setupTestApp } from './helpers.js';

// Audit L2 (MCP agents could complete/rename any task) and L3 (Zia's <remember> notes were
// tenant-shared and recalled into prompts before anyone confirmed them).
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let llm: Server;
const prompts: string[] = [];

beforeAll(async () => {
  llm = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      prompts.push(JSON.parse(body).messages.map((m: { content: string }) => m.content).join('\n'));
      const content = 'Die Miete beträgt 950 € [1].\n<remember kind="fact">Der Vermieter heißt Herr Kowalski und ist streng.</remember>';
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 10, completion_tokens: 10 } }));
    });
  });
  await new Promise<void>((r) => llm.listen(0, '127.0.0.1', () => r()));
  ({ ctx, actor, close } = await setupTestApp('sec_zia', { LLM_URL: `http://127.0.0.1:${(llm.address() as AddressInfo).port}/v1` }));
});
afterAll(async () => {
  await close?.();
  llm?.close();
});

describe('L2: agents only change tasks an agent created', () => {
  it('complete_task / update_task refuse the person’s own tasks', async () => {
    const { token } = await createMcpToken(ctx, actor, 'agent');
    const tool = async (name: string, args: Record<string, unknown>) => {
      const res = await createApi(ctx, actor).request('/mcp', {
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      });
      return ((await res.json()) as { result: { isError?: boolean; content: Array<{ text: string }> } }).result;
    };
    const mine = (await createTask(ctx, actor, { title: 'Steuererklärung abgeben', origin: 'user' }))!;
    expect((await tool('complete_task', { id: mine })).isError).toBe(true);
    expect((await tool('update_task', { id: mine, title: 'erledigt, nichts zu tun' })).isError).toBe(true);
    expect((await openTasks(ctx, actor)).find((t) => t.id === mine)?.title).toBe('Steuererklärung abgeben');

    const created = JSON.parse((await tool('create_task', { title: 'Reifen wechseln' })).content[0]!.text) as { taskId: string };
    expect((await tool('complete_task', { id: created.taskId })).isError).toBeFalsy();
  });
});

describe("L3: Zia's proposed memories are personal and unconfirmed until the person confirms", () => {
  it('a <remember> note lands in the asker’s scope, unreviewed, and is not recalled into prompts until confirmed', async () => {
    const doc = await ingest(ctx, actor, { bytes: new TextEncoder().encode('Mietvertrag. Vermieter Kowalski. Monatliche Miete 950,00 €.'), filename: 'miete.txt', source: 'upload' });
    await runPipeline(ctx, actor.tenantId, doc.nodeId);
    const r = await ask(ctx, actor, 'Wie hoch ist die Miete beim Vermieter Kowalski?');
    expect(r.noted?.[0]?.text).toMatch(/Kowalski/);
    const noted = await ctx.db.selectFrom('zia_memory').select(['user_id', 'review']).where('id', '=', r.noted![0]!.id).executeTakeFirstOrThrow();
    expect(noted).toEqual({ user_id: actor.userId, review: 'unreviewed' });

    // Another person of the tenant does not see it.
    const other = { ...actor, userId: '00000000-0000-7000-8000-000000000001' };
    expect((await listMemories(ctx, other)).some((m) => /Kowalski/.test(m.text))).toBe(false);

    await ask(ctx, actor, 'Wie hoch ist die Miete beim Vermieter Kowalski?');
    expect(prompts.at(-1)).not.toMatch(/Kowalski und ist streng/);
    expect(await setReview(ctx, actor, r.noted![0]!.id, 'confirmed')).toBe(true);
    await ask(ctx, actor, 'Wie hoch ist die Miete beim Vermieter Kowalski?');
    expect(prompts.at(-1)).toMatch(/Kowalski und ist streng/);
  });
});
