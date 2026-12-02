import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { compareImportantMails, mailImportance, relativeDeadline, type MailReason } from '@zettra/core';
import { json, withTenant } from '../db/db.js';
import { inDomainSql } from './domains.js';
import { can } from './groups.js';
import { reviewCounts } from './nodes.js';

/** Everything the Zia start page needs in one round trip. */
export async function dashboard(ctx: AppContext, actor: Actor) {
  const withActions = await can(ctx, actor, 'meetings');
  const data = await withTenant(ctx.db, actor.tenantId, async (tx) => {
    const user = await tx.selectFrom('app_user').select(['display_name']).where('id', '=', actor.userId).executeTakeFirst();

    const counts = await sql<{ type: string; count: number }>`
      select type, count(*)::int as count from node where deleted_at is null group by type`.execute(tx);
    const status = await sql<{ status: string; count: number }>`
      select status, count(*)::int as count from node
      where deleted_at is null and type not in ('topic','tag','person') group by status`.execute(tx);
    const review = await reviewCounts(tx, withActions);

    const recent = await tx
      .selectFrom('node')
      .select(['id', 'type', 'title', 'summary', 'status', 'created_at', 'occurred_at', 'content_kind'])
      .where('deleted_at', 'is', null)
      .where('type', 'not in', ['topic', 'tag', 'person'])
      .orderBy('created_at', 'desc')
      .limit(8)
      .execute();

    // Deadlines detected in documents (due dates, cancel-by, response deadlines).
    const deadlines = await sql<{ field_id: string; key: string; due: Date; node_id: string; title: string | null; review: string; confidence: number }>`
      select f.id as field_id, f.key, f.value_date as due, n.id as node_id, n.title, f.review, f.confidence
      from node_field f join node n on n.id = f.node_id and n.deleted_at is null
      where f.key in ('due_date','cancel_by','response_deadline','renewal_date','end')
        and f.review <> 'rejected'
        and f.value_date >= date_trunc('day', now())
      order by f.value_date asc
      limit 8`.execute(tx);

    const topics = await sql<{ id: string; title: string; count: number }>`
      select t.id, t.title, count(e.id)::int as count
      from node t
      join edge e on e.dst = t.id and e.kind = 'about_topic' and e.review <> 'rejected'
      join node d on d.id = e.src and d.deleted_at is null
      where t.type = 'topic'
      group by t.id, t.title
      order by count desc, t.title
      limit 12`.execute(tx);

    const modelRuns = await sql<{ purpose: string; ok: boolean; count: number; avg_ms: number }>`
      select purpose, ok, count(*)::int as count, avg(latency_ms)::int as avg_ms
      from model_run where created_at > now() - interval '24 hours'
      group by purpose, ok`.execute(tx);

    return {
      userName: user?.display_name ?? '',
      counts: Object.fromEntries(counts.rows.map((r) => [r.type, r.count])),
      status: Object.fromEntries(status.rows.map((r) => [r.status, r.count])),
      reviewPending: review.edges + review.fields + review.actions,
      recent,
      deadlines: deadlines.rows,
      topics: topics.rows,
      modelRuns: modelRuns.rows,
    };
  });

  const jobs = await sql<{ state: string; count: number }>`
    select state::text, count(*)::int as count from pgboss.job
    where name = 'pipeline' and (data->>'tenantId') = ${actor.tenantId}
    group by state`.execute(ctx.db).catch(() => ({ rows: [] as Array<{ state: string; count: number }> }));

  return {
    ...data,
    jobs: Object.fromEntries(jobs.rows.map((r) => [r.state, r.count])),
    models: {
      llm: ctx.router.describeLlm(),
      embed: ctx.router.describe('embed'),
      ocr: ctx.router.describe('ocr'),
      asr: ctx.router.describe('asr'),
    },
    now: new Date().toISOString(),
  };
}

