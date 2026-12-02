import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { newId, withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ingest } from '../src/services/ingest.js';
import { exportZip, getQuarantined, listQuarantine, purge, quarantineCount, release, rescan, sourceKind } from '../src/services/quarantine.js';
import { accountUsage } from '../src/services/quota.js';
import { makeEml, setupTestApp } from './helpers.js';

let ctx: AppContext;
let owner: Actor;
let close: () => Promise<void>;
const ADMIN = { admin: true, superadmin: false };
const SUPER = { admin: true, superadmin: true };
const MEMBER = { admin: false, superadmin: false };
const EXE = new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]);

beforeAll(async () => {
  ({ ctx, actor: owner, close } = await setupTestApp('quarantine'));
});
afterAll(async () => close?.());

async function drop(a: Actor, bytes: Uint8Array, filename: string) {
  const r = await ingest(ctx, a, { bytes, filename, source: 'upload' });
  await runPipeline(ctx, a.tenantId, r.nodeId);
  return r.nodeId;
}
async function member(tenant: Actor = owner): Promise<Actor> {
  const id = newId();
  await withTenant(ctx.db, asSystem(tenant.tenantId), (tx) => tx.insertInto('app_user').values({ id, tenant_id: tenant.tenantId, email: `${id}@example.org`, role: 'member' }).execute());
  return { ...tenant, userId: id };
}

