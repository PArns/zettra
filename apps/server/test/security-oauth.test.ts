import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { setupTestApp } from './helpers.js';

// Audit M3: the Google OAuth state was not bound to the session — an attacker started the flow
// and a victim (another user, another tenant) completing the consent attached the victim's
// mailbox to the attacker's tenant.
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let mock: Server;
const CODE = 'aaaa-bbbb-eeee';

beforeAll(async () => {
  mock = createServer((_q, r) => {
    const idTok = 'x.' + Buffer.from(JSON.stringify({ email: 'victim@gmail.test' })).toString('base64url') + '.y';
    r.setHeader('content-type', 'application/json');
    r.end(JSON.stringify({ access_token: 'at', refresh_token: 'VICTIM-REFRESH', expires_in: 3600, id_token: idTok }));
  });
  await new Promise<void>((ok) => mock.listen(0, '127.0.0.1', ok));
  ({ ctx, actor, close } = await setupTestApp('sec_oauth', { ZETTRA_AUTH: 'on', ZETTRA_SETUP_CODE: CODE, GOOGLE_API_BASE: `http://127.0.0.1:${(mock.address() as AddressInfo).port}` }));
});
afterAll(async () => {
  await close?.();
  await new Promise<void>((r) => mock?.close(() => r()));
});

const call = async (m: string, p: string, body?: unknown, cookie?: string) => {
  const r = await createApi(ctx, actor).request(`http://localhost${p}`, { method: m, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, text: await r.text(), cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '', loc: r.headers.get('location') };
};

describe('M3: OAuth state is bound to the browser and the person who started it', () => {
  it('the PoC: a victim completing the attacker’s consent link gets no account into the attacker’s tenant', async () => {
    const S = (await call('POST', '/api/auth/setup', { code: CODE, email: 'super@x.test', password: 'superpass-123' })).cookie;
    await call('PUT', '/api/admin/google', { clientId: 'client-id-123456', clientSecret: 'secret' }, S);
    await call('POST', '/api/account/users', { email: 'member@x.test', password: 'memberpass-1', role: 'member' }, S);
    const t = JSON.parse((await call('POST', '/api/admin/tenants', { name: 'Victim household', ownerEmail: 'victim@y.test' }, S)).text) as { inviteLink: string };
    const V = (await call('POST', '/api/auth/accept', { token: t.inviteLink.split('#token=')[1], password: 'victimpass-1' })).cookie;
    const M = (await call('POST', '/api/auth/login', { email: 'member@x.test', password: 'memberpass-1' })).cookie;

    const start = await call('POST', '/api/oauth/google/start', { mail: true, calendar: false, name: 'stolen' }, M);
    expect(start.cookie).toMatch(/^zettra_oauth=/);
    const state = new URL((JSON.parse(start.text) as { url: string }).url).searchParams.get('state')!;

    // Victim's browser: no state cookie.
    const cb = await call('GET', `/api/oauth/google/callback?code=victim-code&state=${state}`, undefined, V);
    expect(cb.loc).toMatch(/google=error/);
    // Even with the attacker's cookie copied over, the session must be the one that started it.
    const cb2 = await call('GET', `/api/oauth/google/callback?code=victim-code&state=${state}`, undefined, `${V}; ${start.cookie}`);
    expect(cb2.loc).toMatch(/google=error/);
    expect(JSON.parse((await call('GET', '/api/accounts', undefined, M)).text)).toEqual([]);
    expect(JSON.parse((await call('GET', '/api/accounts', undefined, V)).text)).toEqual([]);

    // The attacker's state was single use: consumed by the failed attempt.
    const again = await call('GET', `/api/oauth/google/callback?code=victim-code&state=${state}`, undefined, `${M}; ${start.cookie}`);
    expect(again.loc).toMatch(/google=error/);

    // The legitimate flow (same browser, same person) still works.
    const own = await call('POST', '/api/oauth/google/start', { mail: true, calendar: false }, M);
    const ownState = new URL((JSON.parse(own.text) as { url: string }).url).searchParams.get('state')!;
    const ok = await call('GET', `/api/oauth/google/callback?code=c&state=${ownState}`, undefined, `${M}; ${own.cookie}`);
    expect(ok.loc).toBe('/connections?google=connected');
  });
});