export async function recentJobs(ctx: AppContext, actor: Actor, limit = 100) {
  return (
    await sql<{
      id: string; state: string; data: unknown; created_on: Date; started_on: Date | null; completed_on: Date | null;
      retry_count: number; output: unknown;
    }>`
      select id, state::text, data, created_on, started_on, completed_on, retry_count, output
      from pgboss.job
      where name = 'pipeline' and (data->>'tenantId') = ${actor.tenantId}
      order by created_on desc
      limit ${limit}`.execute(ctx.db)
  ).rows;
}

// ---- Important mails and per-user read/done state ---------------------------------------------

export interface ImportantMail {
  id: string;
  title: string | null;
  date: string;
  from: { id: string; type: string; title: string | null } | null;
  amount: number | null;
  due: string | null;
  case: { id: string; title: string | null } | null;
  openTasks: number;
  unread: boolean;
  score: number;
  reasons: MailReason[];
}

/** How far back "new" mail reaches, and how long a read mail lingers before it leaves the card. */
const MAIL_WINDOW_DAYS = 14;

/**
 * New `normal` mails (never spam, bulk or quarantined) the user has not marked done, ranked by
 * typed signals only — deadlines, amounts, tasks, cases, a known sender (no model call). A mail the
 * user read stays for a day without its unread dot, then leaves; "done" removes it at once.
 */
export async function importantMails(ctx: AppContext, actor: Actor, domainId?: string, limit = 8): Promise<{ items: ImportantMail[]; total: number; unread: number }> {
  const rows = await withTenant(ctx.db, actor.tenantId, async (tx) =>
    (
      await sql<{
        id: string; title: string | null; at: Date; seen_at: Date | null; body: string;
        from_id: string | null; from_type: string | null; from_title: string | null; known: boolean;
        amount: string | null; field_due: Date | null; task_due: Date | null; open_tasks: number;
        case_id: string | null; case_title: string | null;
      }>`
        select n.id, n.title, coalesce(n.occurred_at, n.created_at) as at, s.seen_at,
               left(coalesce(n.summary, (select c.text from chunk c where c.node_id = n.id order by c.ord limit 1), ''), 1500) as body,
               snd.id as from_id, snd.type as from_type, snd.title as from_title,
               coalesce(snd.known, false) as known,
               (select f.value_num from node_field f where f.node_id = n.id and f.key = 'amount_gross' and f.review <> 'rejected' order by f.confidence desc limit 1) as amount,
               (select min(f.value_date) from node_field f where f.node_id = n.id and f.key in ('due_date', 'response_deadline', 'cancel_by') and f.review <> 'rejected') as field_due,
               t.due as task_due, coalesce(t.n, 0)::int as open_tasks,
               k.id as case_id, k.title as case_title
        from node n
        left join node_user_state s on s.node_id = n.id and s.user_id = ${actor.userId}
        left join lateral (
          select o.id, o.type, o.title,
                 -- known: wrote before (another normal mail) or was written to
                 exists(select 1 from edge e2 join node m on m.id = e2.src and m.deleted_at is null
                        where e2.dst = o.id and ((e2.kind = 'sender' and m.id <> n.id and m.mail_class is distinct from 'spam') or e2.kind = 'recipient')) as known
          from edge e join node o on o.id = e.dst and o.deleted_at is null
          where e.src = n.id and e.kind = 'sender' and e.review <> 'rejected'
          order by (o.type = 'org') desc, e.confidence desc limit 1
        ) snd on true
        left join lateral (
          select count(*) as n, min(tn.occurred_at) as due from edge e join node tn on tn.id = e.src and tn.type = 'task' and tn.deleted_at is null
          where e.dst = n.id and e.kind = 'due_for' and e.review <> 'rejected'
            and coalesce((tn.props->>'done')::boolean, false) = false and coalesce((tn.props->>'dismissed')::boolean, false) = false
        ) t on true
        left join lateral (
          select cn.id, cn.title from edge e join node cn on cn.id = e.dst and cn.type = 'case' and cn.deleted_at is null
          where e.src = n.id and e.kind = 'in_case' and e.review <> 'rejected' order by e.created_at limit 1
        ) k on true
        where n.type = 'email' and n.deleted_at is null and n.mail_class = 'normal'
          and n.security is distinct from 'quarantined'
          and coalesce(n.occurred_at, n.created_at) > now() - make_interval(days => ${MAIL_WINDOW_DAYS})
          and s.done_at is null
          and (s.seen_at is null or s.seen_at > now() - interval '1 day')
          and ${domainId ? inDomainSql('n', domainId) : sql<boolean>`true`}
        order by at desc
        limit 200`.execute(tx)
    ).rows,
  );
  const now = Date.now();
  const today = new Date(new Date().toDateString()).getTime();
  const iso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
  const items = rows.map((r) => {
    const dues = [iso(r.field_due), iso(r.task_due)].filter((x): x is string => !!x).sort();
    const due = dues[0] ?? null;
    // Without a typed deadline, "bis Freitag" in the text still ranks the mail (not shown as a date).
    const said = due ? null : relativeDeadline(`${r.title ?? ''}\n${r.body}`, r.at);
    const { score, reasons } = mailImportance({
      dueInDays: due ? Math.round((Date.parse(`${due}T00:00:00`) - today) / 86_400_000) : said ? Math.round((said.getTime() - today) / 86_400_000) : null,
      hasAmount: r.amount !== null,
      openTasks: r.open_tasks,
      inCase: !!r.case_id,
      knownSender: r.known,
      ageHours: (now - r.at.getTime()) / 3_600_000,
    });
    return {
      id: r.id,
      title: r.title,
      date: r.at.toISOString(),
      from: r.from_id ? { id: r.from_id, type: r.from_type!, title: r.from_title } : null,
      amount: r.amount === null ? null : Number(r.amount),
      due,
      case: r.case_id ? { id: r.case_id, title: r.case_title } : null,
      openTasks: r.open_tasks,
      unread: !r.seen_at,
      score,
      reasons,
    };
  });
  items.sort(compareImportantMails);
  return { items: items.slice(0, limit), total: items.length, unread: items.filter((i) => i.unread).length };
}

