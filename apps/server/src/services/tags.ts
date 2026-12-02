import {
  builtinTitle,
  descriptionHints,
  DESCRIPTION_MIN_HITS,
  facetSegment,
  foldWord,
  matchHints,
  type DateRange,
  type FolderFacet,
  type Locale,
} from '@zettra/core';
import { sql, type RawBuilder } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, vectorLiteral, withTenant, type Tx } from '../db/db.js';
import { hash, logModelRun, saveExtraction } from '../pipeline/pipeline.js';
import { nodeMeta, type NodeMeta } from './node-meta.js';
import { recordFeedback } from './nodes.js';

/**
 * Tags (design §16k). What the user sees as a "Tag" is a labelling node: a free tag
 * (`node.type='tag'`, edge `tagged_with`) or a topic (`'topic'`, edge `about_topic`). Both get the
 * same page, description, parent and filter; the edge kind follows the tag's type.
 *
 * `filterSql` is the one filter engine behind the search chips, the tag page, the folder view and
 * Ask's sums: tags ANDed (a tag includes its descendants), doc types, and a period on `occurred_at`
 * — all typed columns, no model (invariants 6, 10, 12).
 */

export const TAG_TYPES = ['tag', 'topic'] as const;
export const MEMBER_KINDS = ['tagged_with', 'about_topic'] as const;
/** Navigation nodes are never members of a filtered set. */
const NAV_TYPES = ['tag', 'topic', 'domain', 'supertag'];

export const memberKind = (tagType: string) => (tagType === 'topic' ? 'about_topic' : 'tagged_with');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TagRow {
  id: string;
  type: string;
  title: string;
  key: string | null;
  parent_id: string | null;
}

/** The tags the acting person can see (RLS), titles localised for built-in topics. */
export async function visibleTags(tx: Tx, locale: Locale = 'de'): Promise<TagRow[]> {
  const rows = (
    await sql<TagRow>`select id, type, title, props->>'key' as key, parent_id from node
      where type in ('tag', 'topic') and deleted_at is null and title is not null order by title`.execute(tx)
  ).rows;
  return rows.map((r) => ({ ...r, title: builtinTitle(r.key, r.title, locale) ?? r.title }));
}

/** A tag filter entry: the name asked for and every tag it names (same name as tag and topic, any case). */
export interface ResolvedTag {
  name: string;
  ids: string[];
  title: string | null;
}

/** Names (or ids) → tags. A name matches a title case-insensitively and in singular/plural ("Arztrechnungen"). */
export function resolveTagNames(tags: TagRow[], names: string[], stored: TagRow[] = tags): ResolvedTag[] {
  return names.map((name) => {
    if (UUID.test(name)) {
      const t = tags.find((x) => x.id === name.toLowerCase());
      return { name, ids: t ? [t.id] : [], title: t?.title ?? null };
    }
    const f = foldWord(name);
    // The localised and the stored (German) title both name a built-in topic.
    const hit = tags.filter((t, i) => foldWord(t.title) === f || foldWord(stored[i]?.title ?? '') === f);
    return { name, ids: hit.map((t) => t.id), title: hit[0]?.title ?? null };
  });
}

export interface NodeFilter {
  tags: ResolvedTag[];
  types: string[];
  range?: DateRange;
}

export const emptyFilter = (f: NodeFilter) => !f.tags.length && !f.types.length && !f.range;

/** Members of one tag or any of its descendants, as a boolean on `alias`. */
function memberOf(alias: string, ids: string[]): RawBuilder<boolean> {
  if (!ids.length) return sql<boolean>`false`;
  return sql<boolean>`exists (
    select 1 from edge e
    where e.src = ${sql.ref(`${alias}.id`)} and e.kind in ('tagged_with', 'about_topic') and e.review <> 'rejected'
      and e.dst in (
        with recursive d(id) as (
          select unnest(${ids}::uuid[])
          union
          select c.id from node c join d on c.parent_id = d.id where c.deleted_at is null
        )
        select id from d))`;
}

