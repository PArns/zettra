import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createAccount } from '../src/connectors/accounts.js';
import { upsertEvents } from '../src/connectors/calendar.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ask } from '../src/services/ask.js';
import { sessionUser } from '../src/services/auth.js';
import { ingest } from '../src/services/ingest.js';
import { createMcpToken } from '../src/services/mcp-tokens.js';
import { makeEml, setupTestApp } from './helpers.js';

// Audit M2: "personal" mail accounts were not private — everything they synced was visible to
// the whole tenant (owners included) on every read path. Now node.visibility + RLS.
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
const CODE = 'aaaa-bbbb-1111';
let O = ''; // owner of the tenant (admin)
let K = ''; // member with a personal mailbox
let L = ''; // another member
let kim: Actor;
let owner: Actor;
let accountId = '';
let mailId = '';
const SECRET = 'Zebraprojekt';

async function call(method: string, path: string, body?: unknown, cookie?: string) {
  const res = await createApi(ctx, actor).request(`http://localhost${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, text: await res.text(), cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}
const actorOf = async (cookie: string) => (await sessionUser(ctx, cookie.split('=')[1]))!.actor;

/** Every read path the UI, Zia and agents use, as text: none may mention the secret. */
async function everythingVisibleTo(cookie: string, a: Actor): Promise<string> {
  const paths = [
    '/api/nodes?limit=200',
    '/api/nodes?type=email,document,event,task&limit=200',
    `/api/search?q=${SECRET}`,
    `/api/search?q=${SECRET.slice(0, 8)}`,
    `/api/suggest?q=${SECRET.slice(0, 6)}`,
    '/api/tasks',
    '/api/dashboard',
    '/api/attention',
    '/api/mails/important',
    '/api/review',
    '/api/cases',
    '/api/ledger',
    '/api/contracts',
    '/api/recent',
    '/api/events/upcoming?days=60',
    '/api/calendar?from=2026-01-01&to=2027-01-31',
  ];
  let out = '';
  for (const p of paths) out += (await call('GET', p, undefined, cookie)).text;
  // The mail itself, its file and preview, its neighbours.
  out += (await call('GET', `/api/nodes/${mailId}`, undefined, cookie)).text;
  out += (await call('GET', `/api/nodes/${mailId}/file`, undefined, cookie)).text;
  out += (await call('GET', `/api/nodes/${mailId}/card`, undefined, cookie)).text;
  // Entities (people/orgs) stay visible; their edges to personal mails do not.
  const people = await withTenant(ctx.db, a, (tx) => tx.selectFrom('node').select('id').where('type', 'in', ['person', 'org']).execute());
  for (const p of people) {
    out += (await call('GET', `/api/nodes/${p.id}`, undefined, cookie)).text;
    out += (await call('GET', `/api/nodes/${p.id}/neighbors?depth=2`, undefined, cookie)).text;
  }
  // Zia and agents.
  const { question: _q, ...answer } = await ask(ctx, a, `Was steht im ${SECRET}?`); // (the question itself echoes the word)
  out += JSON.stringify(answer);
  const { token } = await createMcpToken(ctx, a, 'probe');
  const mcp = await createApi(ctx, actor).request('/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'search', arguments: { query: SECRET } } }),
  });
  out += await mcp.text();
  return out;
}

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('sec_privacy', { ZETTRA_AUTH: 'on', ZETTRA_SETUP_CODE: CODE }));
  O = (await call('POST', '/api/auth/setup', { code: CODE, email: 'owner@x.test', password: 'ownerpass-123' })).cookie;
  await call('POST', '/api/account/users', { email: 'kim@x.test', password: 'kimpass-1234', role: 'member' }, O);
  await call('POST', '/api/account/users', { email: 'lee@x.test', password: 'leepass-1234', role: 'member' }, O);
  K = (await call('POST', '/api/auth/login', { email: 'kim@x.test', password: 'kimpass-1234' })).cookie;
  L = (await call('POST', '/api/auth/login', { email: 'lee@x.test', password: 'leepass-1234' })).cookie;
  kim = await actorOf(K);
  owner = await actorOf(O);

  // Kim's personal mailbox delivers a mail with an attachment and a payment request.
  accountId = (await createAccount(ctx, kim, { kind: 'ics', name: 'Kims Kalender', domainMode: 'mostly', config: { url: 'https://example.org/k.ics' } })).id;
  const eml = makeEml({
    subject: `${SECRET}: Rechnung Dr. Heimlich`,
    from: 'Praxis Dr. Heimlich <praxis@heimlich.example>',
    body: `${SECRET}. Rechnung Nr. 4711. Gesamtbetrag 120,00 €. Bitte zahlen Sie bis 20.12.2026. IBAN DE02120300000000202051`,
    attachment: { name: 'befund.txt', content: `${SECRET} Befund: vertraulich` },
    messageId: '<zebra-1@heimlich.example>',
  });
  mailId = (await ingest(ctx, kim, { bytes: eml, filename: 'mail.eml', mime: 'message/rfc822', source: `imap:${accountId}`, sourceRef: '<zebra-1@heimlich.example>', type: 'email', props: { accountId } })).nodeId;
  await runPipeline(ctx, kim.tenantId, mailId);
  const children = await withTenant(ctx.db, asSystem(kim.tenantId), (tx) => tx.selectFrom('edge').select('src').where('dst', '=', mailId).where('kind', '=', 'attachment_of').execute());
  for (const ch of children) await runPipeline(ctx, kim.tenantId, ch.src);
  // …and an appointment from the same personal account.
  const ev = await upsertEvents(ctx, kim, [{ key: 'zebra-ev', uid: 'zebra-ev', title: `${SECRET} Termin`, start: '2026-12-10T09:00:00.000Z', end: '2026-12-10T10:00:00.000Z', allDay: false, attendees: [], recurring: false, sequence: 0 }], { source: `cal:${accountId}`, accountId });
  for (const id of ev.ids) await runPipeline(ctx, kim.tenantId, id);
});
afterAll(async () => {
  await close?.();
});

describe('M2: personal accounts are private on every read path', () => {
  it('what a personal account syncs is personal — with attachments, tasks and events', async () => {
    const rows = await withTenant(ctx.db, asSystem(kim.tenantId), (tx) =>
      tx.selectFrom('node').select(['type', 'visibility', 'owner_id', 'title']).where((eb) => eb.or([eb('title', 'like', `%${SECRET}%`), eb('original_name', '=', 'befund.txt'), eb('type', '=', 'task')])).execute(),
    );
    const byType = (t: string) => rows.filter((r) => r.type === t);
    expect(byType('email').map((r) => r.visibility)).toEqual(['personal']);
    expect(byType('document').map((r) => r.visibility)).toEqual(['personal']); // the attachment
    expect(byType('event').map((r) => r.visibility)).toEqual(['personal']);
    expect(byType('task').length).toBeGreaterThan(0);
    expect(byType('task').every((r) => r.visibility === 'personal' && r.owner_id === kim.userId)).toBe(true);
  });

  it('the owner of the tenant and other members see none of it', async () => {
    for (const [cookie, a] of [
      [O, owner],
      [L, await actorOf(L)],
    ] as const) {
      const seen = await everythingVisibleTo(cookie, a);
      expect(seen.slice(Math.max(0, seen.indexOf(SECRET) - 600), seen.indexOf(SECRET) + 100)).not.toContain(SECRET); // context on failure
      expect(seen).not.toContain('Befund');
      expect((await call('GET', `/api/nodes/${mailId}`, undefined, cookie)).status).toBe(404);
      expect((await call('GET', `/api/nodes/${mailId}/file`, undefined, cookie)).status).toBe(404);
      expect((await call('GET', `/api/nodes/${mailId}/thumb`, undefined, cookie)).status).toBe(404);
      expect((await call('GET', `/api/nodes/${mailId}/card`, undefined, cookie)).status).toBe(404); // editor embeds
      expect((await call('POST', `/api/nodes/${mailId}/reprocess`, undefined, cookie)).status).toBe(404);
      expect((await call('PATCH', `/api/nodes/${mailId}`, { title: 'gekapert' }, cookie)).status).toBe(404);
    }
  });

  it('entity nodes from the mail stay visible to everyone, without the edge to the mail', async () => {
    const forOwner = await withTenant(ctx.db, owner, (tx) => tx.selectFrom('node').select('title').where('type', 'in', ['person', 'org']).execute());
    expect(forOwner.some((n) => /Heimlich/.test(n.title ?? ''))).toBe(true);
    const edgesForOwner = await withTenant(ctx.db, owner, (tx) => tx.selectFrom('edge').select('id').where((eb) => eb.or([eb('src', '=', mailId), eb('dst', '=', mailId)])).execute());
    expect(edgesForOwner).toEqual([]);
    const chunksForOwner = await withTenant(ctx.db, owner, (tx) => tx.selectFrom('chunk').select('id').where('node_id', '=', mailId).execute());
    expect(chunksForOwner).toEqual([]);
  });

  it('the account owner sees everything', async () => {
    const seen = await everythingVisibleTo(K, kim);
    expect(seen).toContain(SECRET);
    expect((await call('GET', `/api/nodes/${mailId}`, undefined, K)).status).toBe(200);
    expect((await call('GET', `/api/nodes/${mailId}/file`, undefined, K)).status).toBe(200);
  });

  it('sharing the account shares its history; only an owner of the tenant takes a shared account over', async () => {
    expect((await call('PATCH', `/api/accounts/${accountId}`, { shared: true }, K)).status).toBe(200);
    expect((await call('GET', `/api/nodes/${mailId}`, undefined, L)).status).toBe(200);
    expect((await call('PATCH', `/api/accounts/${accountId}`, { shared: false }, L)).status).toBe(403);
    expect((await call('DELETE', `/api/accounts/${accountId}`, undefined, L)).status).toBe(403);
    expect((await call('PATCH', `/api/accounts/${accountId}`, { shared: false }, O)).status).toBe(200);
    expect((await call('GET', `/api/nodes/${mailId}`, undefined, L)).status).toBe(404);
    expect((await call('GET', `/api/nodes/${mailId}`, undefined, K)).status).toBe(404); // now the owner's
    expect((await call('GET', `/api/nodes/${mailId}`, undefined, O)).status).toBe(200);
  });

  it('the backfill (migration 0028) makes earlier items of personal accounts personal', async () => {
    const id = (await ingest(ctx, owner, { bytes: new TextEncoder().encode('alte Mail'), filename: 'alt.eml', source: 'imap:legacy', type: 'email' })).nodeId;
    await withTenant(ctx.db, asSystem(owner.tenantId), (tx) => tx.updateTable('node').set({ visibility: 'shared', props: JSON.stringify({ accountId }) }).where('id', '=', id).execute());
    await ctx.db.executeQuery({ sql: `update node set visibility = 'shared' where id = $1`, parameters: [id], query: { kind: 'RawNode' } } as never).catch(() => undefined);
    await withTenant(ctx.db, asSystem(owner.tenantId), (tx) => tx.executeQuery({ sql: 'select zettra_apply_account_visibility($1::uuid)', parameters: [accountId], query: { kind: 'RawNode' } } as never));
    const row = await withTenant(ctx.db, asSystem(owner.tenantId), (tx) => tx.selectFrom('node').select(['visibility', 'owner_id']).where('id', '=', id).executeTakeFirstOrThrow());
    expect(row).toEqual({ visibility: 'personal', owner_id: owner.userId });
  });
});