/** Marks a node seen / done for this user only (null-able toggles); false if the node is not visible. */
export async function setNodeState(ctx: AppContext, actor: Actor, nodeId: string, patch: { seen?: boolean; done?: boolean; pinned?: boolean }): Promise<boolean> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const node = await tx.selectFrom('node').select('id').where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!node) return false;
    const now = new Date();
    const set = {
      ...(patch.seen !== undefined ? { seen_at: patch.seen ? now : null } : {}),
      ...(patch.done !== undefined ? { done_at: patch.done ? now : null } : {}),
      ...(patch.pinned !== undefined ? { pinned_at: patch.pinned ? now : null } : {}),
      // Done implies seen.
      ...(patch.done ? { seen_at: now } : {}),
      updated_at: now,
    };
    await tx
      .insertInto('node_user_state')
      .values({ tenant_id: actor.tenantId, user_id: actor.userId, node_id: nodeId, seen_at: null, done_at: null, pinned_at: null, ...set })
      .onConflict((oc) => oc.columns(['user_id', 'node_id']).doUpdateSet(set))
      .execute();
    return true;
  });
}

// ---- Card layout ---------------------------------------------------------------------------

export interface DashboardLayout {
  order: string[];
  hidden: string[];
  collapsed: string[];
}

export async function getLayout(ctx: AppContext, actor: Actor): Promise<DashboardLayout | null> {
  const row = await withTenant(ctx.db, actor.tenantId, (tx) => tx.selectFrom('app_user').select('dashboard').where('id', '=', actor.userId).executeTakeFirst());
  return (row?.dashboard as DashboardLayout | null) ?? null;
}

/** null resets to the default layout. */
export async function setLayout(ctx: AppContext, actor: Actor, layout: DashboardLayout | null): Promise<void> {
  await withTenant(ctx.db, actor.tenantId, (tx) =>
    tx.updateTable('app_user').set({ dashboard: layout ? json(layout) : null }).where('id', '=', actor.userId).execute(),
  );
}
