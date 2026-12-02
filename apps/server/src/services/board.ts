import type { Locale } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { withTenant, type Tx } from '../db/db.js';
import { inDomainSql } from './domains.js';
import { taskTitle } from './assistant.js';

/**
 * The Kanban board over task nodes (migration 0031). Columns: backlog · todo · doing come from
 * `task_board`, done is `props.done` — so a task ticked off anywhere lands in "Erledigt" and one
 * re-opened anywhere goes back to the column it left.
 */

export const BOARD_STATUSES = ['backlog', 'todo', 'doing', 'done'] as const;
export type BoardStatus = (typeof BOARD_STATUSES)[number];
export type OpenStatus = Exclude<BoardStatus, 'done'>;

/** Cards per column the board loads; placed cards always come along. */
const COLUMN_LIMIT = 300;
/** A key longer than this makes the server renumber its column (keys grow when cards keep landing in one gap). */
const REBALANCE_AT = 64;

/** Natural place of a task nobody has moved: by due date (undated last), then by age (uuidv7). */
const NATURAL_RANK = sql<string>`('u' || coalesce(to_char(t.occurred_at, 'YYYYMMDD'), '99999999') || replace(t.id::text, '-', '') || 'v')`;
const DONE = sql<boolean>`coalesce((t.props->>'done')::boolean, false)`;

export interface BoardCard {
  id: string;
  title: string;
  kind: string;
  status: BoardStatus;
  rank: string;
  due: string | null;
  doneAt: string | null;
  assignee: { id: string | null; title: string } | null;
  case: { id: string; title: string | null } | null;
  /** Machine-made and not yet touched by the person: 'zia' (found in a document) or 'agent' (MCP). */
  machine: 'zia' | 'agent' | null;
  /** Assigned to the account's own person node, or nobody's and created by this person ("Nur meine"). */
  mine: boolean;
}

export interface Board {
  cards: BoardCard[];
  /** Done cards older than the window, which "show all" would add. */
  hiddenDone: number;
  /** Cards per column beyond the load limit. */
  truncated: Record<BoardStatus, number>;
  /** Open tasks outside the selected domain (they have none or another one). */
  outsideDomain: number;
  /** The account is linked to its person node ("Das bin ich"), so assigned cards can be "mine". */
  linked: boolean;
}

/** Every open task plus the done ones of the last `doneDays` (all with `doneDays = null`), per column at most COLUMN_LIMIT. */
export async function boardTasks(
  ctx: AppContext,
  actor: Actor,
  opts: { doneDays: number | null; domainId?: string | undefined; locale?: Locale },
): Promise<Board> {
  const cutoff = opts.doneDays === null ? null : new Date(Date.now() - opts.doneDays * 86_400_000).toISOString();
  return withTenant(ctx.db, actor, async (tx) => {
    const doneAt = sql`coalesce(t.props->>'doneAt', to_char(t.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))`;
    const live = sql`t.type = 'task' and t.deleted_at is null and coalesce((t.props->>'dismissed')::boolean, false) = false`;
    const inDomain = opts.domainId ? inDomainSql('t', opts.domainId) : sql<boolean>`true`;
    const rows = await sql<{
      id: string; title: string; props: Record<string, unknown>; source: string | null; due: string | null;
      done: boolean; done_at: string; col: BoardStatus; rank: string; placed_by_user: boolean; rn: number; total: number;
      assignee_id: string | null; assignee: string | null; case_id: string | null; case_title: string | null; mine: boolean;
    }>`
      with base as (
        select t.*, ${DONE} as done, ${doneAt} as done_at,
               case when ${DONE} then 'done' else coalesce(b.status, 'todo') end as col,
               coalesce(b.rank, ${NATURAL_RANK}) as rank, b.node_id is not null as placed,
               coalesce(b.origin = 'user', false) as placed_by_user
        from node t left join task_board b on b.node_id = t.id
        where ${live} and ${inDomain}
          and (not ${DONE} or ${cutoff}::text is null or ${doneAt} >= ${cutoff})
      ), ranked as (
        select base.*,
               row_number() over (partition by col order by case when done then done_at end desc, rank collate "C", id) as rn,
               count(*) over (partition by col)::int as total
        from base
      )
      select t.id, t.title, t.props, t.source, to_char(t.occurred_at, 'YYYY-MM-DD') as due, t.done, t.done_at, t.col, t.rank,
             t.placed_by_user, t.rn::int, t.total,
             a.id as assignee_id, a.title as assignee, cs.id as case_id, cs.title as case_title,
             -- Mine: assigned to my person node; or assigned to nobody (no edge, no bare name) and mine.
             case when a.id is not null then a.id = me.person_id
                  else t.props->>'assigneeName' is null and t.owner_id = zettra_user() end as mine
      from ranked t
      left join app_user me on me.id = zettra_user()
      left join lateral (
        select p.id, p.title from edge x join node p on p.id = x.dst and p.deleted_at is null
        where x.src = t.id and x.kind = 'assigned_to' and x.review <> 'rejected'
        order by x.review = 'confirmed' desc limit 1) a on true
      left join lateral (
        -- The task's case: it is in one itself, or the item it is for is (or is the case).
        select c.id, c.title from node c
        where c.type = 'case' and c.deleted_at is null and (
          c.id in (select f.dst from edge f where f.src = t.id and f.kind = 'due_for')
          or c.id in (select e.dst from edge e where e.kind = 'in_case' and e.review <> 'rejected'
                      and (e.src = t.id or e.src in (select f.dst from edge f where f.src = t.id and f.kind = 'due_for'))))
        limit 1) cs on true
      where t.rn <= ${COLUMN_LIMIT} or t.placed
      order by t.col, t.rn`.execute(tx);
    const linked = !!actor.userId && !!(await tx.selectFrom('app_user').select('person_id').where('id', '=', actor.userId).executeTakeFirst())?.person_id;
    const extra = await sql<{ hidden: number; outside: number }>`
      select count(*) filter (where ${DONE} and ${cutoff}::text is not null and ${doneAt} < ${cutoff} and ${inDomain})::int as hidden,
             count(*) filter (where not ${DONE} and not ${inDomain})::int as outside
      from node t where ${live}`.execute(tx);
    const truncated = { backlog: 0, todo: 0, doing: 0, done: 0 };
    const loaded = { backlog: 0, todo: 0, doing: 0, done: 0 };
    for (const r of rows.rows) loaded[r.col]++;
    for (const r of rows.rows) truncated[r.col] = Math.max(0, r.total - loaded[r.col]);
    return {
      hiddenDone: extra.rows[0]?.hidden ?? 0,
      outsideDomain: opts.domainId ? (extra.rows[0]?.outside ?? 0) : 0,
      truncated,
      linked,
      cards: rows.rows.map((r) => {
        const props = r.props ?? {};
        const assigneeName = r.assignee ?? (typeof props.assigneeName === 'string' ? props.assigneeName : null);
        // Once the person placed the card it is theirs: no "unreviewed machine" badge.
        const untouched = !r.placed_by_user;
        return {
          id: r.id,
          title: taskTitle(r.title, props, opts.locale ?? 'de'),
          kind: String(props.kind ?? 'todo'),
          status: r.col,
          rank: r.rank,
          due: r.due,
          doneAt: r.done ? r.done_at : null,
          assignee: assigneeName ? { id: r.assignee ? r.assignee_id : null, title: assigneeName } : null,
          case: r.case_id ? { id: r.case_id, title: r.case_title } : null,
          machine: !untouched ? null : r.source === 'agent' && props.review === 'unreviewed' ? 'agent' : r.source === 'action' && !props.userEdited ? 'zia' : null,
          mine: !!r.mine,
        };
      }),
    };
  });
}

