import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { thumbnail } from '../src/services/thumbs.js';
import { setupTestApp } from './helpers.js';

// Audit L4 (tenant-wide settings and other people's files writable by any member) and L6
// (thumbnails for unscanned files, SVG rasterised).
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
const CODE = 'aaaa-bbbb-ffff';
let O = '';
let M = '';

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('sec_roles', { ZETTRA_AUTH: 'on', ZETTRA_SETUP_CODE: CODE }));
  O = (await call('POST', '/api/auth/setup', { code: CODE, email: 'owner@x.test', password: 'ownerpass-123' })).cookie;
  await call('POST', '/api/account/users', { email: 'member@x.test', password: 'memberpass-1', role: 'member' }, O);
  M = (await call('POST', '/api/auth/login', { email: 'member@x.test', password: 'memberpass-1' })).cookie;
});
afterAll(async () => {
  await close?.();
});

async function call(method: string, path: string, body?: unknown, cookie?: string) {
  const res = await createApi(ctx, actor).request(`http://localhost${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown>, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
}

describe('L4: tenant-wide settings need an owner', () => {
  it('members get 403, owners get through', async () => {
    const tag = (await call('POST', '/api/supertags', { name: 'Vertrag' }, O)).body.id as string;
    const routes: Array<[string, string, unknown?]> = [
      ['PUT', '/api/settings/meetings', { speakerRecognition: true }],
      ['POST', '/api/domains/choose', { keys: [], newTitles: ['Hobby'] }],
      ['POST', '/api/domains/learn', { assignments: [] }],
      ['POST', '/api/domains/reclassify'],
      ['PATCH', '/api/domains/hobby/rules', { keywords: ['x'] }],
      ['POST', '/api/cases/rebuild'],
      ['DELETE', `/api/supertags/${tag}`],
      ['GET', '/api/debug/jobs'],
      ['GET', '/api/debug/model-runs'],
    ];
    for (const [m, p, b] of routes) expect((await call(m, p, b, M)).status, `${m} ${p}`).toBe(403);
    for (const [m, p, b] of routes) expect((await call(m, p, b, O)).status, `${m} ${p}`).toBeLessThan(400);
  });

  it("reprocess and security decisions: own files or an owner; quarantined files only via the quarantine", async () => {
    const ownersNote = (await call('POST', '/api/inbox/note', { text: 'Notiz der Eigentümerin' }, O)).body.nodeId as string;
    const membersNote = (await call('POST', '/api/inbox/note', { text: 'Notiz des Mitglieds' }, M)).body.nodeId as string;
    expect((await call('POST', `/api/nodes/${ownersNote}/reprocess`, undefined, M)).status).toBe(403);
    expect((await call('POST', `/api/nodes/${ownersNote}/security`, { action: 'quarantine' }, M)).status).toBe(403);
    expect((await call('POST', `/api/nodes/${membersNote}/reprocess`, undefined, M)).status).toBe(202);
    expect((await call('POST', `/api/nodes/${ownersNote}/reprocess`, undefined, O)).status).toBe(202);
    expect((await call('POST', `/api/nodes/${membersNote}/security`, { action: 'quarantine' }, M)).status).toBe(200);
    // Reprocess must not re-scan (and maybe clear) a blocked file outside the quarantine's rules.
    expect((await call('POST', `/api/nodes/${membersNote}/reprocess`, undefined, O)).status).toBe(409);
    // The password-ZIP export of a blocked file is an admin's.
    expect((await call('POST', `/api/quarantine/${membersNote}/zip`, undefined, M)).status).toBe(403);
  });
});

describe('L6: thumbnails only for clean files, never SVG', () => {
  it('no preview for unscanned files or SVG (also when it claims to be a PNG)', async () => {
    const png = await sharp({ create: { width: 200, height: 100, channels: 3, background: '#3366aa' } }).png().toBuffer();
    const form = new FormData();
    form.append('file', new File([new Uint8Array(png)], 'foto.png', { type: 'image/png' }));
    const up = (await (await createApi(ctx, actor).request('http://localhost/api/inbox', { method: 'POST', headers: { cookie: O }, body: form })).json()) as { results: Array<{ nodeId: string }> };
    const id = up.results[0]!.nodeId;
    await runPipeline(ctx, actor.tenantId, id);
    expect(await thumbnail(ctx, actor, id)).toBeDefined();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ security: 'unscanned' }).where('id', '=', id).execute());
    expect(await thumbnail(ctx, actor, id)).toBeUndefined();

    const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="100" height="100"><image xlink:href="file:///etc/passwd" width="100" height="100"/></svg>';
    const svgForm = new FormData();
    svgForm.append('file', new File([svg], 'harmless.png', { type: 'image/png' }));
    const s = (await (await createApi(ctx, actor).request('http://localhost/api/inbox', { method: 'POST', headers: { cookie: O }, body: svgForm })).json()) as { results: Array<{ nodeId: string }> };
    const svgId = s.results[0]!.nodeId;
    await runPipeline(ctx, actor.tenantId, svgId);
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ security: 'clean', mime: 'image/png', content_kind: 'image' }).where('id', '=', svgId).execute());
    expect(await thumbnail(ctx, actor, svgId)).toBeUndefined();
  });
});
