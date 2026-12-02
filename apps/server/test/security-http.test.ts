import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { CSP } from '../src/api/http-guards.js';
import type { Actor, AppContext } from '../src/context.js';
import { recordFailure, throttled } from '../src/services/auth.js';
import { setupTestApp } from './helpers.js';

// Audit M5 (login throttling bypass), M6 (no body limit), L1 (security headers), L8 (non-JSON → 500).
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
const CODE = 'aaaa-bbbb-dddd';

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('sec_http', { ZETTRA_AUTH: 'on', ZETTRA_SETUP_CODE: CODE, TRUST_PROXY: 'true', MAX_UPLOAD_MB: '1' }));
});
afterAll(async () => {
  await close?.();
});

const api = () => createApi(ctx, actor);
const post = (path: string, body: string, headers: Record<string, string> = {}) =>
  api().request(`http://localhost${path}`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body });

describe('M5: login throttling', () => {
  let owner = '';
  beforeAll(async () => {
    const res = await post('/api/auth/setup', JSON.stringify({ code: CODE, email: 'owner@x.test', password: 'ownerpass-123' }));
    owner = res.headers.get('set-cookie')!.split(';')[0]!;
    expect(owner).toMatch(/zettra_session=/);
  });

  it('a client-chosen left-most X-Forwarded-For entry does not escape the per-IP limit', async () => {
    let last = 0;
    for (let i = 0; i < 52; i++) {
      last = (await post('/api/auth/login', JSON.stringify({ email: `nobody${i}@x.test`, password: 'wrong' }), { 'x-forwarded-for': `10.1.${i}.1, 198.51.100.9` })).status;
    }
    expect(last).toBe(429);
  });

  it('flooding the counter table with other keys does not reset an account lockout', () => {
    for (let i = 0; i < 10; i++) recordFailure('email:victim@x.test');
    expect(throttled('email:victim@x.test')).toBe(true);
    for (let i = 0; i < 10_050; i++) recordFailure(`ip:203.0.${i >> 8}.${i & 255}`);
    expect(throttled('email:victim@x.test')).toBe(true);
  });

  it('made-up e-mails are not counted per account (no lockout table growth)', async () => {
    const r = await post('/api/auth/login', JSON.stringify({ email: 'ghost@x.test', password: 'wrong' }), { 'x-forwarded-for': '192.0.2.200' });
    expect(r.status).toBe(401);
    expect(throttled('email:ghost@x.test')).toBe(false);
  });
});

describe('L8: non-JSON bodies are a 400, not a 500', () => {
  it('auth routes answer 400 on a broken body', async () => {
    for (const path of ['/api/auth/login', '/api/auth/accept', '/api/auth/link']) {
      expect((await post(path, 'not json', { 'x-forwarded-for': '192.0.2.201' })).status).toBe(400);
    }
  });
});

describe('M6: body size limits', () => {
  it('auth routes take tiny bodies only', async () => {
    const big = JSON.stringify({ email: 'a@x.test', password: 'x'.repeat(40_000) });
    expect((await post('/api/auth/login', big, { 'x-forwarded-for': '192.0.2.202' })).status).toBe(413);
  });
  it('JSON routes are capped at 1 MB, uploads at MAX_UPLOAD_MB', async () => {
    const owner = (await post('/api/auth/login', JSON.stringify({ email: 'owner@x.test', password: 'ownerpass-123' }), { 'x-forwarded-for': '192.0.2.203' })).headers.get('set-cookie')!.split(';')[0]!;
    expect((await post('/api/tasks', JSON.stringify({ title: 'x'.repeat(2 * 1024 * 1024) }), { cookie: owner })).status).toBe(413);
    const form = new FormData();
    form.append('file', new File([new Uint8Array(3 * 1024 * 1024)], 'big.bin'));
    expect((await api().request('http://localhost/api/inbox', { method: 'POST', headers: { cookie: owner }, body: form })).status).toBe(413);
    // A streamed body without content-length is counted, too.
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(new Uint8Array(2 * 1024 * 1024));
        c.close();
      },
    });
    const res = await api().request('http://localhost/api/tasks', { method: 'POST', headers: { cookie: owner, 'content-type': 'application/json' }, body: stream, duplex: 'half' } as RequestInit);
    expect(res.status).toBe(413);
  });
});

describe('L1: security headers', () => {
  it('sets CSP, frame and referrer headers; HSTS only over https; route CSP wins', async () => {
    const res = await api().request('http://localhost/api/auth/status');
    expect(res.headers.get('content-security-policy')).toBe(CSP);
    expect(CSP).toContain("frame-ancestors 'none'");
    expect(CSP).not.toMatch(/script-src[^;]*'unsafe-inline'/);
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    expect(res.headers.get('strict-transport-security')).toBeNull();
    const https = await api().request('https://zettra.example/api/auth/status');
    expect(https.headers.get('strict-transport-security')).toMatch(/max-age=/);
  });
});
