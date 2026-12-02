import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ImapFlow } from 'imapflow';
// @ts-expect-error — test-only IMAP server without type definitions
import hoodiecrow from 'hoodiecrow-imap';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createAccount, listAccounts, loadAccount, updateAccount } from '../src/connectors/accounts.js';
import { syncCalendar } from '../src/connectors/calendar.js';
import { syncImap } from '../src/connectors/imap.js';
import { testConnection } from '../src/connectors/sync.js';
import type { Actor, AppContext } from '../src/context.js';
import { sql } from 'kysely';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { chooseDomains, reclassifyAll } from '../src/services/domains.js';
import { ingest } from '../src/services/ingest.js';
import { attention, openTasks } from '../src/services/assistant.js';
import { getNode } from '../src/services/nodes.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let imap: { listen: (port: number, cb: () => void) => void; close: (cb: () => void) => void; address: () => AddressInfo };
let imapPort: number;
let http: Server;
let icsBody = '';
let icsUrl = '';

const ics = (t: Date) => t.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
// A fixed base (whole minute) so that a slow run does not shift recurring events between syncs.
const BASE = Math.floor(Date.now() / 60_000) * 60_000;
const minutes = (m: number) => new Date(BASE + m * 60_000);

function calendar(events: Array<{ uid: string; title: string; start: Date; end: Date; attendees?: string[]; rrule?: string }>) {
  return [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Zettra Test//DE',
    ...events.flatMap((e) => [
      'BEGIN:VEVENT',
      `UID:${e.uid}`,
      `DTSTAMP:${ics(new Date())}`,
      `DTSTART:${ics(e.start)}`,
      `DTEND:${ics(e.end)}`,
      `SUMMARY:${e.title}`,
      ...(e.rrule ? [`RRULE:${e.rrule}`] : []),
      'ORGANIZER;CN=Anna Schmidt:mailto:anna@acme.de',
      ...(e.attendees ?? []).map((a) => `ATTENDEE;CN=${a.split('@')[0]}:mailto:${a}`),
      'END:VEVENT',
    ]),
    'END:VCALENDAR',
  ].join('\r\n');
}

function eml(opts: { from: string; subject: string; body: string; id: string; headers?: string[]; ics?: string }) {
  const b = 'b1';
  return [
    `From: ${opts.from}`,
    'To: Ich <me@acme.de>',
    `Subject: ${opts.subject}`,
    `Date: ${new Date().toUTCString()}`,
    `Message-ID: <${opts.id}>`,
    ...(opts.headers ?? []),
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${b}"`,
    '',
    `--${b}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    opts.body,
    ...(opts.ics ? [`--${b}`, 'Content-Type: text/calendar; method=REQUEST; name="invite.ics"', 'Content-Disposition: attachment; filename="invite.ics"', '', opts.ics] : []),
    `--${b}--`,
    '',
  ].join('\r\n');
}

async function appendMail(raw: string) {
  const c = new ImapFlow({ host: '127.0.0.1', port: imapPort, secure: false, auth: { user: 'testuser', pass: 'testpass' }, logger: false });
  await c.connect();
  await c.append('INBOX', raw);
  await c.logout();
}

/** Runs the pipeline until nothing is left in `ingesting` (attachments and events spawn more). */
async function drain() {
  for (let round = 0; round < 6; round++) {
    const pending = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('id').where('status', '=', 'ingesting').execute());
    if (pending.length === 0) return;
    for (const p of pending) await runPipeline(ctx, actor.tenantId, p.id);
  }
}

const domainOf = async (id: string) => (await getNode(ctx, actor, id))!.edges.find((e) => e.kind === 'in_domain' && e.review !== 'rejected')?.other_title;
const byRef = (ref: string) =>
  withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select(['id', 'title', 'props', 'source']).where('source_ref', '=', ref).where('deleted_at', 'is', null).executeTakeFirst());

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('sync', { ZETTRA_SECRET_KEY: 'a'.repeat(64) }));
  await chooseDomains(ctx, actor, ['privat', 'arbeit', 'verein'], []);
  imap = hoodiecrow({ plugins: ['UIDPLUS', 'ESEARCH'] });
  await new Promise<void>((r) => imap.listen(0, r));
  imapPort = imap.address().port;
  // The test servers run on localhost (a LAN install's opt-in) on a random port.
  process.env.ALLOW_PRIVATE_CONNECTOR_HOSTS = 'true';
  process.env.IMAP_EXTRA_PORTS = String(imapPort);
  http = createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/calendar' });
    res.end(icsBody);
  });
  await new Promise<void>((r) => http.listen(0, '127.0.0.1', r));
  icsUrl = `http://127.0.0.1:${(http.address() as AddressInfo).port}/cal.ics`;
});

