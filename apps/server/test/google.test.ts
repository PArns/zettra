import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { listAccounts, loadAccount } from '../src/connectors/accounts.js';
import { mapGoogleEvent } from '../src/connectors/google.js';
import { syncAccount } from '../src/connectors/sync.js';
import { FEATURES, saveGroup } from '../src/services/groups.js';
import { accountUsage } from '../src/services/quota.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { setupTestApp } from './helpers.js';

const ADMIN = 'admin-token-0123456789abcdef';
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let fake: Server;
let base = '';

interface Mailbox {
  email: string;
  historyId: number;
  messages: Array<{ id: string; raw: string; labels: string[]; history: number }>;
  calendars: Record<string, unknown[]>;
}
const boxes: Record<string, Mailbox> = {};
const challenges = new Map<string, string>(); // code → code_challenge (recorded at the consent step)
const refreshTokens = new Map<string, string>(); // refresh → mailbox key

const iso = (min: number) => new Date(Date.now() + min * 60000).toISOString();
const raw = (from: string, subject: string, id: string, body = 'Hallo') =>
  Buffer.from([`From: ${from}`, `To: me@gmail.com`, `Subject: ${subject}`, `Message-ID: <${id}>`, `Date: ${new Date().toUTCString()}`, 'Content-Type: text/plain; charset=utf-8', '', body, ''].join('\r\n')).toString('base64url');

function mailbox(key: string, email: string): Mailbox {
  const shared = { id: 'evt-shared', iCalUID: 'shared@example.com', summary: 'Elternabend', start: { dateTime: iso(60 * 30) }, end: { dateTime: iso(60 * 31) }, organizer: { email: 'schule@example.com', displayName: 'Schule' } };
  return (boxes[key] = {
    email,
    historyId: 100,
    messages: [
      { id: `${key}-m1`, raw: raw('Anna <anna@acme.de>', `Projekt-Update ${key}`, `${key}-1@acme.de`, 'Status Projekt Atlas'), labels: ['INBOX'], history: 90 },
      { id: `${key}-m2`, raw: raw('Shop <deals@shop.de>', 'Sale!', `${key}-2@shop.de`), labels: ['INBOX', 'CATEGORY_PROMOTIONS'], history: 95 },
    ],
    calendars: {
      primary: [
        shared,
        { id: 'standup_1', iCalUID: 'standup@acme.de', recurringEventId: 'standup', summary: 'Daily', start: { dateTime: iso(60 * 20) }, end: { dateTime: iso(60 * 20 + 15) } },
        { id: 'x', iCalUID: 'gone@acme.de', status: 'cancelled', start: { dateTime: iso(60) } },
      ],
      'family@group.calendar.google.com': [shared, { id: 'zahnarzt', iCalUID: 'zahnarzt@example.com', summary: 'Zahnarzt', start: { date: iso(60 * 72).slice(0, 10) }, end: { date: iso(60 * 96).slice(0, 10) } }],
    },
  });
}