/**
 * Puts a task into an open column, at `rank` (or where it is / its natural place). An agent's
 * placement never replaces the person's (invariant 5): 'refused' then; 'missing' when the task is
 * not visible.
 */
export async function placeOnBoard(tx: Tx, actor: Actor, id: string, status: OpenStatus, rank: string | undefined, origin: 'user' | 'agent'): Promise<'ok' | 'refused' | 'missing'> {
  const r = await sql<{ node_id: string }>`
    insert into task_board as b (node_id, tenant_id, status, rank, origin)
    select t.id, ${actor.tenantId}, ${status}, coalesce(${rank ?? null}::text, ${NATURAL_RANK}), ${origin}
    from node t where t.id = ${id} and t.type = 'task'
    on conflict (node_id) do update set status = excluded.status, rank = coalesce(${rank ?? null}::text, b.rank), origin = excluded.origin, updated_at = now()
      where ${origin}::text = 'user' or b.origin <> 'user'
    returning b.node_id, b.rank`.execute(tx);
  if (!r.rows.length) {
    const exists = await tx.selectFrom('node').select('id').where('id', '=', id).where('type', '=', 'task').executeTakeFirst();
    return exists ? 'refused' : 'missing';
  }
  if ((rank ?? '').length > REBALANCE_AT) await rebalance(tx, actor, status);
  return 'ok';
}

/**
 * Renumbers one open column with short, evenly spaced keys in its current order. Cards that had no
 * row get one with origin 'system' (not a decision of the person). Only `task_board` changes.
 * shortcut: only what this person sees is renumbered — another member's personal tasks keep their
 * keys and may shift a little; upgrade to a system-scoped job if that ever matters.
 */
export async function rebalance(tx: Tx, actor: Actor, status: OpenStatus): Promise<void> {
  await sql`
    insert into task_board as b (node_id, tenant_id, status, rank, origin)
    select c.id, ${actor.tenantId}, ${status}, lpad(c.n::text, 7, '0') || 'i', 'system'
    from (
      select t.id, row_number() over (order by coalesce(x.rank, ${NATURAL_RANK}) collate "C", t.id) as n
      from node t left join task_board x on x.node_id = t.id
      where t.type = 'task' and t.deleted_at is null and not ${DONE}
        and coalesce((t.props->>'dismissed')::boolean, false) = false and coalesce(x.status, 'todo') = ${status}
    ) c
    on conflict (node_id) do update set rank = excluded.rank`.execute(tx);
}
