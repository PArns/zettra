/**
 * User groups: storage and document limits (counted by the node trigger, enforced race-free) and
 * feature access (API gate, MCP tools). Each test is one scenario.
 */
import { deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi, featureFor } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { newId, withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { FEATURES, saveGroup, tenantGroups } from '../src/services/groups.js';
import { ingest } from '../src/services/ingest.js';
import { createMcpToken } from '../src/services/mcp-tokens.js';
import { remember } from '../src/services/memory.js';
import { deleteNode, restoreNode } from '../src/services/nodes.js';
import { accountUsage, quotaError } from '../src/services/quota.js';
import { setupTestApp } from './helpers.js';

const ADMIN = 'quota-admin-token-0123456789';
let ctx: AppContext;
let owner: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor: owner, close } = await setupTestApp('quota', { ZETTRA_ADMIN_TOKEN: ADMIN }));
});
afterAll(async () => {
  await close?.();
});

const enc = (s: string) => new TextEncoder().encode(s);
const usage = (a: Actor) => accountUsage(ctx, a);

/** A fresh person in a fresh group with these limits and features. */
async function person(limits: { maxBytes?: number | null; maxDocs?: number | null } = {}, features: readonly string[] = FEATURES, tenant: Actor = owner): Promise<{ actor: Actor; groupId: string }> {
  const groupId = (await saveGroup(ctx, tenant.tenantId, { name: `g-${newId().slice(-8)}`, maxBytes: limits.maxBytes ?? null, maxDocs: limits.maxDocs ?? null, features: features as (typeof FEATURES)[number][] })) as string;
  const userId = newId();
  await withTenant(ctx.db, asSystem(tenant.tenantId), (tx) => tx.insertInto('app_user').values({ id: userId, tenant_id: tenant.tenantId, email: `${userId}@example.org`, group_id: groupId }).execute());
  return { actor: { ...tenant, userId }, groupId };
}

const upload = (a: Actor, name: string, body: string) => {
  const form = new FormData();
  form.append('file', new File([body], name, { type: 'text/plain' }));
  return createApi(ctx, a).request('/api/inbox', { method: 'POST', body: form });
};

function zip(files: Array<{ name: string; data: string }>): Uint8Array {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = enc(f.data);
    const comp = deflateRawSync(raw);
    const name = Buffer.from(f.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(raw.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    parts.push(local, name, comp);
    central.push(cd, name);
    offset += 30 + name.length + comp.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, end]));
}

