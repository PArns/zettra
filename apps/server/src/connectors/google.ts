import { createHash, randomBytes } from 'node:crypto';
import type { CalendarEvent, CalendarParty } from '@zettra/core';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, asSystem } from '../db/db.js';
import { ingest } from '../services/ingest.js';
import { quotaError } from '../services/quota.js';
import { saveSyncState, type AccountRow } from './accounts.js';
import { syncWindow, upsertEvents, type UpsertResult } from './calendar.js';

/**
 * Google Mail + Google Calendar via their APIs (design doc §11). OAuth 2.0 authorization code flow
 * with PKCE; only an encrypted refresh token is stored. Read-only scopes (invariant 11).
 */

export const GOOGLE_SCOPES = {
  mail: 'https://www.googleapis.com/auth/gmail.readonly',
  calendar: 'https://www.googleapis.com/auth/calendar.readonly',
};

function endpoints(base?: string) {
  return {
    auth: base ? `${base}/o/oauth2/v2/auth` : 'https://accounts.google.com/o/oauth2/v2/auth',
    token: base ? `${base}/token` : 'https://oauth2.googleapis.com/token',
    gmail: base ? `${base}/gmail/v1/users/me` : 'https://gmail.googleapis.com/gmail/v1/users/me',
    calendar: base ? `${base}/calendar/v3` : 'https://www.googleapis.com/calendar/v3',
  };
}

interface PendingAuth {
  actor: Actor;
  verifier: string;
  options: GoogleConnectOptions;
  created: number;
}

export interface GoogleConnectOptions {
  mail: boolean;
  calendar: boolean;
  domain?: string;
  domainMode?: 'always' | 'mostly' | 'sometimes' | 'none';
  name?: string;
  sinceDays?: number;
}

// OAuth state lives in memory for 10 minutes (start and callback hit the same API process).
const pending = new Map<string, PendingAuth>();
const b64url = (buf: Buffer) => buf.toString('base64url');

export function startGoogleAuth(ctx: AppContext, actor: Actor, options: GoogleConnectOptions): { url: string; state: string } {
  const client = ctx.platform.googleClient();
  if (!client) throw new Error('Google ist noch nicht eingerichtet (Super-Admin → Google-OAuth-App)');
  if (!options.mail && !options.calendar) throw new Error('mail or calendar required');
  for (const [k, v] of pending) if (Date.now() - v.created > 600_000) pending.delete(k);
  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(48));
  // A snapshot: `actor` may be a per-request proxy whose fields change after this request.
  pending.set(state, { actor: { tenantId: actor.tenantId, userId: actor.userId, spaceId: actor.spaceId }, verifier, options, created: Date.now() });
  const scopes = [options.mail ? GOOGLE_SCOPES.mail : '', options.calendar ? GOOGLE_SCOPES.calendar : '', 'openid', 'email'].filter(Boolean);
  const params = new URLSearchParams({
    client_id: client.clientId,
    redirect_uri: `${ctx.config.PUBLIC_URL}/api/oauth/google/callback`,
    response_type: 'code',
    scope: scopes.join(' '),
    access_type: 'offline',
    prompt: 'consent',
    include_granted_scopes: 'true',
    state,
    code_challenge: b64url(createHash('sha256').update(verifier).digest()),
    code_challenge_method: 'S256',
  });
  return { url: `${endpoints(ctx.config.GOOGLE_API_BASE).auth}?${params}`, state };
}

async function tokenRequest(ctx: AppContext, body: Record<string, string>) {
  const client = ctx.platform.googleClient();
  if (!client) throw new Error('Google OAuth app is not configured');
  const res = await fetch(endpoints(ctx.config.GOOGLE_API_BASE).token, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, ...body }),
    signal: AbortSignal.timeout(30_000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; refresh_token?: string; expires_in?: number; id_token?: string; error?: string; error_description?: string };
  if (!res.ok || !data.access_token) throw new Error(`Google token: ${data.error_description ?? data.error ?? res.status}`);
  return data;
}

