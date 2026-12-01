import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { withTenant } from '../db/db.js';

/** Everything the Jarvis start page needs in one round trip. */
export async function dashboard(ctx: AppContext, actor: Actor) {
  const data = await withTenant(ctx.db, actor.tenantId, async (tx) => {
    const user = await tx.selectFrom('app_user').select(['display_name']).where('id', '=', actor.userId).executeTakeFirst();

    const counts = await sql<{ type: string; count: number }>`
      select type, count(*)::int as count from node where deleted_at is null group by type`.execute(tx);
    const status = await sql<{ status: string; count: number }>`
      select status, count(*)::int as count from node
      where deleted_at is null and type not in ('topic','tag','person') group by status`.execute(tx);
    const review = await sql<{ count: number }>`
      select ((select count(*) from edge where review = 'unreviewed' and origin in ('model','heuristic'))
            + (select count(*) from node_field where review = 'unreviewed'))::int as count`.execute(tx);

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
      reviewPending: review.rows[0]?.count ?? 0,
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
      llm: ctx.router.describe('llm'),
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
