import { parseSearchQuery, reciprocalRankFusion } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { vectorLiteral, withTenant } from '../db/db.js';
import { nodeMeta, type NodeMeta } from './node-meta.js';
import { inDomainSql } from './domains.js';
import { findDef, loadDefs, memberSql } from './supertags.js';

export interface SearchParams {
  q: string;
  types?: string[];
  limit?: number;
  domainId?: string;
  /** Include spam (excluded by default). */
  includeSpam?: boolean;
  /** Only e-mails of this class. */
  mailClass?: 'spam' | 'bulk' | 'normal';
  /** Only instances of this supertag (id or key), including supertags extending it. */
  supertag?: string;
  /** `all` (default): every term must match, falling back to any term when nothing does. `any`: rank by how many match. */
  match?: 'all' | 'any';
}

export interface SearchHit {
  node: { id: string; type: string; title: string | null; summary: string | null; occurredAt: Date | null; status: string };
  score: number;
  ranks: Record<string, number>;
  /** Snippet with «« »» around matched terms (rendered safely by the UI). */
  snippet: string | null;
  anchor: unknown;
  /** Facts for a rich result card: sender, amount, due date, domain, flags, preview. */
  meta?: NodeMeta;
}

export interface SearchResult {
  hits: SearchHit[];
  signals: string[];
  tookMs: number;
  /** Milliseconds per stage, for the search debug view. */
  timings: Record<string, number>;
}

/**
 * Hybrid search (design doc §7.2): full-text over chunks, trigram over titles and — when an
 * embedding model is configured — HNSW vector search, fused with Reciprocal Rank Fusion.
 * No LLM in the hot path (invariant 10); the query embedding is a single small model call.
 */