afterAll(async () => {
  await new Promise<void>((r) => imap?.close(() => r()));
  await new Promise<void>((r) => http?.close(() => r()));
  await close?.();
});

describe('accounts', () => {
  it('stores passwords encrypted and never returns them', async () => {
    const acc = await createAccount(ctx, actor, {
      kind: 'imap',
      name: 'Arbeit',
      domain: 'arbeit',
      domainMode: 'always',
      password: 'testpass',
      config: { host: '127.0.0.1', port: imapPort, secure: false, user: 'testuser', folders: ['INBOX'], sinceDays: 30 },
    });
    const row = await loadAccount(ctx, actor, acc.id);
    expect(row!.secret_ref).toMatch(/^enc:v2:/);
    expect(row!.secret_ref).not.toContain('testpass');
    expect(ctx.secrets.decrypt(row!.secret_ref!, `account:${acc.id}`)).toBe('testpass');
    const listed = JSON.stringify(await listAccounts(ctx, actor));
    expect(listed).not.toContain('testpass');
    expect(listed).not.toContain('enc:v');
  });

  it('tests a connection and lists folders', async () => {
    const r = await testConnection({ kind: 'imap', config: { host: '127.0.0.1', port: imapPort, secure: false, user: 'testuser' }, password: 'testpass' });
    expect(r.ok).toBe(true);
    expect(r.folders?.map((f) => f.path)).toContain('INBOX');
    expect((await testConnection({ kind: 'imap', config: { host: '127.0.0.1', port: imapPort, secure: false, user: 'testuser' }, password: 'wrong' })).ok).toBe(false);
  });
});

describe('IMAP sync', () => {
  let accountId: string;

  it('imports new mail incrementally without duplicates', async () => {
    accountId = (await listAccounts(ctx, actor))[0]!.id;
    await appendMail(eml({ from: 'Ben <ben@acme.de>', subject: 'Budget Q1', body: 'Bitte Budget prüfen.', id: 'm1@acme.de' }));
    await appendMail(eml({ from: 'TSV <info@tsv.de>', subject: 'Mitgliederversammlung des Vereins', body: 'Einladung zur Mitgliederversammlung, Mitgliedsbeitrag.', id: 'm2@tsv.de' }));
    const first = await syncImap(ctx, actor, (await loadAccount(ctx, actor, accountId))!);
    expect(first.imported).toBe(2);
    const again = await syncImap(ctx, actor, (await loadAccount(ctx, actor, accountId))!);
    expect(again.imported).toBe(0);
    await appendMail(eml({ from: 'Ben <ben@acme.de>', subject: 'Nachtrag', body: 'Noch eine Sache.', id: 'm3@acme.de' }));
    const third = await syncImap(ctx, actor, (await loadAccount(ctx, actor, accountId))!);
    expect(third.imported).toBe(1);
    await drain();
    const m1 = await byRef('<m1@acme.de>');
    expect((m1!.props as { accountId?: string }).accountId).toBe(accountId);
  });

  it('applies the account domain with the chosen strength', async () => {
    const club = (await byRef('<m2@tsv.de>'))!;
    // "always": even a clear club mail from the work mailbox counts as work.
    expect(await domainOf(club.id)).toBe('Arbeit');
    // "sometimes": the club keywords now win.
    await updateAccount(ctx, actor, accountId, { domainMode: 'sometimes' });
    await reclassifyAll(ctx, actor);
    expect(await domainOf(club.id)).toBe('Verein');
    expect(await domainOf((await byRef('<m1@acme.de>'))!.id)).toBe('Arbeit');
  });

  it('treats newsletters as metadata only (no tasks)', async () => {
    await appendMail(
      eml({
        from: 'Shop <newsletter@shop.de>',
        subject: 'Angebote – Rechnung bis 01.01.2099 zahlbar',
        body: 'Gesamtbetrag 99,00 € zahlbar bis 01.01.2099 IBAN DE89 3704 0044 0532 0130 00',
        id: 'n1@shop.de',
        headers: ['List-Unsubscribe: <mailto:unsub@shop.de>'],
      }),
    );
    await syncImap(ctx, actor, (await loadAccount(ctx, actor, accountId))!);
    await drain();
    const n = (await byRef('<n1@shop.de>'))!;
    expect((n.props as { bulk?: boolean }).bulk).toBe(true);
    expect((await openTasks(ctx, actor)).some((t) => t.docId === n.id)).toBe(false);
  });
});