describe('limits', () => {
  it('new people join the default group; its limits apply until they move to another group', async () => {
    const groups = (await tenantGroups(ctx, owner.tenantId))!;
    expect(groups.groups.map((g) => g.name)).toEqual(expect.arrayContaining(['Standard', 'Unbegrenzt']));
    const standard = groups.groups.find((g) => g.id === groups.defaultGroupId)!;
    expect(standard.features).toEqual(expect.arrayContaining([...FEATURES]));
    await saveGroup(ctx, owner.tenantId, { name: 'Standard', maxBytes: 1000, maxDocs: 7, features: [...FEATURES] }, standard.id);
    const userId = newId();
    await withTenant(ctx.db, asSystem(owner.tenantId), (tx) => tx.insertInto('app_user').values({ id: userId, tenant_id: owner.tenantId, email: 'new@example.org' }).execute());
    const a = { ...owner, userId };
    expect(await usage(a)).toMatchObject({ maxBytes: 1000, maxDocs: 7, usedDocs: 0 });
    const roomy = (await saveGroup(ctx, owner.tenantId, { name: 'Roomy', maxBytes: null, maxDocs: 100, features: [...FEATURES] })) as string;
    const res = await createApi(ctx, owner).request(`/api/admin/tenants/${owner.tenantId}/users/${userId}/group`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ groupId: roomy }),
    });
    expect(res.status).toBe(200);
    expect(await usage(a)).toMatchObject({ maxBytes: null, maxDocs: 100 });
    // Reset so the other tests in this tenant are not limited by Standard.
    await saveGroup(ctx, owner.tenantId, { name: 'Standard', maxBytes: null, maxDocs: null, features: [...FEATURES] }, standard.id);
  });

  it('rejects an upload over the storage limit with 413 and over the document limit with 409', async () => {
    const { actor: a } = await person({ maxBytes: 50 });
    expect((await upload(a, 'a.txt', 'x'.repeat(40))).status).toBe(201);
    const over = await upload(a, 'b.txt', 'y'.repeat(20));
    expect(over.status).toBe(413);
    expect(await over.json()).toMatchObject({ code: 'quota_exceeded', limit: 'bytes', used: 40, adding: 20, max: 50 });
    expect((await usage(a)).usedBytes).toBe(40);

    const { actor: b } = await person({ maxDocs: 1 });
    expect((await upload(b, 'c.txt', 'first')).status).toBe(201);
    const full = await upload(b, 'd.txt', 'second');
    expect(full.status).toBe(409);
    expect(await full.json()).toMatchObject({ code: 'quota_exceeded', limit: 'docs', max: 1 });
    // A note typed in the editor is a document too.
    expect((await createApi(ctx, b).request('/api/notes', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(409);
  });

  it('concurrent uploads cannot overshoot the limit', async () => {
    const { actor: a } = await person({ maxDocs: 3 });
    const results = await Promise.allSettled(Array.from({ length: 12 }, (_, i) => ingest(ctx, a, { bytes: enc(`parallel ${i} ${newId()}`), filename: `p${i}.txt`, source: 'upload' })));
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(3);
    expect(results.filter((r) => r.status === 'rejected' && quotaError(r.reason))).toHaveLength(9);
    expect((await usage(a)).usedDocs).toBe(3);
  });

  it('a ZIP cannot bypass the limit: only what fits is unpacked, the rest is noted as dropped', async () => {
    const { actor: a } = await person({ maxDocs: 3 });
    const files = Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.txt`, data: `Datei ${i} ${newId()}` }));
    const r = await ingest(ctx, a, { bytes: zip(files), filename: 'bundle.zip', mime: 'application/zip', source: 'upload' });
    await runPipeline(ctx, a.tenantId, r.nodeId);
    expect((await usage(a)).usedDocs).toBe(3); // the archive itself + 2 entries
    const archive = await withTenant(ctx.db, asSystem(a.tenantId), (tx) => tx.selectFrom('node').select('props').where('id', '=', r.nodeId).executeTakeFirstOrThrow());
    expect(archive.props).toMatchObject({ droppedAttachments: 4, droppedReason: 'quota' });
  });

  it('deleting frees quota, restoring counts again (and is refused when full)', async () => {
    const { actor: a } = await person({ maxDocs: 1 });
    const first = await ingest(ctx, a, { bytes: enc(`one ${newId()}`), filename: 'one.txt', source: 'upload' });
    expect((await usage(a)).usedDocs).toBe(1);
    await deleteNode(ctx, a, first.nodeId);
    expect((await usage(a)).usedDocs).toBe(0);
    await ingest(ctx, a, { bytes: enc(`two ${newId()}`), filename: 'two.txt', source: 'upload' });
    await expect(restoreNode(ctx, a, first.nodeId)).rejects.toSatisfy((e) => quotaError(e)?.limit === 'docs');
  });

  it('bytes already stored in the tenant are free: a duplicate links to the existing node', async () => {
    const { actor: a } = await person({ maxDocs: 1 });
    const { actor: b } = await person({ maxDocs: 0 });
    const body = enc(`shared ${newId()}`);
    const r1 = await ingest(ctx, a, { bytes: body, filename: 'shared.txt', source: 'upload' });
    const again = await ingest(ctx, a, { bytes: body, filename: 'shared-copy.txt', source: 'upload' });
    const other = await ingest(ctx, b, { bytes: body, filename: 'shared.txt', source: 'upload' });
    expect([again, other]).toEqual([
      { nodeId: r1.nodeId, duplicate: true },
      { nodeId: r1.nodeId, duplicate: true },
    ]);
    expect((await usage(a)).usedDocs).toBe(1);
    expect((await usage(b)).usedDocs).toBe(0);
  });

  it('only super admins (session or token) can read or change groups', async () => {
    const path = `/api/admin/tenants/${owner.tenantId}/groups`;
    const body = JSON.stringify({ name: 'Hack', maxBytes: null, maxDocs: null, features: [...FEATURES] });
    const api = createApi(ctx, owner);
    expect((await api.request(path)).status).toBe(401);
    expect((await api.request(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer wrong-token-0123456789' }, body })).status).toBe(401);
    expect((await api.request(path, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` }, body })).status).toBe(201);
  });

  it('the default group cannot be deleted, and a group with members only after moving them', async () => {
    const groups = (await tenantGroups(ctx, owner.tenantId))!;
    const h = { authorization: `Bearer ${ADMIN}` };
    const api = createApi(ctx, owner);
    expect((await api.request(`/api/admin/tenants/${owner.tenantId}/groups/${groups.defaultGroupId}`, { method: 'DELETE', headers: h })).status).toBe(409);
    const { actor: a, groupId } = await person();
    expect(await (await api.request(`/api/admin/tenants/${owner.tenantId}/groups/${groupId}`, { method: 'DELETE', headers: h })).json()).toEqual({ error: 'move_required' });
    expect((await api.request(`/api/admin/tenants/${owner.tenantId}/groups/${groupId}?moveTo=${groups.defaultGroupId}`, { method: 'DELETE', headers: h })).status).toBe(200);
    const after = (await tenantGroups(ctx, owner.tenantId))!;
    expect(after.users.find((u) => u.id === a.userId)!.groupId).toBe(groups.defaultGroupId);
  });

  it('groups and usage are tenant-isolated', async () => {
    const other = await createTenant(ctx.db, 'Andere');
    const { actor: b } = await person({ maxDocs: 5 }, FEATURES, other);
    await ingest(ctx, b, { bytes: enc(`fremd ${newId()}`), filename: 'x.txt', source: 'upload' });
    const mine = (await tenantGroups(ctx, owner.tenantId))!;
    expect(mine.users.some((u) => u.id === b.userId)).toBe(false);
    const seen = await withTenant(ctx.db, asSystem(owner.tenantId), (tx) => tx.selectFrom('user_usage').select('user_id').execute());
    expect(seen.some((r) => r.user_id === b.userId)).toBe(false);
    const groupsSeen = await withTenant(ctx.db, asSystem(owner.tenantId), (tx) => tx.selectFrom('user_group').select('tenant_id').execute());
    expect(groupsSeen.every((g) => g.tenant_id === owner.tenantId)).toBe(true);
    // Moving a person of another tenant through this tenant's admin route does nothing.
    const res = await createApi(ctx, owner).request(`/api/admin/tenants/${owner.tenantId}/users/${b.userId}/group`, {
      method: 'PUT',
      headers: { authorization: `Bearer ${ADMIN}`, 'content-type': 'application/json' },
      body: JSON.stringify({ groupId: mine.defaultGroupId }),
    });
    expect(res.status).toBe(404);
  });
});

