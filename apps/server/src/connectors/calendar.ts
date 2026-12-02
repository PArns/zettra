import { createHash } from 'node:crypto';
import { parseIcs, type CalendarEvent } from '@zettra/core';
import { sql } from 'kysely';
import { createDAVClient } from 'tsdav';
import { safeFetch } from '../security/net-guard.js';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant } from '../db/db.js';
import { caldavConfig, icsConfig, saveSyncState, type AccountRow } from './accounts.js';

/** Events from 90 days ago to one year ahead are materialised (recurrences expanded). */
export function syncWindow(now = new Date()) {
  return { from: new Date(now.getTime() - 90 * 86400000), to: new Date(now.getTime() + 366 * 86400000) };
}

function hashEvent(e: CalendarEvent): string {
  return createHash('sha256').update(JSON.stringify(e)).digest('hex').slice(0, 24);
}

export interface UpsertResult {
  created: number;
  updated: number;
  removed: number;
  ids: string[];
}

/**
 * Writes calendar occurrences as `event` nodes (source + key are the identity). Unchanged events
 * are left alone; changed ones are updated and re-processed. With `snapshot`, events of the same
 * source inside the window that are no longer in the feed are soft-deleted (moved / cancelled).
 */
export async function upsertEvents(
  ctx: AppContext,
  actor: Actor,
  events: CalendarEvent[],
  opts: { source: string; accountId?: string; snapshot?: { from: Date; to: Date }; derivedFrom?: string },
): Promise<UpsertResult> {
  return withTenant(ctx.db, actor, async (tx) => {
    const res: UpsertResult = { created: 0, updated: 0, removed: 0, ids: [] };
    // A calendar sync adopts events that were first known from an e-mail invitation.
    const adopt = opts.source.startsWith('cal:');
    const existing = await tx
      .selectFrom('node')
      .select(['id', 'source', 'source_ref', 'props', 'deleted_at', 'occurred_at'])
      .where('type', '=', 'event')
      .where((eb) => (adopt ? eb.or([eb('source', '=', opts.source), eb('source', '=', 'invite')]) : eb('source', '=', opts.source)))
      .execute();
    const byKey = new Map<string | null, (typeof existing)[number]>();
    for (const e of existing) if (e.source === opts.source || !byKey.has(e.source_ref)) byKey.set(e.source_ref, e);
    const seen = new Set<string>();

    for (const ev of events) {
      seen.add(ev.key);
      const hash = hashEvent(ev);
      const props = {
        uid: ev.uid,
        start: ev.start,
        end: ev.end,
        allDay: ev.allDay,
        location: ev.location ?? null,
        description: ev.description ?? null,
        url: ev.url ?? null,
        organizer: ev.organizer ?? null,
        attendees: ev.attendees,
        recurring: ev.recurring,
        hash,
        ...(opts.accountId ? { accountId: opts.accountId } : {}),
      };
      const current = byKey.get(ev.key);
      const occurredAt = ev.allDay ? `${ev.start}T00:00:00Z` : ev.start;
      if (current) {
        const old = current.props as Record<string, unknown>;
        if (old.hash === hash && !current.deleted_at && current.source === opts.source) {
          res.ids.push(current.id);
          continue;
        }
        await tx
          .updateTable('node')
          .set({
            ...(old.titleSource === 'user' ? {} : { title: ev.title }),
            occurred_at: occurredAt,
            props: json({ ...old, ...props }),
            source: opts.source,
            deleted_at: null,
            status: 'ingesting',
            updated_at: new Date(),
          })
          .where('id', '=', current.id)
          .execute();
        await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: current.id, force: true });
        res.updated++;
        res.ids.push(current.id);
        continue;
      }
      // The same occurrence in two connected calendars (shared invite in work + private
      // calendar) stays one event node; the first calendar owns it.
      const twin = adopt
        ? await tx
            .selectFrom('node')
            .select('id')
            .where('type', '=', 'event')
            .where('source_ref', '=', ev.key)
            .where('source', 'like', 'cal:%')
            .where('source', '<>', opts.source)
            .where('deleted_at', 'is', null)
            .executeTakeFirst()
        : undefined;
      if (twin) {
        res.ids.push(twin.id);
        continue;
      }
      const id = newId();
      await tx
        .insertInto('node')
        .values({
          id,
          tenant_id: actor.tenantId,
          space_id: actor.spaceId,
          owner_id: actor.userId || null,
          type: 'event',
          title: ev.title,
          occurred_at: occurredAt,
          source: opts.source,
          source_ref: ev.key,
          status: 'ingesting',
          props: json(props),
        })
        .execute();
      if (opts.derivedFrom) {
        await tx
          .insertInto('edge')
          .values({ id: newId(), tenant_id: actor.tenantId, src: id, dst: opts.derivedFrom, kind: 'derived_from', origin: 'connector', confidence: 1, review: 'confirmed', evidence: json([]) })
          .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
          .execute();
      }
      await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: id });
      res.created++;
      res.ids.push(id);
    }

    if (opts.snapshot) {
      for (const e of existing) {
        if (e.source !== opts.source || seen.has(e.source_ref ?? '') || e.deleted_at || !e.occurred_at) continue;
        const t = e.occurred_at.getTime();
        if (t < opts.snapshot.from.getTime() || t > opts.snapshot.to.getTime()) continue;
        await tx.updateTable('node').set({ deleted_at: new Date() }).where('id', '=', e.id).execute();
        res.removed++;
      }
    }
    return res;
  });
}