describe('calendar sync and meeting notes', () => {
  let calId: string;

  it('turns an invitation mail into an event and links the mail', async () => {
    const invite = calendar([{ uid: 'review-1@acme.de', title: 'Projekt Atlas Review', start: minutes(-40), end: minutes(-5), attendees: ['ben@acme.de', 'me@acme.de'] }]);
    await appendMail(eml({ from: 'Anna Schmidt <anna@acme.de>', subject: 'Einladung: Projekt Atlas Review', body: 'Siehe Einladung.', id: 'i1@acme.de', ics: invite }));
    await syncImap(ctx, actor, (await loadAccount(ctx, actor, (await listAccounts(ctx, actor))[0]!.id))!);
    await drain();
    const event = (await byRef('review-1@acme.de'))!;
    expect(event.source).toBe('invite');
    const mail = (await byRef('<i1@acme.de>'))!;
    expect((await getNode(ctx, actor, mail.id))!.edges.some((e) => e.kind === 'invitation_for' && e.other_id === event.id)).toBe(true);
    const participants = (await getNode(ctx, actor, event.id))!.edges.filter((e) => e.kind === 'participant').map((e) => e.other_title);
    expect(participants).toEqual(expect.arrayContaining(['Anna Schmidt', 'Ben']));
  });

  it('links a note written right after the meeting', async () => {
    const r = await ingest(ctx, actor, {
      bytes: new TextEncoder().encode('Atlas Review\nBen übernimmt die Migration. Anna prüft das Budget.'),
      filename: 'note.md',
      source: 'note',
      type: 'note',
    });
    await drain();
    const edge = (await getNode(ctx, actor, r.nodeId))!.edges.find((e) => e.kind === 'notes_of')!;
    expect(edge.other_title).toBe('Projekt Atlas Review');
    expect(edge.review).toBe('unreviewed');
  });

  it('syncs an ICS feed: adopts invitations, expands series, updates and removes', async () => {
    icsBody = calendar([
      { uid: 'review-1@acme.de', title: 'Projekt Atlas Review', start: minutes(-40), end: minutes(-5), attendees: ['ben@acme.de'] },
      { uid: 'standup@acme.de', title: 'Daily Standup', start: minutes(60 * 24), end: minutes(60 * 24 + 15), rrule: 'FREQ=DAILY;COUNT=3' },
      { uid: 'gone@acme.de', title: 'Wird abgesagt', start: minutes(60 * 48), end: minutes(60 * 49) },
    ]);
    calId = (await createAccount(ctx, actor, { kind: 'ics', name: 'Arbeitskalender', domain: 'arbeit', domainMode: 'mostly', config: { url: icsUrl } })).id;
    const first = await syncCalendar(ctx, actor, (await loadAccount(ctx, actor, calId))!);
    expect(first.created).toBe(4); // 3 standups + "Wird abgesagt"; the review is adopted, not duplicated
    expect(first.updated).toBe(1);
    expect((await byRef('review-1@acme.de'))!.source).toBe(`cal:${calId}`);
    await drain();

    icsBody = calendar([
      { uid: 'review-1@acme.de', title: 'Projekt Atlas Review', start: minutes(-40), end: minutes(-5), attendees: ['ben@acme.de'] },
      { uid: 'standup@acme.de', title: 'Daily Standup (neu)', start: minutes(60 * 24), end: minutes(60 * 24 + 15), rrule: 'FREQ=DAILY;COUNT=3' },
    ]);
    const second = await syncCalendar(ctx, actor, (await loadAccount(ctx, actor, calId))!);
    expect(second.removed).toBe(1);
    expect(second.updated).toBe(3);
    expect(await byRef('gone@acme.de')).toBeUndefined();
    await drain();
  });

  it('links notes that existed before the calendar knew the meeting', async () => {
    const r = await ingest(ctx, actor, {
      bytes: new TextEncoder().encode('Kundentermin Müller – Notizen\nMüller will das Angebot bis Freitag.'),
      filename: 'note.md',
      source: 'note',
      type: 'note',
    });
    await drain();
    expect((await getNode(ctx, actor, r.nodeId))!.edges.some((e) => e.kind === 'notes_of')).toBe(false);
    icsBody = calendar([{ uid: 'mueller@acme.de', title: 'Kundentermin Müller', start: minutes(-90), end: minutes(-30) }]);
    await syncCalendar(ctx, actor, (await loadAccount(ctx, actor, calId))!);
    await drain();
    const edge = (await getNode(ctx, actor, r.nodeId))!.edges.find((e) => e.kind === 'notes_of')!;
    expect(edge.other_title).toBe('Kundentermin Müller');
  });

  it('adds an explicit note to an event and shows upcoming events in the feed', async () => {
    icsBody = calendar([{ uid: 'planning@acme.de', title: 'Planung Sprint 4', start: minutes(120), end: minutes(180), attendees: ['ben@acme.de'] }]);
    await syncCalendar(ctx, actor, (await loadAccount(ctx, actor, calId))!);
    await drain();
    const event = (await byRef('planning@acme.de'))!;
    const res = await createApi(ctx, actor).request(`/api/events/${event.id}/note`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text: 'Vorbereitung: Kapazität klären' }),
    });
    expect(res.status).toBe(201);
    await drain();
    const notes = (await getNode(ctx, actor, event.id))!.edges.filter((e) => e.kind === 'notes_of' && e.direction === 'in');
    expect(notes.map((n) => [n.other_title, n.review])).toEqual([['Notizen: Planung Sprint 4', 'confirmed']]);
    expect(await domainOf(event.id)).toBe('Arbeit');
    const a = await attention(ctx, actor);
    expect(a.events.some((e) => e.id === event.id && e.notes === 1)).toBe(true);
  });

  it('every tenant is synced, and as itself: its own user and space own the imported events', async () => {
    const { createTenant, tenantActor } = await import('../src/bootstrap.js');
    const { enqueueAllSyncs, syncAccount, SYNC_QUEUE } = await import('../src/connectors/sync.js');
    const other = await createTenant(ctx.db, 'Zweiter Mandant');
    const acc = (await createAccount(ctx, other, { kind: 'ics', name: 'Kalender B', config: { url: icsUrl } })).id;

    await enqueueAllSyncs(ctx);
    const jobs = await ctx.queue.boss.fetch<{ tenantId: string; accountId: string }>(SYNC_QUEUE, { batchSize: 50 });
    expect(jobs.some((j) => j.data.tenantId === other.tenantId && j.data.accountId === acc)).toBe(true);

    // What the worker does with such a job.
    const jobActor = (await tenantActor(ctx.db, other.tenantId))!;
    expect([jobActor.userId, jobActor.spaceId]).toEqual([other.userId, other.spaceId]);
    await syncAccount(ctx, jobActor, acc);
    const events = await withTenant(ctx.db, asSystem(other.tenantId), (tx) => tx.selectFrom('node').select(['space_id', 'owner_id']).where('type', '=', 'event').execute());
    expect(events.length).toBeGreaterThan(0);
    expect(events.every((e) => e.space_id === other.spaceId && e.owner_id === other.userId)).toBe(true);
  });

  it('accounts have an owner: personal ones are invisible to others and sync as the owner; shared ones as before', async () => {
    const { syncAccount } = await import('../src/connectors/sync.js');
    const { newId } = await import('../src/db/db.js');
    const { FEATURES, saveGroup } = await import('../src/services/groups.js');
    const bea = newId();
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.insertInto('app_user').values({ id: bea, tenant_id: actor.tenantId, email: 'bea@example.org' }).execute());
    const asBea: Actor = { ...actor, userId: bea };
    const acc = await createAccount(ctx, asBea, { kind: 'ics', name: 'Beas Kalender', config: { url: `${icsUrl}?bea` } });
    expect(acc.shared).toBe(false);
    expect((await listAccounts(ctx, actor)).some((a) => a.id === acc.id)).toBe(false);
    const asA = createApi(ctx, actor);
    const json = (method: string, body: unknown) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    expect((await asA.request(`/api/accounts/${acc.id}`, json('PATCH', { name: 'meins' }))).status).toBe(404);
    expect((await asA.request(`/api/accounts/${acc.id}/sync`, { method: 'POST' })).status).toBe(404);
    expect((await asA.request(`/api/accounts/${acc.id}`, { method: 'DELETE' })).status).toBe(404);

    // The worker's system actor syncs it as Bea: the events are hers.
    icsBody = calendar([{ uid: 'bea-1@example.org', title: 'Beas Zahnarzt', start: minutes(60 * 24), end: minutes(60 * 25) }]);
    await syncAccount(ctx, { tenantId: actor.tenantId, userId: '', spaceId: '' }, acc.id);
    const owners = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
      tx.selectFrom('node').select('owner_id').where('type', '=', 'event').where(sql<boolean>`props->>'accountId' = ${acc.id}`).execute(),
    );
    expect(owners.length).toBeGreaterThan(0);
    expect(owners.every((o) => o.owner_id === bea)).toBe(true);

    // Shared by Bea: everyone sees it.
    expect((await createApi(ctx, asBea).request(`/api/accounts/${acc.id}`, json('PATCH', { shared: true }))).status).toBe(200);
    expect((await listAccounts(ctx, actor)).find((a) => a.id === acc.id)?.shared).toBe(true);
    expect((await listAccounts(ctx, asBea)).find((a) => a.id === acc.id)?.sharedByYou).toBe(true);
    expect((await listAccounts(ctx, actor)).find((a) => a.id === acc.id)?.sharedByYou).toBe(false);

    // Making it personal again: not for someone else who merely sees it, but for Bea or an admin.
    expect(await updateAccount(ctx, actor, acc.id, { shared: false })).toBe('forbidden');
    expect((await listAccounts(ctx, actor)).find((a) => a.id === acc.id)?.shared).toBe(true);
    expect(await updateAccount(ctx, asBea, acc.id, { shared: false })).toBe(true);
    expect((await listAccounts(ctx, actor)).some((a) => a.id === acc.id)).toBe(false);
    expect(await updateAccount(ctx, asBea, acc.id, { shared: true })).toBe(true);
    expect(await updateAccount(ctx, actor, acc.id, { shared: false }, true)).toBe(true); // admin takes it over
    expect((await listAccounts(ctx, asBea)).some((a) => a.id === acc.id)).toBe(false);
    expect(await updateAccount(ctx, actor, acc.id, { shared: true })).toBe(true);

    // Without the connectors feature a personal account does not sync.
    const g = (await saveGroup(ctx, actor.tenantId, { name: 'Ohne Konten', maxBytes: null, maxDocs: null, features: FEATURES.filter((f) => f !== 'connectors') })) as string;
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('app_user').set({ group_id: g }).where('id', '=', bea).execute());
    const own = await createAccount(ctx, asBea, { kind: 'ics', name: 'Noch einer', config: { url: `${icsUrl}?bea2` } });
    expect(await syncAccount(ctx, { tenantId: actor.tenantId, userId: '', spaceId: '' }, own.id)).toEqual({ kind: 'ics', skipped: 'feature_disabled' });
  });

  it('an account can belong to several domains: "always" then means one of them', async () => {
    const acc = await createAccount(ctx, actor, { kind: 'ics', name: 'Familienkalender', domains: ['privat', 'verein'], domainMode: 'always', config: { url: icsUrl } });
    const view = (await listAccounts(ctx, actor)).find((a) => a.id === acc.id)!;
    expect(view.domains).toEqual(['privat', 'verein']);
    expect(view.domain).toBe('privat');
    // A mail-like note from that account about the club lands in Verein, never in Arbeit.
    const r = await ingest(ctx, actor, {
      bytes: new TextEncoder().encode('Einladung zur Mitgliederversammlung des Vereins, Mitgliedsbeitrag 2027, Projekt Meeting mit dem Kunden'),
      filename: 'verein.txt',
      source: 'upload',
      props: { accountId: acc.id },
    });
    await runPipeline(ctx, actor.tenantId, r.nodeId);
    expect(['Verein', 'Privat']).toContain(await domainOf(r.nodeId));
    await updateAccount(ctx, actor, acc.id, { domains: ['arbeit'] });
    expect((await listAccounts(ctx, actor)).find((a) => a.id === acc.id)!.domains).toEqual(['arbeit']);
  });
});