function emailFromIdToken(idToken: string | undefined): string | undefined {
  try {
    const payload = JSON.parse(Buffer.from(idToken!.split('.')[1]!, 'base64url').toString('utf8')) as { email?: string };
    return payload.email?.toLowerCase();
  } catch {
    return undefined;
  }
}

/**
 * OAuth callback: exchanges the code, stores the refresh token encrypted, creates the account.
 * The state is single use and only valid for the person (and tenant) who started the flow, so
 * a consent link someone else started cannot attach a mailbox to their tenant.
 */
export async function completeGoogleAuth(ctx: AppContext, code: string, state: string, caller: Actor): Promise<{ accountId: string; actor: Actor }> {
  const p = pending.get(state);
  pending.delete(state);
  if (!p || Date.now() - p.created > 600_000) throw new Error('Anmeldung abgelaufen – bitte erneut verbinden');
  if (p.actor.tenantId !== caller.tenantId || p.actor.userId !== caller.userId) throw new Error('Anmeldung gehört zu einer anderen Sitzung – bitte erneut verbinden');
  const tok = await tokenRequest(ctx, {
    grant_type: 'authorization_code',
    code,
    code_verifier: p.verifier,
    redirect_uri: `${ctx.config.PUBLIC_URL}/api/oauth/google/callback`,
  });
  if (!tok.refresh_token) throw new Error('Google hat kein Refresh-Token geliefert (Zugriff in den Google-Kontoeinstellungen entfernen und neu verbinden)');
  const email = emailFromIdToken(tok.id_token) ?? 'google';
  const id = newId();
  await withTenant(ctx.db, asSystem(p.actor.tenantId), (tx) =>
    tx
      .insertInto('account')
      .values({
        id,
        tenant_id: p.actor.tenantId,
        kind: 'google',
        name: p.options.name ?? `Google · ${email}`,
        config: json({
          email,
          mail: p.options.mail,
          calendar: p.options.calendar,
          sinceDays: p.options.sinceDays ?? 90,
          ...(p.options.domain ? { domain: p.options.domain } : {}),
          domainMode: p.options.domainMode ?? 'mostly',
          enabled: true,
        }),
        secret_ref: ctx.secrets.encrypt(tok.refresh_token!, `account:${id}`),
        owner_id: p.actor.userId || null,
        privacy: 'local_only',
      })
      .execute(),
  );
  accessCache.set(id, { token: tok.access_token!, expires: Date.now() + (tok.expires_in ?? 3600) * 1000 - 60_000 });
  return { accountId: id, actor: p.actor };
}

const accessCache = new Map<string, { token: string; expires: number }>();

async function accessToken(ctx: AppContext, account: AccountRow): Promise<string> {
  const cached = accessCache.get(account.id);
  if (cached && cached.expires > Date.now()) return cached.token;
  if (!account.secret_ref) throw new Error('no refresh token stored');
  const tok = await tokenRequest(ctx, { grant_type: 'refresh_token', refresh_token: ctx.secrets.decrypt(account.secret_ref, `account:${account.id}`) });
  accessCache.set(account.id, { token: tok.access_token!, expires: Date.now() + (tok.expires_in ?? 3600) * 1000 - 60_000 });
  return tok.access_token!;
}

async function gget<T>(url: string, token: string): Promise<{ status: number; data: T }> {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) });
  const data = (await res.json().catch(() => ({}))) as T;
  if (!res.ok && res.status !== 404) throw new Error(`Google API ${res.status}: ${JSON.stringify(data).slice(0, 200)}`);
  return { status: res.status, data };
}

const BULK_CATEGORIES = new Set(['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_FORUMS']);

