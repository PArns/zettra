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

  it('the time zone follows the browser until the person fixes one (and back to automatic)', async () => {
    type Tz = { timezone: string | null; timezoneAuto: boolean };
    const tz = async () => ((await (await api().request('/api/auth/status', { headers: { cookie: owner } })).json()) as { user: Tz }).user;
    expect(await tz()).toMatchObject({ timezoneAuto: true });
    await api().request('/api/account/profile', send('PATCH', { timezone: 'Asia/Tokyo', timezoneAuto: false }, owner));
    expect(await tz()).toMatchObject({ timezone: 'Asia/Tokyo', timezoneAuto: false });
    expect((await api().request('/api/account/profile', send('PATCH', { timezone: 'Nowhere/Land' }, owner))).status).toBe(400);
    await api().request('/api/account/profile', send('PATCH', { timezone: 'Europe/Berlin', timezoneAuto: true }, owner));
    expect(await tz()).toMatchObject({ timezone: 'Europe/Berlin', timezoneAuto: true });
  });

  it('the theme is saved with the account (null until chosen)', async () => {
    const theme = async () => ((await (await api().request('/api/auth/status', { headers: { cookie: owner } })).json()) as { user: { theme: string | null } }).user.theme;
    expect(await theme()).toBeNull();
    expect((await api().request('/api/account/profile', send('PATCH', { theme: 'light' }, owner))).status).toBe(200);
    expect(await theme()).toBe('light');
    expect((await api().request('/api/account/profile', send('PATCH', { theme: 'sepia' }, owner))).status).toBe(400);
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

  it('an instance from before 0016 that was never set up shows the assistant to its first owner (migration 0024)', async () => {
    const { readFile } = await import('node:fs/promises');
    const { newId, withTenant, asSystem } = await import('../src/db/db.js');
    const fix = await readFile(new URL('../migrations/0024_onboarding_backfill_fix.sql', import.meta.url), 'utf8');
    const backfill = (await ctx.db.selectFrom('schema_migration' as never).select('applied_at' as never).where('name' as never, '=', '0016_onboarding.sql' as never).executeTakeFirstOrThrow()) as { applied_at: Date };
    const first = actor.userId;
    const invited = newId();
    const state = async () =>
      withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('app_user').select(['id', 'onboarded_at']).where('id', 'in', [first, invited]).orderBy('created_at').execute());
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      await tx.insertInto('app_user').values({ id: invited, tenant_id: actor.tenantId, email: 'bo@example.org' }).execute();
    });
    // Exactly the backfill value (microseconds; a JS Date would round it).
    await sqlRun(`update app_user set onboarding_step = null, onboarded_at = (select applied_at from schema_migration where name = '0016_onboarding.sql') where id in ('${first}', '${invited}')`);
    await ctx.db.updateTable('tenant').set({ settings: JSON.stringify({}) as never }).where('id', '=', actor.tenantId).execute();
    const run = () => sqlRun(fix);
    // Content of the owner: they used Zettra, nothing changes.
    const noteId = newId();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.insertInto('node').values({ id: noteId, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: first, type: 'note', title: 'x', source: 'note', status: 'ready', props: '{}' as never }).execute(),
    );
    await run();
    expect((await state()).map((u) => u.onboarded_at)).toEqual([backfill.applied_at, backfill.applied_at]);
    // Without any content: the first owner gets the assistant, the invited person does not.
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.deleteFrom('node').where('id', '=', noteId).execute());
    await run();
    expect((await state()).map((u) => u.onboarded_at)).toEqual([null, backfill.applied_at]);
  });
});

async function sqlRun(text: string) {
  const { sql } = await import('kysely');
  await sql.raw(text).execute(ctx.db); // as the migrator (owner connection)
}
