import { createHash } from 'node:crypto';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { withTenant } from '../db/db.js';
import { CASE_MEMBER_TYPES } from './cases.js';
import { search } from './search.js';

/**
 * Help for cases beyond the automatic assembly (services/cases.ts):
 *
 * - while creating a case: entries matching its name;
 * - inside a case: entries that share people, organisations or topics with its members and fall
 *   into its time window;
 * - "recognised cases": groups the strict assembly cannot see — three or more letters from the
 *   same organisation about the same topic within a few months, with no reference number. These
 *   are only offered (the user decides); a dismissed group is not offered again.
 *
 * Everything here is a suggestion with reasons; nothing is written until the user accepts.
 */

export interface MemberSuggestion {
  id: string;
  type: string;
  title: string | null;
  date: string | null;
  score: number;
  reasons: string[];
  inCase: { id: string; title: string | null } | null;
}

const PARTY_EDGES = ['sender', 'recipient', 'participant', 'mentions'];
const WINDOW_DAYS = 45;

/** Entries matching a (new) case's name — for "Neuer Vorgang". */
export async function suggestForTitle(ctx: AppContext, actor: Actor, title: string, limit = 12): Promise<MemberSuggestion[]> {
  const q = title.trim();
  if (q.length < 2) return [];
  const r = await search(ctx, actor, { q, limit, types: CASE_MEMBER_TYPES });
  return r.hits.map((h) => ({
    id: h.node.id,
    type: h.node.type,
    title: h.node.title,
    date: h.node.occurredAt ? new Date(h.node.occurredAt).toISOString().slice(0, 10) : null,
    score: Math.round(h.score * 1000) / 1000,
    reasons: [h.meta?.from?.title ? `${h.meta.from.title}` : 'Treffer im Text'],
    inCase: h.meta?.case ?? null,
  }));
}

/** Entries that probably belong to an existing case: shared parties and topics, near in time. */
export async function suggestForCase(ctx: AppContext, actor: Actor, caseId: string, limit = 10): Promise<MemberSuggestion[]> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const rows = await sql<{
      id: string; type: string; title: string | null; occurred_at: Date | null; parties: string[] | null; topics: string[] | null; days_off: number | null; in_case_id: string | null; in_case_title: string | null;
    }>`
      with members as (
        select m.id, m.occurred_at from edge e join node m on m.id = e.src and m.deleted_at is null
        where e.dst = ${caseId} and e.kind = 'in_case' and e.review <> 'rejected'
      ),
      span as (select min(occurred_at) as first, max(occurred_at) as last from members),
      parties as (
        select distinct e.dst as id, p.title from edge e join node p on p.id = e.dst and p.type in ('org', 'person')
        where e.src in (select id from members) and e.kind = any(${PARTY_EDGES}::text[]) and e.review <> 'rejected'
      ),
      topics as (
        select distinct e.dst as id, t.title from edge e join node t on t.id = e.dst and t.type = 'topic'
        where e.src in (select id from members) and e.kind = 'about_topic' and e.review <> 'rejected'
      ),
      cand as (
        select n.id, n.type, n.title, n.occurred_at,
          array_agg(distinct pa.title) filter (where pa.id is not null) as parties,
          array_agg(distinct tp.title) filter (where tp.id is not null) as topics
        from node n
        left join edge pe on pe.src = n.id and pe.kind = any(${PARTY_EDGES}::text[]) and pe.review <> 'rejected'
        left join parties pa on pa.id = pe.dst
        left join edge te on te.src = n.id and te.kind = 'about_topic' and te.review <> 'rejected'
        left join topics tp on tp.id = te.dst
        where n.deleted_at is null and n.type = any(${CASE_MEMBER_TYPES}::text[]) and n.mail_class is distinct from 'spam'
          and coalesce((n.props->>'bulk')::boolean, false) = false
          and n.id not in (select id from members)
          and not exists (select 1 from edge x where x.src = n.id and x.dst = ${caseId} and x.kind = 'in_case')
        group by n.id
        having count(pa.id) > 0
      )
      select c.*,
        case when s.first is null or c.occurred_at is null then null
             else greatest(0, extract(epoch from greatest(s.first - c.occurred_at, c.occurred_at - s.last)) / 86400)::int end as days_off,
        k.id as in_case_id, k.title as in_case_title
      from cand c cross join span s
      left join lateral (
        select cn.id, cn.title from edge e join node cn on cn.id = e.dst and cn.type = 'case' and cn.deleted_at is null
        where e.src = c.id and e.kind = 'in_case' and e.review <> 'rejected' limit 1
      ) k on true
      limit 200`.execute(tx);
    return rows.rows
      .map((r) => {
        const parties = r.parties ?? [];
        const topics = r.topics ?? [];
        const near = r.days_off === null ? 0 : r.days_off <= 0 ? 1 : r.days_off <= WINDOW_DAYS ? 1 - r.days_off / WINDOW_DAYS : 0;
        const score = parties.length * 2 + topics.length + near * 1.5;
        const reasons = [...parties.map((p) => p), ...topics.map((t) => `#${t}`), ...(near > 0 ? [r.days_off === 0 ? 'im Zeitraum' : `${r.days_off} Tage daneben`] : [])];
        return {
          id: r.id,
          type: r.type,
          title: r.title,
          date: r.occurred_at ? r.occurred_at.toISOString().slice(0, 10) : null,
          score: Math.round(score * 100) / 100,
          reasons,
          inCase: r.in_case_id ? { id: r.in_case_id, title: r.in_case_title } : null,
        };
      })
      // One shared party alone is weak (every letter from the Stadtwerke): need a topic or time too.
      .filter((s) => s.score >= 3)
      .sort((a, b) => b.score - a.score)
      .slice(0, limit);
  });
}

