import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { withTenant } from '../db/db.js';
import type { Locale } from '@zettra/core';
import { inDomainSql } from './domains.js';
import { taskTitle } from './assistant.js';

/** Date fields that are deadlines in their own right (design doc §6.4 "Fristen"). */
const DEADLINE_KEYS = ['due_date', 'response_deadline', 'cancel_by', 'contract_end'] as const;

export interface CalendarEventItem {
  kind: 'event';
  id: string;
  title: string | null;
  start: string;
  end: string | null;
  allDay: boolean;
  location: string | null;
  accountId: string | null;
  accountName: string | null;
  notes: number;
}
export interface CalendarTaskItem {
  kind: 'task';
  id: string;
  title: string;
  date: string;
  taskKind: string;
  done: boolean;
  nodeId: string | null;
  nodeTitle: string | null;
}
export interface CalendarDeadlineItem {
  kind: 'deadline';
  /** The field id. */
  id: string;
  key: (typeof DEADLINE_KEYS)[number];
  date: string;
  nodeId: string;
  nodeTitle: string | null;
  review: string;
}
export interface CalendarDocItem {
  kind: 'document';
  id: string;
  type: string;
  title: string | null;
  date: string;
  source: string | null;
}

export interface CalendarView {
  from: string;
  to: string;
  events: CalendarEventItem[];
  tasks: CalendarTaskItem[];
  deadlines: CalendarDeadlineItem[];
  documents: CalendarDocItem[];
}

const day = (d: Date) => d.toISOString().slice(0, 10);

/**
 * Everything dated within [from, to] (inclusive days, UTC): synced calendar events, tasks by due
 * date, deadline fields (amounts/dates come from typed fields, invariant 12) and documents/e-mails
 * by their document date. A deadline that already has a task on the same day for the same node is
 * not repeated — the task carries it.
 */
export async function calendarView(ctx: AppContext, actor: Actor, from: string, to: string, domainId?: string, locale: Locale = 'de'): Promise<CalendarView> {
  const inDomain = (alias: string) => (domainId ? inDomainSql(alias, domainId) : sql<boolean>`true`);
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const events = await sql<{
      id: string; title: string | null; start: string | null; end: string | null; all_day: boolean; location: string | null;
      occurred_at: Date; account_id: string | null; account_name: string | null; notes: number;
    }>`
      select n.id, n.title, n.props->>'start' as start, n.props->>'end' as end,
             coalesce((n.props->>'allDay')::boolean, false) as all_day, n.props->>'location' as location, n.occurred_at,
             a.id as account_id, a.name as account_name,
             (select count(*)::int from edge e where e.dst = n.id and e.kind = 'notes_of' and e.review <> 'rejected') as notes
      from node n
      left join account a on a.id::text = n.props->>'accountId'
      where n.type = 'event' and n.deleted_at is null
        and n.occurred_at >= ${from}::date and n.occurred_at < ${to}::date + 1
        and ${inDomain('n')}
      order by n.occurred_at
      limit 1000`.execute(tx);

    const tasks = await sql<{
      id: string; title: string; occurred_at: Date; props: Record<string, unknown>; node_id: string | null; node_title: string | null;
    }>`
      select t.id, t.title, t.occurred_at, t.props, d.id as node_id, d.title as node_title
      from node t
      left join edge e on e.src = t.id and e.kind = 'due_for' and e.review <> 'rejected'
      left join node d on d.id = e.dst and d.deleted_at is null
      where t.type = 'task' and t.deleted_at is null and t.occurred_at is not null
        and coalesce((t.props->>'dismissed')::boolean, false) = false
        and t.occurred_at >= ${from}::date and t.occurred_at < ${to}::date + 1
        and ${inDomain('t')}
      order by t.occurred_at
      limit 1000`.execute(tx);

    const deadlines = await sql<{ id: string; key: CalendarDeadlineItem['key']; value_date: Date; node_id: string; node_title: string | null; review: string }>`
      select f.id, f.key, f.value_date, n.id as node_id, n.title as node_title, f.review
      from node_field f join node n on n.id = f.node_id and n.deleted_at is null
      where f.key = any(${[...DEADLINE_KEYS]}::text[]) and f.review <> 'rejected'
        and f.value_date >= ${from}::date and f.value_date < ${to}::date + 1
        and ${inDomain('n')}
      order by f.value_date
      limit 1000`.execute(tx);

    const documents = await sql<{ id: string; type: string; title: string | null; occurred_at: Date; source: string | null }>`
      select n.id, n.type, n.title, n.occurred_at, n.source
      from node n
      where n.type in ('document', 'email', 'note', 'transcript') and n.deleted_at is null and n.mail_class is distinct from 'spam'
        and n.occurred_at >= ${from}::date and n.occurred_at < ${to}::date + 1
        and ${inDomain('n')}
      order by n.occurred_at
      limit 1000`.execute(tx);

    const taskDays = new Set(tasks.rows.filter((t) => t.node_id).map((t) => `${t.node_id}|${day(t.occurred_at)}`));
    return {
      from,
      to,
      events: events.rows.map((r) => ({
        kind: 'event' as const,
        id: r.id,
        title: r.title,
        start: r.start ?? r.occurred_at.toISOString(),
        end: r.end,
        allDay: r.all_day,
        location: r.location,
        accountId: r.account_id,
        accountName: r.account_name,
        notes: r.notes,
      })),
      tasks: tasks.rows.map((r) => ({
        kind: 'task' as const,
        id: r.id,
        title: taskTitle(r.title, r.props, locale),
        date: day(r.occurred_at),
        taskKind: String(r.props.kind ?? 'todo'),
        done: r.props.done === true,
        nodeId: r.node_id,
        nodeTitle: r.node_title,
      })),
      deadlines: deadlines.rows
        .filter((r) => !taskDays.has(`${r.node_id}|${day(r.value_date)}`))
        .map((r) => ({ kind: 'deadline' as const, id: r.id, key: r.key, date: day(r.value_date), nodeId: r.node_id, nodeTitle: r.node_title, review: r.review })),
      documents: documents.rows.map((r) => ({ kind: 'document' as const, id: r.id, type: r.type, title: r.title, date: day(r.occurred_at), source: r.source })),
    };
  });
}
