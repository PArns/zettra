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

/** Natural place of a task nobody has moved: by due date (undated last), then by age (uuidv7). */
const NATURAL_RANK = sql<string>`('u' || coalesce(to_char(t.occurred_at, 'YYYYMMDD'), '99999999') || replace(t.id::text, '-', '') || 'v')`;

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
  /** The person's own and not handed to anyone. */
  mine: boolean;
}

/**
 * Every open task plus the done ones of the last `doneDays` (all with `doneDays = null`).
 * `hiddenDone` counts the older done ones the "show all" link would add.
 */
export async function boardTasks(
  ctx: AppContext,
  actor: Actor,
  opts: { doneDays: number | null; domainId?: string | undefined; locale?: Locale },
): Promise<{ cards: BoardCard[]; hiddenDone: number }> {
  const cutoff = opts.doneDays === null ? null : new Date(Date.now() - opts.doneDays * 86_400_000).toISOString();
  return withTenant(ctx.db, actor, async (tx) => {
    const doneAt = sql`coalesce(t.props->>'doneAt', to_char(t.updated_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))`;
    const base = sql`t.type = 'task' and t.deleted_at is null
      and coalesce((t.props->>'dismissed')::boolean, false) = false
      and ${opts.domainId ? inDomainSql('t', opts.domainId) : sql<boolean>`true`}`;
    const rows = await sql<{
      id: string; title: string; props: Record<string, unknown>; source: string | null; owner_id: string | null; due: string | null;
      done: boolean; done_at: string; status: OpenStatus | null; rank: string;
      assignee_id: string | null; assignee: string | null; case_id: string | null; case_title: string | null;
    }>`
      select t.id, t.title, t.props, t.source, t.owner_id, to_char(t.occurred_at, 'YYYY-MM-DD') as due,
             coalesce((t.props->>'done')::boolean, false) as done, ${doneAt} as done_at,
             b.status, coalesce(b.rank, ${NATURAL_RANK}) as rank,
             a.id as assignee_id, a.title as assignee, cs.id as case_id, cs.title as case_title
      from node t
      left join task_board b on b.node_id = t.id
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
      where ${base}
        and (coalesce((t.props->>'done')::boolean, false) = false or ${cutoff}::text is null or ${doneAt} >= ${cutoff})
      order by done, case when coalesce((t.props->>'done')::boolean, false) then ${doneAt} end desc, coalesce(b.rank, ${NATURAL_RANK}) collate "C"
      limit 1500`.execute(tx);
    const hidden = cutoff
      ? await sql<{ n: number }>`select count(*)::int as n from node t where ${base}
          and coalesce((t.props->>'done')::boolean, false) and ${doneAt} < ${cutoff}`.execute(tx)
      : null;
    return {
      hiddenDone: hidden?.rows[0]?.n ?? 0,
      cards: rows.rows.map((r) => {
        const props = r.props ?? {};
        const assigneeName = r.assignee ?? (typeof props.assigneeName === 'string' ? props.assigneeName : null);
        return {
          id: r.id,
          title: taskTitle(r.title, props, opts.locale ?? 'de'),
          kind: String(props.kind ?? 'todo'),
          status: r.done ? 'done' : (r.status ?? 'todo'),
          rank: r.rank,
          due: r.due,
          doneAt: r.done ? r.done_at : null,
          assignee: assigneeName ? { id: r.assignee ? r.assignee_id : null, title: assigneeName } : null,
          case: r.case_id ? { id: r.case_id, title: r.case_title } : null,
          machine: r.source === 'agent' && props.review === 'unreviewed' ? 'agent' : r.source === 'action' && !props.userEdited ? 'zia' : null,
          // SPEC-GAP: an account is not linked to its person node, so "assigned to me" cannot be told from "assigned to someone else".
          mine: !assigneeName && r.owner_id === (actor.userId || null),
        };
      }),
    };
  });
}

/**
 * Puts a task into an open column, at `rank` (or where it is / its natural place). An agent's
 * placement never replaces the person's (invariant 5); false when refused or the task is not visible.
 */
export async function placeOnBoard(tx: Tx, actor: Actor, id: string, status: OpenStatus, rank: string | undefined, origin: 'user' | 'agent'): Promise<boolean> {
  const r = await sql<{ node_id: string }>`
    insert into task_board as b (node_id, tenant_id, status, rank, origin)
    select t.id, ${actor.tenantId}, ${status}, coalesce(${rank ?? null}::text, ${NATURAL_RANK}), ${origin}
    from node t where t.id = ${id} and t.type = 'task'
    on conflict (node_id) do update set status = excluded.status, rank = coalesce(${rank ?? null}::text, b.rank), origin = excluded.origin, updated_at = now()
      where ${origin}::text = 'user' or b.origin = 'agent'
    returning b.node_id`.execute(tx);
  return r.rows.length > 0;
}