describe('folder inbox over the limit', () => {
  it('a file that does not fit waits with back-off and shows as a warning; it is ingested once there is room', async () => {
    const { mkdtemp, writeFile, utimes, readdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { startFolderWatcher } = await import('../src/worker.js');
    const { actor: a, groupId } = await person({ maxDocs: 0 });
    const dir = await mkdtemp(join(tmpdir(), 'zettra-inbox-'));
    const file = join(dir, 'scan.txt');
    await writeFile(file, 'Gescannter Brief vom Finanzamt');
    await utimes(file, new Date(Date.now() - 10_000), new Date(Date.now() - 10_000)); // settled
    const status = async () => ((await ctx.db.selectFrom('tenant').select('settings').where('id', '=', a.tenantId).executeTakeFirstOrThrow()).settings as { folderWatch?: unknown }).folderWatch;
    const until = async (ok: () => Promise<boolean>) => {
      for (let i = 0; i < 100 && !(await ok()); i++) await new Promise((r) => setTimeout(r, 30));
    };
    const warn = console.warn;
    const lines: string[] = [];
    console.warn = (...m: unknown[]) => void lines.push(m.join(' '));
    // Back-off of a minute: only noticing the freed room can ingest the file within the test.
    const stop = startFolderWatcher(ctx, a, dir, 20, 60_000);
    try {
      await until(async () => JSON.stringify(await status()) === JSON.stringify({ blocked: 'docs', waiting: 1, failing: 0 }));
      expect(await status()).toEqual({ blocked: 'docs', waiting: 1, failing: 0 });
      await new Promise((r) => setTimeout(r, 200)); // several ticks: backed off, logged once
      expect(lines.filter((l) => l.includes('scan.txt'))).toHaveLength(1);
      expect(await readdir(dir)).toContain('scan.txt');
      const res = await createApi(ctx, a).request('/api/folder-watch');
      expect(await res.json()).toMatchObject({ blocked: 'docs', waiting: 1 });

      await saveGroup(ctx, a.tenantId, { name: `room-${newId().slice(-6)}`, maxBytes: null, maxDocs: null, features: [...FEATURES] }, groupId);
      await until(async () => !(await readdir(dir)).includes('scan.txt'));
      expect(await readdir(dir)).not.toContain('scan.txt');
      await until(async () => (await status() as { blocked: unknown }).blocked === null);
      expect(await status()).toEqual({ blocked: null, waiting: 0, failing: 0 });
    } finally {
      stop();
      console.warn = warn;
    }
  });

  it('a file waiting for room is tried again right away when something goes to the trash', async () => {
    const { mkdtemp, writeFile, utimes, readdir } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    const { startFolderWatcher } = await import('../src/worker.js');
    const { actor: a } = await person({ maxDocs: 1 });
    const old = await ingest(ctx, a, { bytes: enc('Alte Rechnung, kann weg'), filename: 'alt.txt', source: 'upload' });
    const dir = await mkdtemp(join(tmpdir(), 'zettra-inbox-'));
    const file = join(dir, 'neu.txt');
    await writeFile(file, 'Neuer Scan, wartet auf Platz');
    await utimes(file, new Date(Date.now() - 10_000), new Date(Date.now() - 10_000));
    const warn = console.warn;
    console.warn = () => {};
    const stop = startFolderWatcher(ctx, a, dir, 20, 60_000);
    try {
      await new Promise((r) => setTimeout(r, 300)); // failed once, next try in a minute
      expect(await readdir(dir)).toContain('neu.txt');
      await deleteNode(ctx, a, old.nodeId);
      for (let i = 0; i < 50 && (await readdir(dir)).includes('neu.txt'); i++) await new Promise((r) => setTimeout(r, 30));
      expect(await readdir(dir)).not.toContain('neu.txt');
      expect((await usage(a)).usedDocs).toBe(1);
    } finally {
      stop();
      console.warn = warn;
    }
  });
});

describe('features', () => {
  it('a disabled feature answers 403 feature_disabled and is missing from /api/account/me', async () => {
    const { actor: a } = await person({}, FEATURES.filter((f) => f !== 'cases' && f !== 'memory'));
    const api = createApi(ctx, a);
    const res = await api.request('/api/cases');
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: 'feature_disabled', code: 'feature_disabled', feature: 'cases' });
    expect((await api.request('/api/memory')).status).toBe(403);
    expect((await api.request('/api/nodes')).status).toBe(200);
    const me = (await (await api.request('/api/account/me')).json()) as { features: string[] };
    expect(me.features).not.toContain('cases');
    expect(me.features).toContain('ask');
  });

  it('meeting action items (review route, Prüfen queue) belong to the meetings feature', async () => {
    expect(featureFor(`/api/action-items/${newId()}/review`)).toBe('meetings');
    const { actor: a } = await person({}, FEATURES.filter((f) => f !== 'meetings'));
    const api = createApi(ctx, a);
    const res = await api.request(`/api/action-items/${newId()}/review`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accept: false }) });
    expect(res.status).toBe(403);
    const q = (await (await api.request('/api/review')).json()) as { actions: unknown[]; counts: { actions: number } };
    expect([q.actions, q.counts.actions]).toEqual([[], 0]);
  });
});

