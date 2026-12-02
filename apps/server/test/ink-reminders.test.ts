import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;
let other: ReturnType<typeof createApi>;

beforeAll(async () => {
  ({ ctx, close } = await setupTestApp('ink_reminders'));
  actor = await createTenant(ctx.db, 'ink');
  api = createApi(ctx, actor);
  other = createApi(ctx, await createTenant(ctx.db, 'other'));
});
afterAll(async () => close?.());

const send = (method: string, path: string, body?: unknown, a = api) =>
  a.request(path, { method, ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });
const stroke = (x: number) => ({ points: [[x, 10, 0.5, 0], [x + 20, 30, 0.6, 16]], color: '#2563eb', width: 3 });
const isoIn = (days: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

describe('handwriting blocks', () => {
  it('stores strokes per note and block, deletes them, and stays inside the tenant', async () => {
    const { nodeId } = (await (await send('POST', '/api/notes', { title: 'Skizze' })).json()) as { nodeId: string };
    const block = randomUUID();
    const r = await send('POST', `/api/nodes/${nodeId}/ink/${block}`, { strokes: [{ payload: stroke(1) }, { payload: stroke(2) }] });
    expect(r.status).toBe(201);
    const { ids } = (await r.json()) as { ids: string[] };
    // Another block of the same note is empty.
    expect(await (await send('GET', `/api/nodes/${nodeId}/ink/${randomUUID()}`)).json()).toEqual([]);
    const list = (await (await send('GET', `/api/nodes/${nodeId}/ink/${block}`)).json()) as Array<{ id: string; payload: { color: string } }>;
    expect(list.map((s) => s.id)).toEqual(ids);
    expect(list[0]!.payload.color).toBe('#2563eb');

    // Another tenant neither sees nor removes them.
    expect((await send('GET', `/api/nodes/${nodeId}/ink/${block}`, undefined, other)).status).toBe(404);
    expect(await (await send('DELETE', `/api/nodes/${nodeId}/ink`, { ids }, other)).json()).toEqual({ deleted: 0 });

    expect(await (await send('DELETE', `/api/nodes/${nodeId}/ink`, { ids: [ids[0]] })).json()).toEqual({ deleted: 1 });
    expect(((await (await send('GET', `/api/nodes/${nodeId}/ink/${block}`)).json()) as unknown[]).length).toBe(1);
  });

  it('rejects malformed strokes', async () => {
    const { nodeId } = (await (await send('POST', '/api/notes', {})).json()) as { nodeId: string };
    expect((await send('POST', `/api/nodes/${nodeId}/ink/${randomUUID()}`, { strokes: [{ payload: { ...stroke(1), color: 'red;' } }] })).status).toBe(400);
  });
});

describe('reminder preferences', () => {
  it('default to 7 days and the daily summary; the horizon decides what is "soon"', async () => {
    expect(await (await send('GET', '/api/account/reminders')).json()).toEqual({ days: 7, dailyBrief: true });
    await send('POST', '/api/tasks', { title: 'Kfz-Steuer zahlen', due: isoIn(12) });
    const bucket = async () => ((await (await send('GET', '/api/attention')).json()) as { tasks: Array<{ title: string; bucket: string }> }).tasks.find((t) => t.title === 'Kfz-Steuer zahlen')!.bucket;
    expect(await bucket()).toBe('later');

    const put = await send('PUT', '/api/account/reminders', { days: 14, dailyBrief: false });
    expect(await put.json()).toEqual({ days: 14, dailyBrief: false });
    expect(await bucket()).toBe('week');
    expect(((await (await send('GET', '/api/attention')).json()) as { reminders: unknown }).reminders).toEqual({ days: 14, dailyBrief: false });
    // The summary is off: nothing to read out.
    expect(await (await send('GET', '/api/brief')).json()).toEqual({ text: '', lines: [] });
    // Out of range is refused.
    expect((await send('PUT', '/api/account/reminders', { days: 0 })).status).toBe(400);
  });
});
