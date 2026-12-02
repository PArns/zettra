import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { newId, withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { importantMails, setNodeState } from '../src/services/dashboard.js';
import { openTasks } from '../src/services/assistant.js';
import { ingest } from '../src/services/ingest.js';
import { makeEml, setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let other: Actor;
let close: () => Promise<void>;
const api = () => createApi(ctx, actor);
const call = (path: string, method: string, body?: unknown) =>
  api().request(path, { method, ...(body !== undefined ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}) });

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('dashboard'));
  const userId = newId();
  await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.insertInto('app_user').values({ id: userId, tenant_id: actor.tenantId, email: 'b@example.org', display_name: 'B' }).execute());
  other = { ...actor, userId };
});
afterAll(async () => {
  await close?.();
});

let n = 0;
async function mail(opts: Partial<Parameters<typeof makeEml>[0]>) {
  n++;
  const eml = makeEml({ subject: `Mail ${n}`, body: 'Hallo', date: new Date().toUTCString(), messageId: `<m-${n}@example.com>`, ...opts });
  const r = await ingest(ctx, actor, { bytes: eml, filename: `m${n}.eml`, source: 'imap' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}

describe('important mails', () => {
  let plain: string;
  let invoice: string;
  let spam: string;
  let bulk: string;

  it('lists new normal mails only, the invoice with its deadline and amount first', async () => {
    plain = await mail({ subject: 'Kurze Frage', from: 'Erika <erika@example.net>' });
    invoice = await mail({ subject: 'Rechnung 2026-7', body: ['Rechnung Nr. 2026-7', 'Gesamtbetrag 120,00 €', 'Bitte zu zahlen bis 15.12.2026'].join('\n'), from: 'Stadtwerke <billing@stadtwerke.example>' });
    spam = await mail({ subject: 'Gewinn!', from: 'win@spam.example', headers: { 'X-Spam-Flag': 'YES' } });
    bulk = await mail({ subject: 'Newsletter', from: 'news@laden.example', headers: { 'List-Unsubscribe': '<mailto:u@laden.example>' } });
    const r = await importantMails(ctx, actor);
    const ids = r.items.map((i) => i.id);
    expect(ids).toContain(plain);
    expect(ids).toContain(invoice);
    expect(ids).not.toContain(spam);
    expect(ids).not.toContain(bulk);
    expect(ids[0]).toBe(invoice);
    const inv = r.items[0]!;
    expect(inv.reasons).toEqual(expect.arrayContaining(['deadline', 'amount']));
    expect(inv.amount).toBe(120);
    expect(inv.unread).toBe(true);
    expect(r.unread).toBe(2);
  });

  it('read keeps the mail (without its dot) for a day; done removes it — for this user only', async () => {
    expect(await setNodeState(ctx, actor, plain, { seen: true })).toBe(true);
    let r = await importantMails(ctx, actor);
    expect(r.items.find((i) => i.id === plain)?.unread).toBe(false);
    // Read mails sort behind unread ones.
    expect(r.items.map((i) => i.id)).toEqual([invoice, plain]);

    const res = await call(`/api/nodes/${invoice}/state`, 'PUT', { done: true });
    expect(res.status).toBe(200);
    r = await importantMails(ctx, actor);
    expect(r.items.map((i) => i.id)).toEqual([plain]);

    // The other person still sees both, unread.
    const theirs = await importantMails(ctx, other);
    expect(theirs.items.map((i) => [i.id, i.unread])).toEqual([
      [invoice, true],
      [plain, true],
    ]);

    // Undo brings it back.
    await setNodeState(ctx, actor, invoice, { done: false });
    expect((await importantMails(ctx, actor)).items.map((i) => i.id)).toContain(invoice);
  });

  it('a mail read more than a day ago leaves the card', async () => {
    await ctx.db.updateTable('node_user_state').set({ seen_at: new Date(Date.now() - 2 * 86_400_000) }).where('node_id', '=', plain).where('user_id', '=', actor.userId).execute();
    expect((await importantMails(ctx, actor)).items.map((i) => i.id)).not.toContain(plain);
  });

  it('state rows are tenant-isolated by RLS and validated by the API', async () => {
    expect((await call(`/api/nodes/${newId()}/state`, 'PUT', { seen: true })).status).toBe(404);
    expect((await call(`/api/nodes/${plain}/state`, 'PUT', { seen: 'yes' })).status).toBe(400);
    const foreign = await withTenant(ctx.db, asSystem(newId()), (tx) => tx.selectFrom('node_user_state').selectAll().execute());
    expect(foreign).toHaveLength(0);
  });

  it('a task made from a mail is the user\'s own: confirmed, linked, in the feed', async () => {
    const res = await call('/api/tasks', 'POST', { title: 'Erika antworten', due: '2026-12-20', forNode: plain });
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    const task = (await openTasks(ctx, actor)).find((t) => t.id === id)!;
    expect(task).toMatchObject({ title: 'Erika antworten', due: '2026-12-20', docId: plain });
    const edge = await ctx.db.selectFrom('edge').select(['origin', 'review']).where('src', '=', id).where('kind', '=', 'due_for').executeTakeFirstOrThrow();
    expect(edge).toEqual({ origin: 'user', review: 'confirmed' });
    expect((await call('/api/tasks', 'POST', { title: 'x', forNode: newId() })).status).toBe(404);
    expect((await call('/api/tasks', 'POST', { title: '  ' })).status).toBe(400);
  });

  it('"bis Freitag" in the text ranks a mail as having a deadline; tasks carry their document\'s amount', async () => {
    const id = await mail({ subject: 'Angebot prüfen', body: 'Hallo, bitte gib mir bis Freitag Rückmeldung zum Angebot.', from: 'Jana <jana@bau.example>' });
    const m = (await importantMails(ctx, actor)).items.find((i) => i.id === id)!;
    expect(m.reasons).toContain('deadline');
    expect(m.due).toBeNull();
    const pay = (await openTasks(ctx, actor)).find((t) => t.docId === invoice && t.kind === 'pay');
    expect(pay?.amount).toBe(120);
  });
});

describe('dashboard layout', () => {
  it('is null by default, saved per user, validated, and reset with null', async () => {
    expect(await (await call('/api/dashboard/layout', 'GET')).json()).toEqual({ layout: null });
    const layout = { order: ['mails', 'feed', 'events'], hidden: ['system'], collapsed: ['ledger'] };
    expect((await call('/api/dashboard/layout', 'PUT', { layout })).status).toBe(200);
    expect(await (await call('/api/dashboard/layout', 'GET')).json()).toEqual({ layout });
    // Another person's layout is untouched.
    const theirs = await ctx.db.selectFrom('app_user').select('dashboard').where('id', '=', other.userId).executeTakeFirstOrThrow();
    expect(theirs.dashboard).toBeNull();
    expect((await call('/api/dashboard/layout', 'PUT', { layout: { order: ['<script>'], hidden: [], collapsed: [] } })).status).toBe(400);
    expect((await call('/api/dashboard/layout', 'PUT', { layout: null })).status).toBe(200);
    expect(await (await call('/api/dashboard/layout', 'GET')).json()).toEqual({ layout: null });
  });
});