/** The shared filter: live, not navigation, every tag (with descendants), any of the types, in the period. */
export function filterSql(alias: string, f: NodeFilter): RawBuilder<boolean> {
  const a = (col: string) => sql.ref(`${alias}.${col}`);
  const parts: RawBuilder<boolean>[] = [sql<boolean>`${a('deleted_at')} is null`, sql<boolean>`${a('type')} not in (${sql.join(NAV_TYPES)})`];
  for (const t of f.tags) parts.push(memberOf(alias, t.ids));
  if (f.types.length)
    parts.push(sql<boolean>`exists (select 1 from node_field ft where ft.node_id = ${a('id')} and ft.key = 'doc_type' and ft.review <> 'rejected' and ft.value_text in (${sql.join(f.types)}))`);
  if (f.range) parts.push(sql<boolean>`${a('occurred_at')} >= ${f.range.from}::date and ${a('occurred_at')} < ${f.range.to}::date`);
  return sql<boolean>`(${sql.join(parts, sql` and `)})`;
}

/**
 * Count and amount total of a set of nodes (ids subquery); the best amount per node (user > confirmed > confidence).
 * SPEC-GAP: summed as EUR, the `currency` field is not checked.
 */
export function totalsSql(idsSubquery: RawBuilder<unknown>) {
  return sql<{ count: number; sum: string | null; with_amount: number }>`
    select (select count(*)::int from (${idsSubquery}) s) as count,
           sum(a.v) as sum, count(a.v)::int as with_amount
    from (
      select distinct on (f.node_id) f.value_num as v
      from node_field f
      where f.node_id in (${idsSubquery}) and f.key = 'amount_gross' and f.review <> 'rejected' and f.value_num is not null
      order by f.node_id, (f.origin = 'user') desc, (f.review in ('confirmed', 'corrected')) desc, f.confidence desc
    ) a`;
}

export interface Totals {
  count: number;
  /** Sum of amounts (EUR) over the members that have one; null when none has. */
  sum: number | null;
  withAmount: number;
}

export async function totals(tx: Tx, idsSubquery: RawBuilder<unknown>): Promise<Totals> {
  const r = (await totalsSql(idsSubquery).execute(tx)).rows[0];
  return { count: r?.count ?? 0, sum: r?.sum !== null && r?.sum !== undefined ? Number(r.sum) : null, withAmount: r?.with_amount ?? 0 };
}

// ---- Folder view: facets of a filtered set --------------------------------------------------------

export interface TagFacet {
  id: string;
  type: string;
  title: string;
  parentId: string | null;
  count: number;
  /** A child of a tag already on the path: shown first, as a subfolder. */
  child: boolean;
}

export interface FolderItem {
  id: string;
  type: string;
  title: string | null;
  occurredAt: Date | null;
  review: string | null;
  meta: NodeMeta | null;
}

export interface FolderView {
  path: Array<FolderFacet & { segment: string; title: string; ids?: string[] }>;
  totals: Totals;
  tags: TagFacet[];
  years: Array<{ year: number; count: number }>;
  types: Array<{ key: string; count: number }>;
  items: FolderItem[];
}

/**
 * One level of the folder tree: the set the path selects, the facets that still narrow it (tags that
 * co-occur, rolled up to their ancestors; years; doc types), its totals and its newest items. A few
 * grouped queries per level, every one under RLS.
 */