function startFake(): Promise<string> {
  fake = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const url = new URL(req.url ?? '/', 'http://x');
      const send = (status: number, data: unknown) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify(data));
      };
      if (url.pathname === '/token') {
        const p = new URLSearchParams(body);
        if (p.get('client_secret') !== 'google-secret-xyz') return send(401, { error: 'invalid_client' });
        if (p.get('grant_type') === 'authorization_code') {
          const code = p.get('code')!;
          const challenge = createHash('sha256').update(p.get('code_verifier') ?? '').digest('base64url');
          if (challenges.get(code) !== challenge) return send(400, { error: 'invalid_grant', error_description: 'PKCE mismatch' });
          const key = code.replace('code-', '');
          refreshTokens.set(`rt-${key}`, key);
          const idToken = `x.${Buffer.from(JSON.stringify({ email: boxes[key]!.email })).toString('base64url')}.y`;
          return send(200, { access_token: `at-${key}`, refresh_token: `rt-${key}`, expires_in: 3600, id_token: idToken });
        }
        const key = refreshTokens.get(p.get('refresh_token') ?? '');
        return key ? send(200, { access_token: `at-${key}`, expires_in: 3600 }) : send(400, { error: 'invalid_grant' });
      }
      const key = (req.headers.authorization ?? '').replace('Bearer at-', '');
      const box = boxes[key];
      if (!box) return send(401, { error: 'unauthenticated' });
      const p = url.pathname;
      if (p === '/gmail/v1/users/me/profile') return send(200, { emailAddress: box.email, historyId: String(box.historyId) });
      if (p === '/gmail/v1/users/me/messages') return send(200, { messages: box.messages.map((m) => ({ id: m.id })) });
      if (p === '/gmail/v1/users/me/history') {
        const since = Number(url.searchParams.get('startHistoryId'));
        const added = box.messages.filter((m) => m.history > since).map((m) => ({ messagesAdded: [{ message: { id: m.id } }] }));
        return send(200, { history: added, historyId: String(box.historyId) });
      }
      const msg = /^\/gmail\/v1\/users\/me\/messages\/(.+)$/.exec(p);
      if (msg) {
        const m = box.messages.find((x) => x.id === msg[1]);
        return m ? send(200, { id: m.id, raw: m.raw, labelIds: m.labels }) : send(404, {});
      }
      if (p === '/calendar/v3/users/me/calendarList') return send(200, { items: Object.keys(box.calendars).map((id) => ({ id, summary: id, selected: true })) });
      const cal = /^\/calendar\/v3\/calendars\/(.+)\/events$/.exec(p);
      if (cal) {
        if (url.searchParams.get('singleEvents') !== 'true') return send(400, { error: 'singleEvents required' });
        return send(200, { items: box.calendars[decodeURIComponent(cal[1]!)] ?? [] });
      }
      send(404, { error: 'not found' });
    });
  });
  return new Promise((r) => fake.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${(fake.address() as AddressInfo).port}`)));
}

async function drain() {
  for (let round = 0; round < 6; round++) {
    const pending = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('status', '=', 'ingesting').execute());
    if (!pending.length) return;
    for (const p of pending) await runPipeline(ctx, actor.tenantId, p.id);
  }
}

/** Simulates the browser: start → (Google consent records the PKCE challenge) → callback. */
async function connect(key: string, email: string, options: Record<string, unknown> = {}) {
  mailbox(key, email);
  const app = createApi(ctx, actor);
  const res = await app.request('/api/oauth/google/start', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(options) });
  const cookie = res.headers.get('set-cookie')?.split(';')[0] ?? '';
  const start = (await res.json()) as { url: string };
  const auth = new URL(start.url);
  challenges.set(`code-${key}`, auth.searchParams.get('code_challenge')!);
  const cb = await app.request(`/api/oauth/google/callback?code=code-${key}&state=${auth.searchParams.get('state')}`, { headers: { cookie } });
  return { auth, cb };
}

beforeAll(async () => {
  base = await startFake();
  ({ ctx, actor, close } = await setupTestApp('google', { ZETTRA_ADMIN_TOKEN: ADMIN, GOOGLE_API_BASE: base, PUBLIC_URL: 'https://zettra.example.org' }));
  await createApi(ctx, actor).request('/api/admin/google', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${ADMIN}` },
    body: JSON.stringify({ clientId: 'client-id-1234567890.apps.googleusercontent.com', clientSecret: 'google-secret-xyz' }),
  });
});
afterAll(async () => {
  await new Promise<void>((r) => fake?.close(() => r()));
  await close?.();
});

