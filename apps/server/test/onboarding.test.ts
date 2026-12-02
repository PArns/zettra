import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { setSuperadmin } from '../src/services/auth.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
const CODE = 'abcd-1234-efgh';

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('onboarding', { ZETTRA_AUTH: 'on', ZETTRA_SETUP_CODE: CODE }));
});
afterAll(async () => {
  await close?.();
});

const api = () => createApi(ctx, actor);
const send = (method: string, body: unknown, cookie: string) => ({ method, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(body) });
type Me = { user: { onboardedAt: string | null; onboardingStep: string | null } };

describe('setup assistant', () => {
  let owner = '';
  const me = async () => ((await (await api().request('/api/auth/status', { headers: { cookie: owner } })).json()) as Me).user;

  it('a new person starts with the assistant open; the step and "done" are saved per person', async () => {
    const res = await api().request('/api/auth/setup', send('POST', { code: CODE, email: 'ana@example.org', password: 'correct horse battery' }, ''));
    expect(res.status).toBe(201);
    owner = res.headers.get('set-cookie')!.split(';')[0]!;
    expect(await me()).toMatchObject({ onboardedAt: null, onboardingStep: null });

    expect((await api().request('/api/account/profile', send('PATCH', { onboardingStep: 'about' }, owner))).status).toBe(200);
    expect(await me()).toMatchObject({ onboardedAt: null, onboardingStep: 'about' });

    // Put aside: done for now, but the step stays so it can be resumed.
    await api().request('/api/account/profile', send('PATCH', { onboarded: true }, owner));
    const after = await me();
    expect(after.onboardedAt).not.toBeNull();
    expect(after.onboardingStep).toBe('about');

    expect((await api().request('/api/account/profile', send('PATCH', { onboardingStep: 'DROP TABLE' }, owner))).status).toBe(400);
  });

  it('everyone sees the AI status; only a super admin changes the policy or loads demo data', async () => {
    // The person who set up the instance operates it; take that away to see a plain owner.
    await setSuperadmin(ctx, 'ana@example.org', false);
    const status = (await (await api().request('/api/ai', { headers: { cookie: owner } })).json()) as { policy: string; canChange: boolean; local: { configured: boolean } };
    expect(status).toMatchObject({ canChange: false });
    expect(['local_only', 'cloud_allowed']).toContain(status.policy);
    expect((await api().request('/api/ai/policy', send('PUT', { policy: 'cloud_allowed' }, owner))).status).toBe(403);
    expect((await api().request('/api/demo', send('POST', {}, owner))).status).toBe(403);

    await setSuperadmin(ctx, 'ana@example.org', true);
    expect(((await (await api().request('/api/ai', { headers: { cookie: owner } })).json()) as { canChange: boolean }).canChange).toBe(true);
    const put = await api().request('/api/ai/policy', send('PUT', { policy: 'local_only' }, owner));
    expect(await put.json()).toEqual({ policy: 'local_only' });
    expect(ctx.platform.policyFor(actor.tenantId)).toBe('local_only');
    expect((await api().request('/api/ai/policy', send('PUT', { policy: 'anything' }, owner))).status).toBe(400);
  });
});