async function fetchIcs(url: string): Promise<string> {
  const target = url.replace(/^webcal:/i, 'https:');
  const res = await safeFetch(target, { headers: { accept: 'text/calendar, */*' }, signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`calendar feed HTTP ${res.status}`);
  const text = await res.text();
  if (!/BEGIN:VCALENDAR/i.test(text)) throw new Error('response is not an iCalendar feed');
  return text;
}

/** One sync run for an ICS/webcal subscription or a CalDAV account (read-only, invariant 11). */
export async function syncCalendar(ctx: AppContext, actor: Actor, account: AccountRow, now = new Date()): Promise<UpsertResult> {
  const window = syncWindow(now);
  let events: CalendarEvent[] = [];
  if (account.kind === 'ics') {
    const cfg = icsConfig.parse(account.config);
    events = parseIcs(await fetchIcs(cfg.url), window);
  } else if (account.kind === 'caldav') {
    // SPEC-GAP: verified against the iCalendar parser only, not yet against a live CalDAV server.
    const cfg = caldavConfig.parse(account.config);
    if (!account.secret_ref) throw new Error('no password stored for this account');
    const client = await createDAVClient({
      serverUrl: cfg.serverUrl,
      credentials: { username: cfg.user, password: ctx.secrets.decrypt(account.secret_ref, `account:${account.id}`) },
      authMethod: 'Basic',
      defaultAccountType: 'caldav',
      fetch: safeFetch,
    });
    for (const calendar of await client.fetchCalendars()) {
      const objects = await client.fetchCalendarObjects({
        calendar,
        timeRange: { start: window.from.toISOString(), end: window.to.toISOString() },
      });
      for (const o of objects) if (typeof o.data === 'string') events.push(...parseIcs(o.data, window));
    }
  } else {
    throw new Error(`not a calendar account: ${account.kind}`);
  }
  const res = await upsertEvents(ctx, actor, events, { source: `cal:${account.id}`, accountId: account.id, snapshot: window });
  await saveSyncState(ctx, actor, account.id, { ...account.cursor, stats: { events: events.length, created: res.created, updated: res.updated, removed: res.removed } }, null);
  return res;
}

/** Upcoming (and running) events for the Zia feed. */
export async function upcomingEvents(ctx: AppContext, actor: Actor, days = 7, domainSql?: (alias: string) => ReturnType<typeof sql<boolean>>) {
  return withTenant(ctx.db, actor, async (tx) =>
    (
      await sql<{ id: string; title: string | null; start: string; end: string; all_day: boolean; location: string | null; notes: number; attendees: number }>`
        select n.id, n.title, n.props->>'start' as start, n.props->>'end' as end, coalesce((n.props->>'allDay')::boolean, false) as all_day,
               n.props->>'location' as location,
               (select count(*)::int from edge e where e.dst = n.id and e.kind = 'notes_of' and e.review <> 'rejected') as notes,
               jsonb_array_length(coalesce(n.props->'attendees', '[]'::jsonb)) as attendees
        from node n
        where n.type = 'event' and n.deleted_at is null
          and n.occurred_at >= date_trunc('day', now()) - interval '1 hour'
          and n.occurred_at < date_trunc('day', now()) + make_interval(days => ${days})
          and ${domainSql ? domainSql('n') : sql<boolean>`true`}
        order by n.occurred_at asc
        limit 50`.execute(tx)
    ).rows,
  );
}