export async function folderView(
  ctx: AppContext,
  actor: Actor,
  facets: FolderFacet[],
  opts: { locale?: Locale; limit?: number; offset?: number; sort?: 'asc' | 'desc'; tagId?: string } = {},
): Promise<FolderView> {
  return withTenant(ctx.db, actor, async (tx) => {
    const all = await visibleTags(tx, opts.locale);
    const stored = await visibleTags(tx, 'de');
    const tagNames = facets.flatMap((f) => (f.kind === 'tag' ? [f.name] : []));
    const resolved = resolveTagNames(all, tagNames, stored);
    const filter: NodeFilter = {
      tags: resolved,
      types: facets.flatMap((f) => (f.kind === 'type' ? [f.key] : [])),
      ...(facets.find((f) => f.kind === 'period') ? { range: (facets.find((f) => f.kind === 'period') as Extract<FolderFacet, { kind: 'period' }>).range } : {}),
    };
    const set = sql`select n.id from node n where ${filterSql('n', filter)}`;
    const sum = await totals(tx, set);
    const root = emptyFilter(filter);

    const chosen = new Set(resolved.flatMap((r) => r.ids));
    // Ancestors of a chosen tag never narrow it (every member of Zahnarzt is in Arzt).
    const above = new Set<string>();
    for (const id of chosen) for (let p = all.find((t) => t.id === id)?.parent_id; p && !above.has(p); p = all.find((t) => t.id === p)?.parent_id) above.add(p);
    const counts = (
      await sql<{ tag: string; count: number }>`
        with recursive s as materialized (${set}),
        m as (select distinct e.src, e.dst from edge e join s on s.id = e.src
              where e.kind in ('tagged_with', 'about_topic') and e.review <> 'rejected'),
        up(src, tag) as (
          select src, dst from m
          union
          select up.src, t.parent_id from up join node t on t.id = up.tag where t.parent_id is not null
        )
        select tag, count(distinct src)::int as count from up group by tag`.execute(tx)
    ).rows;
    const countOf = new Map(counts.map((c) => [c.tag, c.count]));
    const tags: TagFacet[] = all
      .filter((t) => !chosen.has(t.id) && !above.has(t.id))
      .map((t) => ({ id: t.id, type: t.type, title: t.title, parentId: t.parent_id, count: countOf.get(t.id) ?? 0, child: !!t.parent_id && chosen.has(t.parent_id) }))
      // Root: every top-level tag (the overview); deeper: what still narrows the set.
      .filter((t) => (root ? !t.parentId : t.count > 0 && (t.count < sum.count || t.child)))
      .sort((a, b) => Number(b.child) - Number(a.child) || b.count - a.count || a.title.localeCompare(b.title));

    const years = (
      await sql<{ year: number; count: number }>`
        select extract(year from n.occurred_at)::int as year, count(*)::int as count
        from node n where n.id in (${set}) and n.occurred_at is not null
        group by 1 order by 1 desc`.execute(tx)
    ).rows.filter((y) => !filter.range && (root || y.count < sum.count));
    const types = filter.types.length
      ? []
      : (
          await sql<{ key: string; count: number }>`
            select f.value_text as key, count(distinct f.node_id)::int as count
            from node_field f where f.node_id in (${set}) and f.key = 'doc_type' and f.review <> 'rejected' and f.value_text is not null
            group by 1 order by 2 desc`.execute(tx)
        ).rows.filter((x) => x.count < sum.count || root);

    const limit = Math.min(opts.limit ?? 50, 200);
    const items = (
      await sql<{ id: string; type: string; title: string | null; occurred_at: Date | null; review: string | null }>`
        select n.id, n.type, n.title, n.occurred_at,
               ${opts.tagId ? sql`(select e.review from edge e where e.src = n.id and e.dst = ${opts.tagId} and e.kind in ('tagged_with', 'about_topic') limit 1)` : sql`null`} as review
        from node n where ${filterSql('n', filter)}
        order by n.occurred_at ${opts.sort === 'asc' ? sql`asc` : sql`desc`} nulls last, n.created_at desc
        limit ${limit} offset ${opts.offset ?? 0}`.execute(tx)
    ).rows;
    const meta = await nodeMeta(tx, items.map((i) => i.id));
    const byId = new Map(all.map((t) => [t.id, t]));
    return {
      path: facets.map((f) => {
        if (f.kind !== 'tag') return { ...f, segment: facetSegment(f), title: f.kind === 'period' ? f.token : f.key };
        const r = resolved.find((x) => x.name === f.name);
        const t = r?.ids[0] ? byId.get(r.ids[0]) : undefined;
        // A tag in the path by id shows by name; its segment becomes its name, so URLs stay readable.
        return { ...f, segment: t ? t.title.toLowerCase() : f.name, title: t?.title ?? f.name, ids: r?.ids ?? [] };
      }),
      totals: sum,
      tags,
      years,
      types,
      items: items.map((i) => ({ id: i.id, type: i.type, title: i.title, occurredAt: i.occurred_at, review: i.review, meta: meta.get(i.id) ?? null })),
    };
  });
}

// ---- The tag page -------------------------------------------------------------------------------

