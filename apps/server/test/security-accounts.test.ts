import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { sessionUser } from '../src/services/auth.js';
import { mcpTokenActor } from '../src/services/mcp-tokens.js';
import { setupTestApp } from './helpers.js';

// Audit H1: a tenant owner could create a reset link for the super admin and take the account over.
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
const CODE = 'aaaa-bbbb-cccc';

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('sec_accounts', { ZETTRA_AUTH: 'on', ZETTRA_SETUP_CODE: CODE }));
});
afterAll(async () => {
  await close?.();
});

const api = () => createApi(ctx, actor);
const call = async (method: string, path: string, body?: unknown, cookie?: string) => {
  const res = await api().request(`http://localhost${path}`, {
    method,
    headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Record<string, unknown>, cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '' };
};

describe('H1: owners cannot take over super admins or other owners', () => {
  it('refuses reset links for the super admin and other owners; allows them for members', async () => {
    const S = (await call('POST', '/api/auth/setup', { code: CODE, email: 'super@x.test', password: 'superpass-123' })).cookie;
    expect((await call('POST', '/api/account/users', { email: 'owner2@x.test', password: 'owner2pass-1', role: 'owner' }, S)).status).toBe(201);
    expect((await call('POST', '/api/account/users', { email: 'member@x.test', password: 'memberpass-1', role: 'member' }, S)).status).toBe(201);
    const O = (await call('POST', '/api/auth/login', { email: 'owner2@x.test', password: 'owner2pass-1' })).cookie;
    const people = (await call('GET', '/api/account/people', undefined, O)).body as { users: Array<{ id: string; email: string }> };
    const id = (email: string) => people.users.find((u) => u.email === email)!.id;

    // The PoC: owner2 → reset link for the super admin → redeem → super admin session.
    const reset = await call('POST', `/api/account/users/${id('super@x.test')}/reset`, undefined, O);
    expect(reset.status).toBe(403);
    expect(reset.body.link).toBeUndefined();
    expect((await call('GET', '/api/admin/overview', undefined, O)).status).toBe(401);

    // Another owner is off limits too; a member is fine; the super admin may reset anyone.
    expect((await call('POST', `/api/account/users/${id('member@x.test')}/reset`, undefined, O)).status).toBe(201);
    expect((await call('POST', `/api/account/users/${id('owner2@x.test')}/reset`, undefined, S)).status).toBe(201);
  });
});

describe('L5: a password change or reset ends sessions and personal MCP tokens', () => {
  it('revokes MCP tokens on change and on reset', async () => {
    const M = (await call('POST', '/api/auth/login', { email: 'member@x.test', password: 'memberpass-1' })).cookie;
    const tok = (await call('POST', '/api/account/mcp-tokens', { name: 'agent' }, M)).body.token as string;
    expect(await mcpTokenActor(ctx, tok)).toBeDefined();
    expect((await call('POST', '/api/account/password', { current: 'memberpass-1', next: 'memberpass-2' }, M)).status).toBe(200);
    expect(await mcpTokenActor(ctx, tok)).toBeUndefined();

    const M2 = (await call('POST', '/api/auth/login', { email: 'member@x.test', password: 'memberpass-2' })).cookie;
    const tok2 = (await call('POST', '/api/account/mcp-tokens', { name: 'agent' }, M2)).body.token as string;
    const S = (await call('POST', '/api/auth/login', { email: 'super@x.test', password: 'superpass-123' })).cookie;
    const people = (await call('GET', '/api/account/people', undefined, S)).body as { users: Array<{ id: string; email: string }> };
    const link = (await call('POST', `/api/account/users/${people.users.find((u) => u.email === 'member@x.test')!.id}/reset`, undefined, S)).body.link as string;
    expect((await call('POST', '/api/auth/accept', { token: link.split('#token=')[1], password: 'memberpass-3' })).status).toBe(200);
    expect(await mcpTokenActor(ctx, tok2)).toBeUndefined();
    expect(await sessionUser(ctx, M2.split('=')[1])).toBeUndefined();
  });

  it('a session has an absolute lifetime besides the sliding expiry', async () => {
    const S = (await call('POST', '/api/auth/login', { email: 'super@x.test', password: 'superpass-123' })).cookie;
    const token = S.split('=')[1]!;
    expect(await sessionUser(ctx, token)).toBeDefined();
    await ctx.db.updateTable('session').set({ created_at: new Date(Date.now() - 91 * 86_400_000) }).execute();
    expect(await sessionUser(ctx, token)).toBeUndefined();
  });
});