describe('MCP as a person', () => {
  const mcp = (a: Actor, token: string, body: unknown) =>
    createApi(ctx, a).request('/mcp', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
  const tools = async (a: Actor, token: string) =>
    ((await (await mcp(a, token, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json()) as { result: { tools: Array<{ name: string }> } }).result.tools.map((t) => t.name);
  const callTool = async (a: Actor, token: string, name: string, args: unknown) =>
    ((await (await mcp(a, token, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name, arguments: args } })).json()) as { result: { content: Array<{ text: string }>; isError?: boolean } }).result;

  it('without the mcp feature the token is refused; tools of disabled features are not listed', async () => {
    const { actor: none } = await person({}, FEATURES.filter((f) => f !== 'mcp'));
    const t1 = (await createMcpToken(ctx, none, 'agent')).token;
    expect((await mcp(none, t1, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(403);

    const { actor: some } = await person({}, ['mcp']);
    const t2 = (await createMcpToken(ctx, some, 'agent')).token;
    const names = await tools(some, t2);
    expect(names).toEqual(expect.arrayContaining(['search', 'add_note']));
    expect(names).not.toContain('recall');
    expect(names).not.toContain('ask');
    // The token creation route itself is gated as well.
    expect((await createApi(ctx, none).request('/api/account/mcp-tokens', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
  });

  it('a person over their limit cannot write via MCP', async () => {
    const { actor: a } = await person({ maxDocs: 0 }, ['mcp']);
    const token = (await createMcpToken(ctx, a, 'agent')).token;
    const r = await callTool(a, token, 'add_note', { text: 'Notiz vom Agenten' });
    expect(r.isError).toBe(true);
    expect(r.content[0]!.text).toMatch(/^quota_exceeded/);
    expect((await usage(a)).usedDocs).toBe(0);
  });

  it("A's token cannot read B's personal memories", async () => {
    const { actor: a } = await person();
    const { actor: b } = await person();
    await remember(ctx, b, { text: 'Mein PIN-Hinweis ist Bananenbrot', kind: 'fact', origin: 'user', personal: true });
    const tokenA = (await createMcpToken(ctx, a, 'agent')).token;
    const tokenB = (await createMcpToken(ctx, b, 'agent')).token;
    // The actor passed to createApi is only the fallback; the token decides who acts.
    expect((await callTool(owner, tokenA, 'recall', { query: 'Bananenbrot' })).content[0]!.text).not.toContain('Bananenbrot');
    expect((await callTool(owner, tokenB, 'recall', { query: 'Bananenbrot' })).content[0]!.text).toContain('Bananenbrot');
  });
});