export async function tagPage(ctx: AppContext, actor: Actor, id: string, locale: Locale) {
  return withTenant(ctx.db, actor, async (tx) => {
    const tag = await tx
      .selectFrom('node')
      .select(['id', 'type', 'title', 'summary', 'parent_id', 'props', 'visibility'])
      .where('id', '=', id)
      .where('type', 'in', [...TAG_TYPES])
      .where('deleted_at', 'is', null)
      .executeTakeFirst();
    if (!tag) return undefined;
    const all = await visibleTags(tx, locale);
    const props = (tag.props ?? {}) as Record<string, unknown>;
    const ancestors: Array<{ id: string; title: string }> = [];
    for (let p = tag.parent_id; p && ancestors.length < 10; ) {
      const t = all.find((x) => x.id === p);
      if (!t) break;
      ancestors.unshift({ id: t.id, title: t.title });
      p = t.parent_id;
    }
    // Machine suggestions waiting for a decision (invariant 5: applied, but unreviewed).
    const suggestions = (
      await sql<{ id: string; src: string; title: string | null; type: string; origin: string; confidence: number; evidence: unknown; occurred_at: Date | null }>`
        select e.id, e.src, n.title, n.type, e.origin, e.confidence, e.evidence, n.occurred_at
        from edge e join node n on n.id = e.src and n.deleted_at is null
        where e.dst = ${id} and e.kind in ('tagged_with', 'about_topic') and e.review = 'unreviewed'
        order by e.confidence desc, n.occurred_at desc nulls last
        limit 50`.execute(tx)
    ).rows;
    const scan = await tx
      .selectFrom('extraction')
      .select(['input_hash', 'finished_at', 'output'])
      .where('node_id', '=', id)
      .where('step', '=', SCAN_STEP)
      .orderBy('started_at', 'desc')
      .executeTakeFirst();
    return {
      id: tag.id,
      type: tag.type,
      title: builtinTitle((props.key as string | undefined) ?? null, tag.title, locale) ?? tag.title ?? '',
      description: tag.summary ?? '',
      color: typeof props.color === 'string' ? props.color : null,
      parentId: tag.parent_id,
      ancestors,
      children: all.filter((t) => t.parent_id === id).map((t) => ({ id: t.id, title: t.title })),
      personal: tag.visibility === 'personal',
      suggestions,
      lastScan: scan ? { current: scan.input_hash === scanHash(tag.title, tag.summary), at: scan.finished_at, output: scan.output } : null,
    };
  });
}

export class TagError extends Error {}

/** Rename, describe, colour, re-parent — explicit user actions only (invariant 14). */
export async function updateTag(
  ctx: AppContext,
  actor: Actor,
  id: string,
  input: { title?: string; description?: string; parentId?: string | null; color?: string | null },
): Promise<boolean> {
  return withTenant(ctx.db, actor, async (tx) => {
    const tag = await tx.selectFrom('node').select(['id', 'props']).where('id', '=', id).where('type', 'in', [...TAG_TYPES]).where('deleted_at', 'is', null).executeTakeFirst();
    if (!tag) return false;
    if (input.parentId) {
      const parent = await tx.selectFrom('node').select('id').where('id', '=', input.parentId).where('type', 'in', [...TAG_TYPES]).where('deleted_at', 'is', null).executeTakeFirst();
      if (!parent) throw new TagError('parent is not a tag');
    }
    const props = { ...((tag.props ?? {}) as Record<string, unknown>) };
    if (input.color !== undefined) props.color = input.color;
    try {
      await tx
        .updateTable('node')
        .set({
          ...(input.title !== undefined ? { title: input.title.trim() } : {}),
          ...(input.description !== undefined ? { summary: input.description.trim() || null } : {}),
          ...(input.parentId !== undefined ? { parent_id: input.parentId } : {}),
          ...(input.color !== undefined ? { props: json(props) } : {}),
          updated_at: new Date(),
        })
        .where('id', '=', id)
        .execute();
    } catch (err) {
      if ((err as { code?: string }).code === '23514') throw new TagError('parent cycle');
      throw err;
    }
    return true;
  });
}

/**
 * Bulk membership, as the user: `add` tags the nodes (confirmed), `remove` rejects their edges — the
 * rejected row stays and keeps the pipeline and the scan from suggesting the pair again (invariant 4).
 */
export async function changeMembers(ctx: AppContext, actor: Actor, tagId: string, input: { add?: string[]; remove?: string[] }): Promise<{ added: number; removed: number } | undefined> {
  return withTenant(ctx.db, actor, async (tx) => {
    const tag = await tx.selectFrom('node').select(['id', 'type']).where('id', '=', tagId).where('type', 'in', [...TAG_TYPES]).where('deleted_at', 'is', null).executeTakeFirst();
    if (!tag) return undefined;
    const kind = memberKind(tag.type);
    let added = 0;
    const add = [...new Set(input.add ?? [])].filter((x) => x !== tagId);
    if (add.length) {
      // Only nodes the person can see (RLS) and that are not themselves tags.
      const ok = await tx.selectFrom('node').select('id').where('id', 'in', add).where('deleted_at', 'is', null).where('type', 'not in', NAV_TYPES).execute();
      if (ok.length)
        added = (
          await tx
            .insertInto('edge')
            .values(ok.map((n) => ({ id: newId(), tenant_id: actor.tenantId, src: n.id, dst: tagId, kind, origin: 'user', confidence: 1, review: 'confirmed' })))
            .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ review: 'confirmed', origin: 'user', updated_at: new Date() }))
            .returning('id')
            .execute()
        ).length;
    }
    let removed = 0;
    const remove = [...new Set(input.remove ?? [])];
    if (remove.length) {
      const edges = await tx.selectFrom('edge').selectAll().where('dst', '=', tagId).where('src', 'in', remove).where('kind', 'in', [...MEMBER_KINDS]).where('review', '<>', 'rejected').execute();
      for (const e of edges) {
        await tx.updateTable('edge').set({ review: 'rejected', updated_at: new Date() }).where('id', '=', e.id).execute();
        await recordFeedback(tx, actor, 'edge', e.id, 'wrong', { kind: e.kind, src: e.src, dst: e.dst, origin: e.origin, confidence: e.confidence, review: e.review }, undefined, 'removed from tag');
      }
      removed = edges.length;
    }
    return { added, removed };
  });
}