describe('quarantine', () => {
  let mine = '';
  let theirs = '';
  let ana: Actor;

  it('lists blocked files with source and reasons: admins see the tenant, people their own, nobody another tenant', async () => {
    ana = await member();
    mine = await drop(owner, EXE, 'Rechnung.pdf.exe');
    theirs = await drop(ana, EXE.slice().fill(0x41, 6), 'Foto.jpg.scr');
    const mail = await drop(ana, makeEml({ subject: 'Ihre Rechnung', body: 'Anbei.', messageId: '<q@example.com>', attachment: { name: 'Rechnung.pdf.js', content: 'var x = 1;' } }), 'mail.eml');
    const att = (await ctx.db.selectFrom('edge').select('src').where('dst', '=', mail).where('kind', '=', 'attachment_of').executeTakeFirstOrThrow()).src;
    await runPipeline(ctx, owner.tenantId, att);

    const all = await listQuarantine(ctx, owner, ADMIN);
    expect(all.map((x) => x.id).sort()).toEqual([mine, theirs, att].sort());
    const fromMail = all.find((x) => x.id === att)!;
    expect([fromMail.source, fromMail.parent?.type, fromMail.parent?.title, fromMail.parent?.from]).toEqual(['email', 'email', 'Ihre Rechnung', 'Max Muster']);
    const exe = all.find((x) => x.id === mine)!;
    expect(exe.flags).toEqual(expect.arrayContaining(['double_extension']));
    expect(exe.reasons.length).toBeGreaterThan(0);
    expect([exe.source, exe.sizeBytes, exe.sha256?.length, exe.canRelease]).toEqual(['upload', 8, 64, true]);

    expect((await listQuarantine(ctx, ana, MEMBER)).map((x) => x.id).sort()).toEqual([theirs, att].sort());
    expect(await quarantineCount(ctx, ana, MEMBER)).toBe(2);
    expect(await getQuarantined(ctx, ana, MEMBER, mine)).toBeUndefined();

    const other = await createTenant(ctx.db, 'Fremd');
    await drop(other, EXE, 'Fremd.pdf.exe');
    expect((await listQuarantine(ctx, owner, SUPER)).some((x) => x.name === 'Fremd.pdf.exe')).toBe(false);
    expect(sourceKind('imap:abc')).toBe('connector');
  });

  it('rescan keeps a still-dangerous file blocked and lets a false positive go', async () => {
    expect(await rescan(ctx, owner, ADMIN, mine)).toEqual({ verdict: 'quarantined' });
    const text = await drop(owner, new TextEncoder().encode('Harmloser Brief'), 'brief.txt');
    // An old block (e.g. a scanner false positive of an earlier signature set).
    await withTenant(ctx.db, asSystem(owner.tenantId), (tx) => tx.updateTable('node').set({ security: 'quarantined', status: 'quarantined' }).where('id', '=', text).execute());
    expect(await rescan(ctx, owner, ADMIN, text)).toEqual({ verdict: 'clean' });
    const n = await ctx.db.selectFrom('node').select(['security', 'status']).where('id', '=', text).executeTakeFirstOrThrow();
    expect(n).toEqual({ security: 'clean', status: 'ingesting' });
    expect(await rescan(ctx, ana, MEMBER, mine)).toBeUndefined(); // not hers
  });

  it('release is for admins, a scanner hit only for super admins, and it is logged and reversible', async () => {
    expect(await release(ctx, ana, MEMBER, theirs)).toBe('forbidden');
    // Pretend a virus scanner identified it.
    await withTenant(ctx.db, asSystem(owner.tenantId), (tx) =>
      tx.updateTable('node').set({ props: JSON.stringify({ security: { verdict: 'quarantined', flags: [], reasons: ['virus: Eicar-Test-Signature'], av: { status: 'infected', signature: 'Eicar-Test-Signature', engine: 'clamav' } } }) as never }).where('id', '=', theirs).execute(),
    );
    expect((await getQuarantined(ctx, owner, ADMIN, theirs))!.canRelease).toBe(false);
    expect(await release(ctx, owner, ADMIN, theirs)).toBe('forbidden');
    expect(await release(ctx, owner, SUPER, theirs)).toBe('ok');
    const log = await ctx.db.selectFrom('feedback').select(['user_id', 'verdict', 'note', 'created_at']).where('target_id', '=', theirs).execute();
    expect(log).toEqual([expect.objectContaining({ user_id: owner.userId, verdict: 'released', note: expect.stringContaining('Eicar-Test-Signature') })]);
    expect(await quarantineCount(ctx, owner, ADMIN)).toBe(2);
    // Reversible: blocked again through the file's security action.
    const res = await createApi(ctx, owner).request(`/api/nodes/${theirs}/security`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'quarantine' }) });
    expect(res.status).toBe(200);
    expect(await quarantineCount(ctx, owner, ADMIN)).toBe(3);
  });

  it('admins take a blocked file out as a password ZIP that standard unzip opens; logged', async () => {
    const { execFileSync } = await import('node:child_process');
    const { mkdtemp, writeFile } = await import('node:fs/promises');
    const { tmpdir } = await import('node:os');
    const { join } = await import('node:path');
    expect(await exportZip(ctx, ana, MEMBER, mine)).toBe('forbidden');
    expect(await exportZip(ctx, owner, ADMIN, newId())).toBe('not_found');
    const res = await createApi(ctx, owner).request(`/api/quarantine/${mine}/zip`, { method: 'POST' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/zip');
    expect(res.headers.get('content-disposition')).toContain('Rechnung.pdf.exe.zip');
    const password = res.headers.get('x-zip-password')!;
    expect(password).toMatch(/^[A-Za-z2-9]{16}$/);
    const zip = Buffer.from(await res.arrayBuffer());
    // The file's bytes are not readable in the ZIP (encrypted, so no scanner matches on them).
    expect(zip.includes(Buffer.from(EXE))).toBe(false);
    const file = join(await mkdtemp(join(tmpdir(), 'zettra-zip-')), 'q.zip');
    await writeFile(file, zip);
    let unzip = true;
    try {
      execFileSync('unzip', ['-v'], { stdio: 'ignore' });
    } catch {
      unzip = false; // no unzip on this machine: the format is still checked above
    }
    if (unzip) {
      expect(new Uint8Array(execFileSync('unzip', ['-p', '-P', password, file, 'Rechnung.pdf.exe']))).toEqual(EXE);
      expect(() => execFileSync('unzip', ['-p', '-P', 'falsch', file], { stdio: 'pipe' })).toThrow();
    }
    const log = await ctx.db.selectFrom('feedback').select(['user_id', 'verdict', 'note']).where('target_id', '=', mine).where('verdict', '=', 'downloaded').execute();
    expect(log).toEqual([expect.objectContaining({ user_id: owner.userId, note: expect.stringContaining('Rechnung.pdf.exe') })]);
    // Still blocked: taking it out changes nothing about the file.
    expect((await getQuarantined(ctx, owner, ADMIN, mine))?.id).toBe(mine);
  });

  it('delete for good removes the node and frees the quota', async () => {
    const before = await accountUsage(ctx, owner);
    expect(await purge(ctx, ana, MEMBER, mine)).toBe(false);
    expect(await purge(ctx, owner, ADMIN, mine)).toBe(true);
    expect(await ctx.db.selectFrom('node').select('id').where('id', '=', mine).executeTakeFirst()).toBeUndefined();
    const after = await accountUsage(ctx, owner);
    expect([before.usedBytes - after.usedBytes, before.usedDocs - after.usedDocs]).toEqual([8, 1]);
    expect((await ctx.db.selectFrom('feedback').select('verdict').where('target_id', '=', mine).execute()).map((f) => f.verdict)).toContain('purged');
  });

  it('the API: list, count, confirm required for release and delete', async () => {
    const api = createApi(ctx, owner);
    expect(((await (await api.request('/api/quarantine/count')).json()) as { count: number }).count).toBe(2);
    const list = (await (await api.request('/api/quarantine')).json()) as { admin: boolean; items: Array<{ id: string }> };
    expect(list.admin).toBe(true); // no login: the single user administers
    const id = list.items[0]!.id;
    const post = (path: string, body: unknown, method = 'POST') => api.request(path, { method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await post(`/api/quarantine/${id}/release`, {})).status).toBe(400);
    expect((await post(`/api/quarantine/${id}`, {}, 'DELETE')).status).toBe(400);
    expect((await post(`/api/quarantine/${id}`, { confirm: true }, 'DELETE')).status).toBe(200);
    expect((await post(`/api/quarantine/${id}/rescan`, {})).status).toBe(404);
  });
});