export async function search(ctx: AppContext, actor: Actor, params: SearchParams): Promise<SearchResult> {
  const started = Date.now();
  const raw = params.q.trim();
  const limit = Math.min(params.limit ?? 20, 100);
  if (!raw) return { hits: [], signals: [], tookMs: 0, timings: {} };
  // Everyday language: filler words go, "letzten Monat" / "November" become a date range.
  const parsed = parseSearchQuery(raw);
  const terms = parsed.terms;
  const q = terms.join(' ');
  const range = parsed.range;
  const timings: Record<string, number> = {};
  let lapStart = performance.now();
  const lap = (stage: string) => {
    const now = performance.now();
    timings[stage] = Math.round((now - lapStart) * 10) / 10;
    lapStart = now;
  };

  let queryVector: string | undefined;
  if (ctx.router.available('embed')) {
    try {
      const [v] = await ctx.router.embed([raw], { purpose: 'search', policy: 'local_only' });
      if (v && v.length === ctx.config.EMBED_DIM) queryVector = vectorLiteral(v);
      lap('embed');
    } catch (err) {
      console.warn('[search] query embedding failed, continuing without vectors:', (err as Error).message);
    }
  }

  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const tsqFor = (text: string) => sql`(websearch_to_tsquery('german', ${text}) || websearch_to_tsquery('simple', ${text}))`;
    const anyText = terms.join(' or ');
    const runFts = (tsq: ReturnType<typeof tsqFor>) => sql<{ node_id: string; chunk_id: string; rank: number }>`
      select c.node_id, c.id as chunk_id, ts_rank_cd(c.tsv, ${tsq}) as rank
      from chunk c
      join node n on n.id = c.node_id and n.deleted_at is null
      where c.tsv @@ ${tsq}
      order by rank desc
      limit 200`.execute(tx);
    // All terms first; when no passage has them all, any term counts and more matches rank higher.
    let any = params.match === 'any' && terms.length > 1;
    let tsq = tsqFor(any ? anyText : q);
    let fts = terms.length ? await runFts(tsq) : { rows: [] as Array<{ node_id: string; chunk_id: string; rank: number }> };
    lap('fts');

    // Exact substring hits on titles are strong; trigram look-alikes ("Finanzen" ≈ "Finanzamt")
    // only help when nothing better exists, so they form a separate, weaker signal.
    const like = (x: string) => '%' + x.replace(/[%_\\]/g, (m) => '\\' + m) + '%';
    const pattern = like(q);
    // In "any" mode a title with one of the (longer) terms counts as an exact hit, too.
    const anyPatterns = terms.filter((x) => x.length >= 3).map(like);
    let patterns = any ? anyPatterns : [pattern];
    // MATERIALIZED keeps LIMIT from tempting the planner into a seq scan that evaluates trigram
    // similarity on every row (measured 90 ms → 4 ms on 20k nodes).
    const runTitle = () => sql<{ id: string; exact: boolean }>`
      with cand as materialized (
        select n.id, n.title, n.created_at
        from node n
        where n.deleted_at is null
          and n.title is not null
          and (n.title ilike any(${patterns}::text[]) or ${q} <% n.title)
      )
      select id, title ilike any(${patterns}::text[]) as exact
      from cand
      order by (title ilike any(${patterns}::text[])) desc, word_similarity(${q}, title) desc, created_at desc
      limit 50`.execute(tx);
    let titleRows = terms.length ? await runTitle() : { rows: [] as Array<{ id: string; exact: boolean }> };
    // Nothing has all the terms, in its text or its title: any term counts, more matches rank higher.
    if (!any && terms.length > 1 && fts.rows.length === 0 && !titleRows.rows.some((r) => r.exact)) {
      any = true;
      tsq = tsqFor(anyText);
      patterns = anyPatterns;
      fts = await runFts(tsq);
      titleRows = await runTitle();
    }
    lap('title');

    const vector = queryVector && terms.length
      ? await sql<{ node_id: string; chunk_id: string }>`
          select c.node_id, c.id as chunk_id
          from chunk c
          join node n on n.id = c.node_id and n.deleted_at is null
          where c.embedding is not null
          order by c.embedding <=> ${queryVector}::halfvec
          limit 100`.execute(tx)
      : undefined;

    const lists: Record<string, Array<{ id: string }>> = {
      fts: fts.rows.map((r) => ({ id: r.node_id })),
      title: titleRows.rows.filter((r) => r.exact),
      fuzzy: titleRows.rows.filter((r) => !r.exact),
    };
    lap('vector');
    if (vector) lists.vector = vector.rows.map((r) => ({ id: r.node_id }));
    // Only a date ("gestern", "November"): what happened then, newest first.
    if (range && !terms.length) {
      lists.date = (
        await sql<{ id: string }>`
          select n.id from node n
          where n.deleted_at is null and n.occurred_at >= ${range.from}::date and n.occurred_at < ${range.to}::date
          order by n.occurred_at desc limit 200`.execute(tx)
      ).rows;
    }
    const fused = reciprocalRankFusion(lists, { weights: { title: 1.2, fuzzy: 0.4 } });

    const bestChunk = new Map<string, string>();
    for (const r of [...fts.rows, ...(vector?.rows ?? [])]) if (!bestChunk.has(r.node_id)) bestChunk.set(r.node_id, r.chunk_id);

    // A date range filters afterwards, so it needs a deeper candidate list.
    const candidateIds = fused.slice(0, limit * (range ? 10 : 3)).map((f) => f.id);
    if (candidateIds.length === 0) return { hits: [], signals: Object.keys(lists), tookMs: Date.now() - started, timings };

    let nodesQuery = tx
      .selectFrom('node')
      .select(['id', 'type', 'title', 'summary', 'occurred_at', 'status'])
      .where('id', 'in', candidateIds);
    // Tags, topics and domains are navigation, not results; the ⌘K typeahead finds them by title.
    if (params.types?.length) nodesQuery = nodesQuery.where('type', 'in', params.types);
    else nodesQuery = nodesQuery.where('type', 'not in', ['tag', 'topic', 'domain', 'supertag']);
    if (params.supertag) {
      const defs = await loadDefs(tx, actor);
      const def = findDef(defs, params.supertag);
      nodesQuery = nodesQuery.where(def ? memberSql('node', defs, def.id) : sql<boolean>`false`);
    }
    if (params.domainId) nodesQuery = nodesQuery.where(inDomainSql('node', params.domainId));
    // Spam is only found when asked for (or when filtering by mail class explicitly).
    if (params.mailClass) nodesQuery = nodesQuery.where('mail_class', '=', params.mailClass);
    else if (!params.includeSpam) nodesQuery = nodesQuery.where(sql<boolean>`mail_class is distinct from 'spam'`);
    // The date is checked on typed columns: when it happened, or a dated field (due, invoice date …).
    const inRange = range
      ? sql<boolean>`((node.occurred_at >= ${range.from}::date and node.occurred_at < ${range.to}::date)
          or exists (select 1 from node_field f where f.node_id = node.id and f.review <> 'rejected'
                     and f.value_date >= ${range.from}::date and f.value_date < ${range.to}::date))`
      : undefined;
    let rows = await (inRange ? nodesQuery.where(inRange) : nodesQuery).execute();
    const signals = Object.keys(lists);
    if (inRange) signals.push(rows.length || !terms.length ? 'date' : 'date-relaxed');
    // Nothing in that period: show the best matches anyway rather than an empty list.
    if (inRange && rows.length === 0 && terms.length) rows = await nodesQuery.execute();
    const nodes = new Map(rows.map((n) => [n.id, n]));
    lap('nodes');

    const top = fused.filter((f) => nodes.has(f.id)).slice(0, limit);
    const chunkIds = top.map((f) => bestChunk.get(f.id)).filter((x): x is string => !!x);
    const snippets = chunkIds.length && terms.length
      ? await sql<{ id: string; snippet: string; anchor: unknown }>`
          select c.id, c.anchor,
                 ts_headline('german', c.text, ${tsq},
                   'StartSel=««, StopSel=»», MaxWords=30, MinWords=12, MaxFragments=2, FragmentDelimiter= … ') as snippet
          from chunk c where c.id = any(${chunkIds}::uuid[])`.execute(tx)
      : { rows: [] };
    lap('snippets');
    const snippetByChunk = new Map(snippets.rows.map((s) => [s.id, s]));
    const meta = await nodeMeta(tx, top.map((f) => f.id));
    lap('meta');

    const hits: SearchHit[] = top.map((f) => {
      const n = nodes.get(f.id)!;
      const chunk = snippetByChunk.get(bestChunk.get(f.id) ?? '');
      return {
        node: { id: n.id, type: n.type, title: n.title, summary: n.summary, occurredAt: n.occurred_at, status: n.status },
        score: f.score,
        ranks: f.ranks,
        snippet: chunk?.snippet ?? n.summary,
        anchor: chunk?.anchor ?? null,
        ...(meta.has(f.id) ? { meta: meta.get(f.id)! } : {}),
      };
    });
    return { hits, signals, tookMs: Date.now() - started, timings };
  });
}

/** Typeahead over titles (nodes, topics, people, tags) — trigram only, < 30 ms budget. */
export async function suggest(ctx: AppContext, actor: Actor, q: string, limit = 8) {
  const term = q.trim();
  if (!term) return [];
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const rows = (
      await sql<{ id: string; type: string; title: string; occurred_at: Date | null; summary: string | null }>`
        with cand as materialized (
          select id, type, title, occurred_at, summary from node
          where deleted_at is null and title is not null and mail_class is distinct from 'spam'
            -- A word of the title starts with the term ("Alli" → "Allianz"), or a close strict match for
            -- typos; plain word_similarity let "Alli" match "auf alles".
            and (title ~* ${'\\m' + term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} or ${term} <<% title)
        )
        select id, type, title, occurred_at, summary from cand
        order by (title ilike ${term + '%'}) desc, word_similarity(${term}, title) desc
        limit ${limit}`.execute(tx)
    ).rows;
    const meta = await nodeMeta(tx, rows.map((r) => r.id));
    return rows.map((r) => ({ id: r.id, type: r.type, title: r.title, occurredAt: r.occurred_at, summary: r.summary?.slice(0, 200) ?? null, meta: meta.get(r.id) ?? null }));
  });
}