/** Gmail: first run lists the last `sinceDays`, later runs follow the history API. */
async function syncGmail(ctx: AppContext, actor: Actor, account: AccountRow, token: string, budget = 500) {
  const api = endpoints(ctx.config.GOOGLE_API_BASE).gmail;
  const cursor = account.cursor as { historyId?: string };
  const profile = await gget<{ historyId: string; emailAddress: string }>(`${api}/profile`, token);
  let ids: string[] = [];
  let full = !cursor.historyId;
  if (cursor.historyId) {
    let page: string | undefined;
    do {
      const r = await gget<{ history?: Array<{ messagesAdded?: Array<{ message: { id: string } }> }>; nextPageToken?: string }>(
        `${api}/history?startHistoryId=${cursor.historyId}&historyTypes=messageAdded${page ? `&pageToken=${page}` : ''}`,
        token,
      );
      if (r.status === 404) {
        full = true; // history expired → re-list the window, dedupe handles the overlap
        break;
      }
      for (const h of r.data.history ?? []) for (const m of h.messagesAdded ?? []) ids.push(m.message.id);
      page = r.data.nextPageToken;
    } while (page && ids.length < budget);
  }
  if (full) {
    ids = [];
    const days = Number((account.config as { sinceDays?: number }).sinceDays ?? 90);
    const after = Math.floor((Date.now() - days * 86400000) / 1000);
    let page: string | undefined;
    do {
      const r = await gget<{ messages?: Array<{ id: string }>; nextPageToken?: string }>(
        `${api}/messages?q=${encodeURIComponent(`after:${after}`)}&maxResults=100${page ? `&pageToken=${page}` : ''}`,
        token,
      );
      ids.push(...(r.data.messages ?? []).map((m) => m.id));
      page = r.data.nextPageToken;
    } while (page && ids.length < budget);
  }

  let imported = 0;
  let skipped = 0;
  for (const id of [...new Set(ids)].slice(0, budget)) {
    const r = await gget<{ raw?: string; labelIds?: string[] }>(`${api}/messages/${id}?format=raw`, token);
    if (r.status === 404 || !r.data.raw) continue;
    const labels = r.data.labelIds ?? [];
    if (labels.some((l) => l === 'SPAM' || l === 'TRASH' || l === 'DRAFT')) continue;
    const bytes = Buffer.from(r.data.raw, 'base64url');
    const head = bytes.subarray(0, 16_000).toString('utf8').replace(/\r?\n[ \t]+/g, ' ');
    const messageId = /^message-id:\s*(<[^>]+>)/im.exec(head)?.[1];
    const subject = /^subject:\s*(.*)$/im.exec(head)?.[1]?.trim() ?? 'mail';
    if (messageId) {
      const known = await withTenant(ctx.db, actor, (tx) =>
        tx.selectFrom('node').select('id').where('type', '=', 'email').where('source_ref', '=', messageId).where('deleted_at', 'is', null).executeTakeFirst(),
      );
      if (known) {
        skipped++;
        continue;
      }
    }
    try {
      await ingest(ctx, actor, {
        bytes: new Uint8Array(bytes),
        filename: `${subject.slice(0, 80).replace(/[\\/:*?"<>|]/g, '_')}.eml`,
        mime: 'message/rfc822',
        source: `gmail:${account.id}`,
        ...(messageId ? { sourceRef: messageId } : {}),
        type: 'email',
        props: { accountId: account.id, labels, ...(labels.some((l) => BULK_CATEGORIES.has(l)) ? { bulk: true } : {}) },
      });
    } catch (err) {
      const q = quotaError(err);
      if (!q) throw err;
      // Limit reached: a warning on the account; the history cursor stays, so these mails come later.
      return { imported, skipped, historyId: profile.data.historyId, email: profile.data.emailAddress, quotaBlocked: q.limit };
    }
    imported++;
  }
  return { imported, skipped, historyId: profile.data.historyId, email: profile.data.emailAddress, quotaBlocked: undefined };
}

interface GoogleEvent {
  id: string;
  iCalUID?: string;
  status?: string;
  summary?: string;
  description?: string;
  location?: string;
  htmlLink?: string;
  recurringEventId?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  organizer?: { email?: string; displayName?: string };
  attendees?: Array<{ email?: string; displayName?: string; responseStatus?: string; resource?: boolean }>;
  sequence?: number;
}

function party(p: { email?: string; displayName?: string; responseStatus?: string } | undefined): CalendarParty | undefined {
  if (!p?.email) return undefined;
  const status = p.responseStatus === 'needsAction' ? 'needs-action' : p.responseStatus;
  return { email: p.email.toLowerCase(), ...(p.displayName ? { name: p.displayName } : {}), ...(status ? { status } : {}) };
}