/** Tags for the `#` autocomplete and the overview: id, name, type, member count. */
export async function listTags(ctx: AppContext, actor: Actor, q: string, locale: Locale, limit = 20) {
  return withTenant(ctx.db, actor, async (tx) => {
    const term = q.trim().toLowerCase();
    const all = (await visibleTags(tx, locale)).filter((t) => !term || t.title.toLowerCase().includes(term));
    all.sort((a, b) => Number(b.title.toLowerCase().startsWith(term)) - Number(a.title.toLowerCase().startsWith(term)) || a.title.localeCompare(b.title));
    const pick = all.slice(0, limit);
    if (!pick.length) return [];
    const counts = (
      await sql<{ dst: string; count: number }>`
        select e.dst, count(*)::int as count from edge e join node n on n.id = e.src and n.deleted_at is null
        where e.dst in (${sql.join(pick.map((t) => t.id))}) and e.kind in ('tagged_with', 'about_topic') and e.review <> 'rejected'
        group by e.dst`.execute(tx)
    ).rows;
    const c = new Map(counts.map((x) => [x.dst, x.count]));
    return pick.map((t) => ({ id: t.id, type: t.type, title: t.title, parentId: t.parent_id, count: c.get(t.id) ?? 0 }));
  });
}

// ---- Described tags steer the classification ---------------------------------------------------

export interface DescribedTag {
  id: string;
  type: string;
  title: string;
  description: string;
}

/**
 * Tags with a user-written description that may be suggested for a node of `owner` (null: shared
 * node): shared tags, and the owner's own personal ones — never another person's.
 */
export async function describedTags(tx: Tx, owner: string | null): Promise<DescribedTag[]> {
  return (
    await sql<DescribedTag>`
      select id, type, title, summary as description from node
      where type in ('tag', 'topic') and deleted_at is null and title is not null
        and coalesce(btrim(summary), '') <> ''
        and (visibility = 'shared' or owner_id = ${owner})
      order by title limit 200`.execute(tx)
  ).rows;
}

/** Model-free match of a text against described tags (keyword hints from the description). */
export function matchDescribed(text: string, tags: DescribedTag[]): Array<{ tag: DescribedTag; hits: string[]; confidence: number }> {
  const byId = new Map(tags.map((t) => [t.id, t]));
  return matchHints(
    text,
    tags.map((t) => ({ key: t.id, hints: descriptionHints(t.title, t.description) })),
    DESCRIPTION_MIN_HITS,
  ).map((m) => ({ tag: byId.get(m.key)!, hits: m.hits, confidence: Math.min(0.6, m.confidence) }));
}

// ---- "Passende Einträge finden": a bounded background scan ---------------------------------------

export const SCAN_STEP = 'tag-scan';
const SCAN_VERSION = 'tag-scan-v1';
/** Newest entries looked at per scan; the pipeline covers everything that arrives later. */
const SCAN_LIMIT = 500;
const SCAN_MAX_SUGGESTIONS = 100;
/** Cosine similarity of a passage to the description; conservative, it only suggests. SPEC-GAP: uncalibrated (no eval set yet). */
const SCAN_MIN_SIMILARITY = 0.75;

const scanHash = (title: string | null, description: string | null) => hash(title ?? '', description ?? '');

/**
 * Scans the newest entries the person can see for ones that fit the tag's description and adds
 * them as unreviewed suggestions (origin heuristic, evidence = the hits or the similarity). Keyed
 * by the description (invariant 7): the same description is scanned once. Existing edges — also
 * rejected ones — are never touched (invariants 4, 5).
 */
