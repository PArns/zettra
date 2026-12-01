import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { addUser } from '../src/services/auth.js';
import { ingest } from '../src/services/ingest.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
const CODE = 'abcd-1234-efgh';

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('auth', { ZETTRA_AUTH: 'on', ZETTRA_SETUP_CODE: CODE, TRUST_PROXY: 'true' }));
});
afterAll(async () => {
  await close?.();
});

const api = () => createApi(ctx, actor);
const json = (body: unknown, cookie?: string, extra: Record<string, string> = {}) => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...extra },
  body: JSON.stringify(body),
});
const cookieOf = (res: Response) => res.headers.get('set-cookie')?.split(';')[0] ?? '';

describe('login', () => {
  let owner = '';

  it('everything but status/login/setup needs a session; setup needs the code from the log', async () => {
    expect((await api().request('/api/tasks')).status).toBe(401);
    expect((await api().request('/api/nodes/00000000-0000-0000-0000-000000000000/file')).status).toBe(401);
    const status = (await (await api().request('/api/auth/status')).json()) as { setupRequired: boolean; user: unknown };
    expect(status).toMatchObject({ setupRequired: true, user: null });

    expect((await api().request('/api/auth/setup', json({ code: 'wrong-code-0000', email: 'alex@example.org', password: 'correct horse battery' }))).status).toBe(403);
    expect((await api().request('/api/auth/setup', json({ code: CODE, email: 'alex@example.org', password: 'short' }))).status).toBe(400);
    const res = await api().request('/api/auth/setup', json({ code: CODE, email: 'Alex@Example.org', password: 'correct horse battery', displayName: 'Alex' }));
    expect(res.status).toBe(201);
    owner = cookieOf(res);
    expect(owner).toMatch(/^zettra_session=/);
    expect(res.headers.get('set-cookie')).toMatch(/HttpOnly/i);
    expect(res.headers.get('set-cookie')).toMatch(/SameSite=Lax/i);
    // Setup cannot be repeated.
    expect((await api().request('/api/auth/setup', json({ code: CODE, email: 'eve@example.org', password: 'another long password' }))).status).toBe(404);
  });

  it('the language is a user setting: saved per person, used for generated text on every device', async () => {
    expect((await api().request('/api/account/profile', { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: owner }, body: JSON.stringify({ locale: 'en' }) })).status).toBe(200);
    const me = (await (await api().request('/api/auth/status', { headers: { cookie: owner } })).json()) as { user: { locale: string } };
    expect(me.user.locale).toBe('en');
    const brief = (await (await api().request('/api/brief', { headers: { cookie: owner, 'accept-language': 'de-DE' } })).json()) as { text: string };
    expect(brief.text).toMatch(/Today is/);
    await api().request('/api/account/profile', { method: 'PATCH', headers: { 'content-type': 'application/json', cookie: owner }, body: JSON.stringify({ locale: null }) });
  });

  it('a session acts as its user; logout ends it', async () => {
    expect((await api().request('/api/tasks', { headers: { cookie: owner } })).status).toBe(200);
    const me = (await (await api().request('/api/auth/status', { headers: { cookie: owner } })).json()) as { user: { email: string; role: string } };
    expect(me.user).toMatchObject({ email: 'alex@example.org', role: 'owner' });
    const login = await api().request('/api/auth/login', json({ email: 'alex@example.org', password: 'correct horse battery' }));
    const second = cookieOf(login);
    expect((await api().request('/api/auth/logout', json({}, second))).status).toBe(200);
    expect((await api().request('/api/tasks', { headers: { cookie: second } })).status).toBe(401);
    expect((await api().request('/api/tasks', { headers: { cookie: owner } })).status).toBe(200);
  });

  it('refuses cross-origin writes even with a valid session', async () => {
    const res = await api().request('/api/inbox/note', json({ text: 'x' }, owner, { origin: 'https://evil.example' }));
    expect(res.status).toBe(403);
    expect((await api().request('http://localhost/api/inbox/note', json({ text: 'Notiz' }, owner, { origin: 'http://localhost' }))).status).toBe(201);
  });

  it('owners add users; members cannot; a password change ends other sessions', async () => {
    const add = await api().request('/api/account/users', json({ email: 'kim@example.org', password: 'kims long password', role: 'member' }, owner));
    expect(add.status).toBe(201);
    const kim = cookieOf(await api().request('/api/auth/login', json({ email: 'kim@example.org', password: 'kims long password' })));
    expect((await api().request('/api/tasks', { headers: { cookie: kim } })).status).toBe(200);
    expect((await api().request('/api/account/users', json({ email: 'x@example.org', password: 'xxxxxxxxxxxx' }, kim))).status).toBe(403);

    const kim2 = cookieOf(await api().request('/api/auth/login', json({ email: 'kim@example.org', password: 'kims long password' })));
    const changed = await api().request('/api/account/password', json({ current: 'kims long password', next: 'kims new long password' }, kim));
    expect(changed.status).toBe(200);
    expect((await api().request('/api/tasks', { headers: { cookie: kim2 } })).status).toBe(401);
    expect((await api().request('/api/tasks', { headers: { cookie: cookieOf(changed) } })).status).toBe(200);
  });

  it('invitation links: the invitee chooses the password; links are single-use', async () => {
    const res = await api().request('/api/account/invites', json({ email: 'sam@example.org', role: 'member', displayName: 'Sam' }, owner));
    expect(res.status).toBe(201);
    const { link } = (await res.json()) as { link: string };
    expect(link).toMatch(/\/accept#token=/);
    const token = link.split('#token=')[1]!;
    const info = (await (await api().request('/api/auth/link', json({ token }))).json()) as { purpose: string; email: string };
    expect(info).toMatchObject({ purpose: 'invite', email: 'sam@example.org' });
    const people = (await (await api().request('/api/account/people', { headers: { cookie: owner } })).json()) as { invites: Array<{ email: string }> };
    expect(people.invites.map((i) => i.email)).toContain('sam@example.org');

    const accepted = await api().request('/api/auth/accept', json({ token, password: 'sams own password' }));
    expect(accepted.status).toBe(200);
    expect((await api().request('/api/tasks', { headers: { cookie: cookieOf(accepted) } })).status).toBe(200);
    expect((await api().request('/api/auth/accept', json({ token, password: 'another password!' }))).status).toBe(404);
    expect((await api().request('/api/auth/login', json({ email: 'sam@example.org', password: 'sams own password' }))).status).toBe(200);
  });

  it('reset links set a new password and end the old sessions; operators can reset a locked-out owner', async () => {
    const people = (await (await api().request('/api/account/people', { headers: { cookie: owner } })).json()) as { users: Array<{ id: string; email: string }> };
    const sam = people.users.find((u) => u.email === 'sam@example.org')!;
    const samSession = cookieOf(await api().request('/api/auth/login', json({ email: 'sam@example.org', password: 'sams own password' })));
    const r = (await (await api().request(`/api/account/users/${sam.id}/reset`, json({}, owner))).json()) as { link: string };
    await api().request('/api/auth/accept', json({ token: r.link.split('#token=')[1]!, password: 'sams new password' }));
    expect((await api().request('/api/tasks', { headers: { cookie: samSession } })).status).toBe(401);
    expect((await api().request('/api/auth/login', json({ email: 'sam@example.org', password: 'sams new password' }))).status).toBe(200);
    // Members cannot create links.
    const samNow = cookieOf(await api().request('/api/auth/login', json({ email: 'sam@example.org', password: 'sams new password' })));
    expect((await api().request('/api/account/invites', json({ email: 'x@example.org' }, samNow))).status).toBe(403);
  });

  it('the setup account is super admin: admin API and demo seeding with the session, members are refused', async () => {
    const status = (await (await api().request('/api/auth/status', { headers: { cookie: owner } })).json()) as { user: { superadmin: boolean } };
    expect(status.user.superadmin).toBe(true);
    expect((await api().request('/api/admin/overview', { headers: { cookie: owner } })).status).toBe(200);
    expect((await api().request('/api/admin/overview')).status).toBe(401);
    const sam = cookieOf(await api().request('/api/auth/login', json({ email: 'sam@example.org', password: 'sams new password' })));
    expect((await api().request('/api/admin/overview', { headers: { cookie: sam } })).status).toBe(401);
    // Cookie-authenticated admin writes are bound to the origin too.
    expect((await api().request('/api/admin/tenants', json({ name: 'X' }, owner, { origin: 'https://evil.example' }))).status).toBe(403);

    const created = await api().request('/api/admin/tenants', json({ name: 'Demo GmbH', ownerEmail: 'chef@demo.example', demo: true }, owner));
    expect(created.status).toBe(201);
    const t = (await created.json()) as { id: string; inviteLink: string; seeded: number };
    expect(t.seeded).toBeGreaterThan(5);
    expect(t.inviteLink).toMatch(/\/accept#token=/);
    const again = (await (await api().request(`/api/admin/tenants/${t.id}/seed`, json({}, owner))).json()) as { skipped: boolean };
    expect(again.skipped).toBe(true);

    // The invited owner signs in and finds the demo data — in their tenant only.
    const accepted = await api().request('/api/auth/accept', json({ token: t.inviteLink.split('#token=')[1]!, password: 'chefs long password' }));
    const chef = cookieOf(accepted);
    const tasks = (await (await api().request('/api/tasks', { headers: { cookie: chef } })).json()) as unknown[];
    expect(tasks.length).toBeGreaterThan(0);
    const ownTasks = (await (await api().request('/api/tasks', { headers: { cookie: owner } })).json()) as Array<{ title: string }>;
    expect(ownTasks.some((x) => /Stadtwerke/.test(x.title))).toBe(false);
  });

  it('a user of another tenant never sees this tenant’s documents', async () => {
    const note = await ingest(ctx, actor, { bytes: new TextEncoder().encode('Geheime Notiz Alpha'), filename: 'a.md', source: 'note', type: 'note' });
    const other = await createTenant(ctx.db, 'Andere Firma');
    await addUser(ctx, other, { email: 'bob@other.example', password: 'bobs long password', role: 'owner' });
    const bob = cookieOf(await api().request('/api/auth/login', json({ email: 'bob@other.example', password: 'bobs long password' })));
    expect((await api().request(`/api/nodes/${note.nodeId}`, { headers: { cookie: bob } })).status).toBe(404);
    // Bob sees his own tenant's built-in topics and domains, but none of Alex's content.
    const list = (await (await api().request('/api/nodes', { headers: { cookie: bob } })).json()) as Array<{ id: string; type: string }>;
    expect(list.some((n) => n.id === note.nodeId || n.type === 'note')).toBe(false);
    const search = (await (await api().request('/api/search?q=Geheime%20Notiz', { headers: { cookie: bob } })).json()) as { hits: unknown[] };
    expect(search.hits).toHaveLength(0);
    expect((await api().request(`/api/nodes/${note.nodeId}`, { headers: { cookie: owner } })).status).toBe(200);
  });

  it('throttles repeated wrong passwords', async () => {
    let last = 0;
    for (let i = 0; i < 11; i++) last = (await api().request('/api/auth/login', json({ email: 'alex@example.org', password: `wrong-${i}` }))).status;
    expect(last).toBe(429);
  });

  it('behind a proxy, failed logins from one client do not lock out the others', async () => {
    const from = (ip: string, email: string, password: string) =>
      api().request('/api/auth/login', json({ email, password }, undefined, { 'x-forwarded-for': `${ip}, 10.0.0.1` }));
    let last = 0;
    for (let i = 0; i < 52; i++) last = (await from('203.0.113.7', `nobody${i}@example.org`, 'wrong password')).status;
    expect(last).toBe(429);
    expect((await from('198.51.100.20', 'kim@example.org', 'kims new long password')).status).toBe(200);
  });

  it('an unparsable Origin (e.g. "null") is refused, not a server error', async () => {
    expect((await api().request('/api/inbox/note', json({ text: 'x' }, owner, { origin: 'null' }))).status).toBe(403);
  });
});