describe('Google Mail + Calendar', () => {
  it('runs the OAuth flow with PKCE and stores only an encrypted refresh token', async () => {
    const { auth, cb } = await connect('anna', 'anna@gmail.com', { domain: 'privat', domainMode: 'always' });
    expect(auth.searchParams.get('redirect_uri')).toBe('https://zettra.example.org/api/oauth/google/callback');
    expect(auth.searchParams.get('scope')).toContain('gmail.readonly');
    expect(auth.searchParams.get('scope')).toContain('calendar.readonly');
    expect(auth.searchParams.get('access_type')).toBe('offline');
    expect(auth.searchParams.get('code_challenge_method')).toBe('S256');
    expect(cb.status).toBe(302);
    expect(cb.headers.get('location')).toBe('/connections?google=connected');
    const acc = (await listAccounts(ctx, actor)).find((a) => a.kind === 'google')!;
    expect(acc).toMatchObject({ name: 'Google · anna@gmail.com', domain: 'privat', domainMode: 'always', hasSecret: true });
    const row = await loadAccount(ctx, actor, acc.id);
    expect(row!.secret_ref).not.toContain('rt-anna');
    expect(ctx.secrets.decrypt(row!.secret_ref!, `account:${acc.id}`)).toBe('rt-anna');
  });

  it('rejects a replayed or unknown state', async () => {
    const cb = await createApi(ctx, actor).request('/api/oauth/google/callback?code=code-anna&state=forged');
    expect(cb.headers.get('location')).toMatch(/google=error/);
  });

  it('syncs Gmail and all calendars, dedupes shared events, flags promotions', async () => {
    const acc = (await listAccounts(ctx, actor)).find((a) => a.kind === 'google')!;
    const r = (await syncAccount(ctx, actor, acc.id)) as { mail: { imported: number }; calendar: { created: number } };
    expect(r.mail.imported).toBe(2);
    expect(r.calendar.created).toBe(3); // Elternabend once (in two calendars), Daily instance, Zahnarzt; cancelled skipped
    await drain();
    const mails = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['title', 'props']).where('type', '=', 'email').execute());
    expect(mails.find((m) => m.title === 'Sale!')!.props).toMatchObject({ bulk: true });
    const events = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['title', 'source_ref']).where('type', '=', 'event').execute());
    expect(events.filter((e) => e.title === 'Elternabend')).toHaveLength(1);
    expect(events.find((e) => e.title === 'Daily')!.source_ref).toMatch(/^standup@acme\.de#/);
  });

  it('follows the Gmail history for new mail only', async () => {
    const box = boxes.anna!;
    box.historyId = 120;
    box.messages.push({ id: 'anna-m3', raw: raw('Ben <ben@acme.de>', 'Neu', 'anna-3@acme.de'), labels: ['INBOX'], history: 110 });
    const acc = (await listAccounts(ctx, actor)).find((a) => a.kind === 'google')!;
    const r = (await syncAccount(ctx, actor, acc.id)) as { mail: { imported: number } };
    expect(r.mail.imported).toBe(1);
  });

  it('stops at the user limit with a visible warning instead of failing, and catches up later', async () => {
    const box = boxes.anna!;
    box.historyId = 130;
    box.messages.push({ id: 'anna-m4', raw: raw('Ben <ben@acme.de>', 'Über dem Limit', 'anna-4@acme.de'), labels: ['INBOX'], history: 125 });
    const groupId = (await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('app_user').select('group_id').where('id', '=', actor.userId).executeTakeFirstOrThrow())).group_id;
    const used = (await accountUsage(ctx, actor)).usedDocs;
    await saveGroup(ctx, actor.tenantId, { name: 'Standard', maxBytes: null, maxDocs: used, features: [...FEATURES] }, groupId);
    const acc = (await listAccounts(ctx, actor)).find((a) => a.kind === 'google')!;
    const r = (await syncAccount(ctx, actor, acc.id)) as { mail: { imported: number; quotaBlocked?: string } };
    expect(r.mail).toMatchObject({ imported: 0, quotaBlocked: 'docs' });
    const after = (await listAccounts(ctx, actor)).find((a) => a.id === acc.id)!;
    expect(after.lastError).toBeNull();
    expect(after.stats).toMatchObject({ quotaBlocked: 'docs' });
    await saveGroup(ctx, actor.tenantId, { name: 'Standard', maxBytes: null, maxDocs: null, features: [...FEATURES] }, groupId);
    const again = (await syncAccount(ctx, actor, acc.id)) as { mail: { imported: number } };
    expect(again.mail.imported).toBe(1);
    expect((await listAccounts(ctx, actor)).find((a) => a.id === acc.id)!.stats.quotaBlocked).toBeUndefined();
  });

  it('supports several Google accounts side by side', async () => {
    await connect('work', 'me@acme-workspace.com', { mail: true, calendar: false, domain: 'arbeit', domainMode: 'mostly' });
    const google = (await listAccounts(ctx, actor)).filter((a) => a.kind === 'google');
    expect(google.map((g) => g.name).sort()).toEqual(['Google · anna@gmail.com', 'Google · me@acme-workspace.com']);
    const work = google.find((g) => g.name.includes('acme-workspace'))!;
    const r = (await syncAccount(ctx, actor, work.id)) as { mail: { imported: number }; calendar?: unknown };
    expect(r.mail.imported).toBe(2);
    expect(r.calendar).toBeUndefined();
  });

  it('maps Google events like iCalendar occurrences', () => {
    expect(mapGoogleEvent({ id: 'a', iCalUID: 'u@x', summary: 'All day', start: { date: '2026-12-24' }, end: { date: '2026-12-25' } })).toMatchObject({ key: 'u@x', allDay: true, start: '2026-12-24' });
    expect(mapGoogleEvent({ id: 'b', status: 'cancelled', start: { date: '2026-12-24' } })).toBeUndefined();
    expect(
      mapGoogleEvent({ id: 'c', iCalUID: 's@x', recurringEventId: 's', start: { dateTime: '2026-12-04T10:00:00+01:00' }, end: { dateTime: '2026-12-04T10:15:00+01:00' } })!.key,
    ).toBe('s@x#2026-12-04T09:00:00.000Z');
  });
});