/** Maps a Google Calendar event to the same shape (and key) the ICS parser produces. */
export function mapGoogleEvent(e: GoogleEvent): CalendarEvent | undefined {
  if (e.status === 'cancelled' || !e.start) return undefined;
  const allDay = !!e.start.date;
  const start = allDay ? e.start.date! : new Date(e.start.dateTime!).toISOString();
  const end = allDay ? (e.end?.date ?? start) : new Date(e.end?.dateTime ?? e.start.dateTime!).toISOString();
  const uid = e.iCalUID ?? e.id;
  const recurring = !!e.recurringEventId;
  const organizer = party(e.organizer);
  return {
    key: recurring ? `${uid}#${start}` : uid,
    uid,
    title: e.summary?.trim() || '(ohne Titel)',
    start,
    end,
    allDay,
    ...(e.location ? { location: e.location } : {}),
    ...(e.description ? { description: e.description } : {}),
    ...(e.htmlLink ? { url: e.htmlLink } : {}),
    ...(organizer ? { organizer } : {}),
    attendees: (e.attendees ?? []).filter((a) => !a.resource).map(party).filter((a): a is CalendarParty => !!a),
    recurring,
    sequence: e.sequence ?? 0,
  };
}

async function syncGoogleCalendar(ctx: AppContext, actor: Actor, account: AccountRow, token: string): Promise<UpsertResult & { calendars: number }> {
  const api = endpoints(ctx.config.GOOGLE_API_BASE).calendar;
  const window = syncWindow();
  const chosen = (account.config as { calendars?: string[] }).calendars;
  const list = await gget<{ items?: Array<{ id: string; summary?: string; selected?: boolean }> }>(`${api}/users/me/calendarList`, token);
  const calendars = (list.data.items ?? []).filter((c) => (chosen?.length ? chosen.includes(c.id) : c.selected !== false));
  const events = new Map<string, CalendarEvent>();
  for (const cal of calendars) {
    let page: string | undefined;
    do {
      const params = new URLSearchParams({
        singleEvents: 'true',
        timeMin: window.from.toISOString(),
        timeMax: window.to.toISOString(),
        maxResults: '2500',
        ...(page ? { pageToken: page } : {}),
      });
      const r = await gget<{ items?: GoogleEvent[]; nextPageToken?: string }>(`${api}/calendars/${encodeURIComponent(cal.id)}/events?${params}`, token);
      for (const item of r.data.items ?? []) {
        const ev = mapGoogleEvent(item);
        if (ev) events.set(ev.key, ev);
      }
      page = r.data.nextPageToken;
    } while (page);
  }
  const res = await upsertEvents(ctx, actor, [...events.values()], { source: `cal:${account.id}`, accountId: account.id, snapshot: window });
  return { ...res, calendars: calendars.length };
}

export async function syncGoogle(ctx: AppContext, actor: Actor, account: AccountRow) {
  const cfg = account.config as { mail?: boolean; calendar?: boolean };
  const token = await accessToken(ctx, account);
  const mail = cfg.mail ? await syncGmail(ctx, actor, account, token) : undefined;
  const calendar = cfg.calendar ? await syncGoogleCalendar(ctx, actor, account, token) : undefined;
  await saveSyncState(
    ctx,
    actor,
    account.id,
    {
      ...account.cursor,
      ...(mail && !mail.quotaBlocked ? { historyId: mail.historyId } : {}),
      stats: {
        ...(mail ? { mailsImported: mail.imported } : {}),
        ...(mail?.quotaBlocked ? { quotaBlocked: mail.quotaBlocked } : {}),
        ...(calendar ? { calendars: calendar.calendars, created: calendar.created, updated: calendar.updated, removed: calendar.removed } : {}),
      },
    },
    null,
  );
  return { mail: mail ? { imported: mail.imported, skipped: mail.skipped, ...(mail.quotaBlocked ? { quotaBlocked: mail.quotaBlocked } : {}) } : undefined, calendar: calendar ? { created: calendar.created, updated: calendar.updated, removed: calendar.removed } : undefined };
}