export async function scanTag(ctx: AppContext, actor: Actor, tagId: string): Promise<{ suggested: number; scanned: number; skipped?: string }> {
  const tag = await withTenant(ctx.db, actor, (tx) =>
    tx.selectFrom('node').select(['id', 'type', 'title', 'summary']).where('id', '=', tagId).where('type', 'in', [...TAG_TYPES]).where('deleted_at', 'is', null).executeTakeFirst(),
  );
  if (!tag?.title || !tag.summary?.trim()) return { suggested: 0, scanned: 0, skipped: 'no description' };
  const inputHash = scanHash(tag.title, tag.summary);
  const done = await withTenant(ctx.db, actor, (tx) =>
    tx.selectFrom('extraction').select('id').where('node_id', '=', tagId).where('step', '=', SCAN_STEP).where('step_version', '=', SCAN_VERSION).where('input_hash', '=', inputHash).where('status', '=', 'succeeded').executeTakeFirst(),
  );
  if (done) return { suggested: 0, scanned: 0, skipped: 'already scanned' };

  const described: DescribedTag = { id: tag.id, type: tag.type, title: tag.title, description: tag.summary };
  // The description is embedded locally (local_only): it may say what the person's documents are about.
  let vector: string | undefined;
  if (ctx.router.available('embed')) {
    try {
      const [v] = await ctx.router.embed([`${tag.title}: ${tag.summary}`], { purpose: 'tag-scan', policy: 'local_only', report: (r) => logModelRun(ctx, actor.tenantId, r) });
      if (v && v.length === ctx.config.EMBED_DIM) vector = vectorLiteral(v);
    } catch (err) {
      console.warn('[tag-scan] embedding failed, keywords only:', (err as Error).message);
    }
  }

  return withTenant(ctx.db, actor, async (tx) => {
    const candidates = (
      await sql<{ id: string; text: string | null; similarity: number | null }>`
        with cand as materialized (
          select n.id from node n
          where n.deleted_at is null and n.type in ('document', 'email', 'note', 'transcript')
            and n.mail_class is distinct from 'spam'
            and not exists (select 1 from edge e where e.src = n.id and e.dst = ${tagId} and e.kind in ('tagged_with', 'about_topic'))
          order by coalesce(n.occurred_at, n.created_at) desc
          limit ${SCAN_LIMIT}
        )
        select cand.id,
               (select left(string_agg(c.text, ' ' order by c.ord), 20000) from chunk c where c.node_id = cand.id) as text,
               ${vector ? sql`(select 1 - min(c.embedding <=> ${vector}::halfvec) from chunk c where c.node_id = cand.id and c.embedding is not null)` : sql`null`}::float8 as similarity
        from cand`.execute(tx)
    ).rows;
    const picks: Array<{ id: string; confidence: number; evidence: Record<string, unknown> }> = [];
    for (const c of candidates) {
      const kw = c.text ? matchDescribed(c.text, [described])[0] : undefined;
      const sim = c.similarity !== null ? Number(c.similarity) : null;
      if (kw) picks.push({ id: c.id, confidence: kw.confidence, evidence: { source: SCAN_STEP, reason: 'description keywords', hits: kw.hits } });
      else if (sim !== null && sim >= SCAN_MIN_SIMILARITY) picks.push({ id: c.id, confidence: Math.min(0.6, sim - 0.2), evidence: { source: SCAN_STEP, reason: 'description similarity', similarity: Math.round(sim * 100) / 100 } });
    }
    picks.sort((a, b) => b.confidence - a.confidence);
    const chosen = picks.slice(0, SCAN_MAX_SUGGESTIONS);
    const extractionId = await saveExtraction(tx, actor.tenantId, tagId, SCAN_STEP, SCAN_VERSION, inputHash, {
      status: 'succeeded',
      model: vector ? 'embedding' : 'heuristic',
      error: null,
      output: { scanned: candidates.length, suggested: chosen.length },
    });
    for (const p of chosen) {
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: p.id, dst: tagId, kind: memberKind(tag.type), origin: 'heuristic', confidence: p.confidence, review: 'unreviewed', evidence: json([p.evidence]), extraction_id: extractionId })
        // An existing edge — confirmed, or rejected by the user — is never replaced (invariant 4).
        .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
        .execute();
    }
    return { suggested: chosen.length, scanned: candidates.length };
  });
}