export interface CaseCandidate {
  key: string;
  title: string;
  org: { id: string; title: string | null };
  topic: { id: string; title: string | null };
  nodeIds: string[];
  first: string | null;
  last: string | null;
}

/**
 * Groups worth a case: ≥ 3 entries (not in any case, not bulk/spam) from the same organisation on
 * the same topic, each within 120 days of the next. Dismissed groups (by key) are skipped.
 */
export async function caseCandidates(ctx: AppContext, actor: Actor, limit = 8): Promise<CaseCandidate[]> {
  const tenant = await ctx.db.selectFrom('tenant').select('settings').where('id', '=', actor.tenantId).executeTakeFirstOrThrow();
  const dismissed = new Set(((tenant.settings as { caseCandidatesDismissed?: string[] }).caseCandidatesDismissed ?? []));
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const rows = await sql<{ org_id: string; org_title: string | null; topic_id: string; topic_title: string | null; id: string; at: Date | null }>`
      select o.id as org_id, o.title as org_title, t.id as topic_id, t.title as topic_title, n.id, n.occurred_at as at
      from node n
      join edge se on se.src = n.id and se.kind = 'sender' and se.review <> 'rejected'
      join node o on o.id = se.dst and o.type = 'org' and o.deleted_at is null
      join edge te on te.src = n.id and te.kind = 'about_topic' and te.review <> 'rejected'
      join node t on t.id = te.dst and t.type = 'topic'
      where n.deleted_at is null and n.type = any(${CASE_MEMBER_TYPES}::text[]) and n.mail_class is distinct from 'spam'
        and coalesce((n.props->>'bulk')::boolean, false) = false
        and not exists (select 1 from edge c where c.src = n.id and c.kind = 'in_case' and c.review <> 'rejected')
      order by o.id, t.id, n.occurred_at nulls last`.execute(tx);
    const groups = new Map<string, typeof rows.rows>();
    for (const r of rows.rows) {
      const g = groups.get(`${r.org_id}|${r.topic_id}`) ?? [];
      g.push(r);
      groups.set(`${r.org_id}|${r.topic_id}`, g);
    }
    const out: CaseCandidate[] = [];
    const used = new Set<string>();
    for (const g of groups.values()) {
      // Split into runs where neighbours are ≤ 120 days apart.
      let run: typeof g = [];
      const runs: Array<typeof g> = [];
      for (const r of g) {
        const prev = run.at(-1);
        if (prev && prev.at && r.at && (r.at.getTime() - prev.at.getTime()) / 86_400_000 > 120) {
          runs.push(run);
          run = [];
        }
        run.push(r);
      }
      runs.push(run);
      for (const r of runs) {
        const ids = [...new Set(r.map((x) => x.id))].filter((id) => !used.has(id));
        if (ids.length < 3) continue;
        // Keyed by organisation, topic and the run's first entry: a dismissed group stays dismissed when
        // later letters join it; a separate run (after a gap of > 120 days) is a new candidate.
        const key = createHash('sha256').update(`${r[0]!.org_id}|${r[0]!.topic_id}|${r[0]!.id}`).digest('hex').slice(0, 16);
        if (dismissed.has(key)) continue;
        ids.forEach((id) => used.add(id));
        const dates = r.map((x) => x.at).filter((d): d is Date => !!d).sort((a, b) => a.getTime() - b.getTime());
        out.push({
          key,
          title: `${r[0]!.org_title ?? '?'} · ${r[0]!.topic_title ?? '?'}`,
          org: { id: r[0]!.org_id, title: r[0]!.org_title },
          topic: { id: r[0]!.topic_id, title: r[0]!.topic_title },
          nodeIds: ids,
          first: dates[0]?.toISOString().slice(0, 10) ?? null,
          last: dates.at(-1)?.toISOString().slice(0, 10) ?? null,
        });
      }
    }
    return out.sort((a, b) => b.nodeIds.length - a.nodeIds.length).slice(0, limit);
  });
}

/** "Nicht als Vorgang vorschlagen": the group's key is remembered and skipped from now on. */
export async function dismissCandidate(ctx: AppContext, actor: Actor, key: string): Promise<void> {
  await ctx.db
    .updateTable('tenant')
    .set({
      settings: sql`jsonb_set(settings, '{caseCandidatesDismissed}', coalesce(settings->'caseCandidatesDismissed', '[]'::jsonb) || to_jsonb(${key}::text))`,
    })
    .where('id', '=', actor.tenantId)
    .execute();
}
