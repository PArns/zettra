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
import { timezoneOf } from '../pipeline/meeting-actions.js';
import { hash, logModelRun, saveExtraction } from '../pipeline/pipeline.js';
import { nodeMeta, type NodeMeta } from './node-meta.js';

/**
 * Tags (design §16l). What the user sees as a "Tag" is a labelling node: a free tag
 * (`node.type='tag'`, edge `tagged_with`) or a topic (`'topic'`, edge `about_topic`). Both get the
 * same page, description, parent and filter; the edge kind follows the tag's type.
 *
 * `filterSql` is the one filter engine behind the search chips, the tag page, the folder view and
 * Ask's sums: tags ANDed (a tag includes its descendants), doc types, and a period on the local day
 * of `occurred_at` — all typed columns, no model (invariants 6, 10, 12).
 */

export const TAG_TYPES = ['tag', 'topic'] as const;
export const MEMBER_KINDS = ['tagged_with', 'about_topic'] as const;
/** Navigation nodes are never members of a filtered set. */
const NAV_TYPES = ['tag', 'topic', 'domain', 'supertag'];
/** Document types whose amount is money spent; everything else (contracts, reminders, statements) is not summed. */
const SPEND_TYPES = ['invoice', 'receipt'];

export const memberKind = (tagType: string) => (tagType === 'topic' ? 'about_topic' : 'tagged_with');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface TagRow {
  id: string;
  type: string;
  title: string;
  key: string | null;
  /** Null when the parent is not visible to the acting person (or deleted): the tag is then top-level for them. */
  parent_id: string | null;
  /** Has a user-written description. */
  described: boolean;
  /** Made by a person (not coined by the model). */
  byUser: boolean;
  personal: boolean;
}

/** The tags the acting person can see (RLS), titles localised for built-in topics. */
export async function visibleTags(tx: Tx, locale: Locale = 'de'): Promise<TagRow[]> {
  const rows = (
    await sql<TagRow & { source: string }>`
      select id, type, title, props->>'key' as key, parent_id, coalesce(btrim(summary), '') <> '' as described,
             source <> 'model' as "byUser", visibility = 'personal' as personal
      from node where type in ('tag', 'topic') and deleted_at is null and title is not null order by title`.execute(tx)
  ).rows;
  const ids = new Set(rows.map((r) => r.id));
  return rows.map((r) => ({ ...r, title: builtinTitle(r.key, r.title, locale) ?? r.title, parent_id: r.parent_id && ids.has(r.parent_id) ? r.parent_id : null }));
}

/** A tag and everything below it (visible tags only). */
export function withDescendants(tags: TagRow[], ids: string[]): string[] {
  const out = new Set(ids);
  for (let grew = true; grew; ) {
    grew = false;
    for (const t of tags) if (t.parent_id && out.has(t.parent_id) && !out.has(t.id)) (out.add(t.id), (grew = true));
  }
  return [...out];
}

/** A tag filter entry: the name asked for and every tag it names (same name as tag and topic, any case). */
export interface ResolvedTag {
  name: string;
  ids: string[];
  /** `ids` with all their descendants: the member test. */
  members: string[];
  title: string | null;
  /** A bare word read as a tag: entries that merely contain the word count too (recall over precision). */
  orText?: string;
}

/** Names (or ids) → tags. A name matches a title case-insensitively and in singular/plural ("Arztrechnungen"). */
export function resolveTagNames(tags: TagRow[], names: string[], stored: TagRow[] = tags): ResolvedTag[] {
  return names.map((name) => {
    const hit = UUID.test(name)
      ? tags.filter((x) => x.id === name.toLowerCase())
      : // The localised and the stored (German) title both name a built-in topic.
        tags.filter((t, i) => foldWord(t.title) === foldWord(name) || foldWord(stored[i]?.title ?? '') === foldWord(name));
    const ids = hit.map((t) => t.id);
    return { name, ids, members: withDescendants(tags, ids), title: hit[0]?.title ?? null };
  });
}

export interface NodeFilter {
  tags: ResolvedTag[];
  types: string[];
  range?: DateRange;
  /** The person's time zone: a period is a range of local days. */
  tz?: string;
  /** Search only: a period also matches any dated field (due date, deadline …), not just the date of the entry. */
  anyDate?: boolean;
}

export const emptyFilter = (f: NodeFilter) => !f.tags.length && !f.types.length && !f.range;

/**
 * The local day of a timestamp in `tz`. A bare document date is stored as UTC midnight; it keeps its
 * stated date in every zone.
 */
export function localDay(col: RawBuilder<unknown>, tz: string): RawBuilder<string> {
  return sql<string>`(case when ${col} = date_trunc('day', ${col} at time zone 'UTC') at time zone 'UTC'
    then (${col} at time zone 'UTC')::date else (${col} at time zone ${tz})::date end)`;
}

/** The shared filter: live, not navigation, every tag (with descendants), any of the types, in the period. */
export function filterSql(alias: string, f: NodeFilter): RawBuilder<boolean> {
  const a = (col: string) => sql.ref(`${alias}.${col}`);
  const parts: RawBuilder<boolean>[] = [sql<boolean>`${a('deleted_at')} is null`, sql<boolean>`${a('type')} not in (${sql.join(NAV_TYPES)})`];
  for (const t of f.tags) {
    // A semi-join on the member index: the tag tree is resolved beforehand, not per row.
    const member = t.members.length
      ? sql<boolean>`${a('id')} in (select e.src from edge e where e.dst = any(${t.members}::uuid[]) and e.kind in ('tagged_with', 'about_topic') and e.review <> 'rejected')`
      : sql<boolean>`false`;
    if (!t.orText) parts.push(member);
    else {
      const w = t.orText;
      const like = '%' + w.replace(/[%_\\]/g, (m) => '\\' + m) + '%';
      parts.push(sql<boolean>`(${member} or ${a('title')} ilike ${like}
        or exists (select 1 from chunk c where c.node_id = ${a('id')} and c.tsv @@ (websearch_to_tsquery('german', ${w}) || websearch_to_tsquery('simple', ${w}))))`);
    }
  }
  if (f.types.length)
    parts.push(sql<boolean>`exists (select 1 from node_field ft where ft.node_id = ${a('id')} and ft.key = 'doc_type' and ft.review <> 'rejected' and ft.value_text in (${sql.join(f.types)}))`);
  if (f.range) {
    const tz = f.tz ?? 'Europe/Berlin';
    // A day of slack keeps the occurred_at index usable; the local day decides.
    const own = sql<boolean>`(${a('occurred_at')} >= ${f.range.from}::date - interval '1 day' and ${a('occurred_at')} < ${f.range.to}::date + interval '1 day'
      and ${localDay(a('occurred_at'), tz)} >= ${f.range.from}::date and ${localDay(a('occurred_at'), tz)} < ${f.range.to}::date)`;
    parts.push(
      f.anyDate
        ? sql<boolean>`(${own} or exists (select 1 from node_field fd where fd.node_id = ${a('id')} and fd.review <> 'rejected'
            and fd.value_date >= ${f.range.from}::date and fd.value_date < ${f.range.to}::date))`
        : own,
    );
  }
  return sql<boolean>`(${sql.join(parts, sql` and `)})`;
}

/**
 * The amounts of a set that count as spending, one row per counted entry (invariant 12):
 * - the best value per field (user > confirmed/corrected > confidence);
 * - only invoices and receipts (no contracts, statements, reminders);
 * - a mail whose attachment in the set carries the amount is not counted twice;
 * - the same invoice (issuer + invoice number) counts once — a reminder quoting it adds nothing;
 * - grouped per currency, never converted.
 * SPEC-GAP: credit notes are not recognised (no doc type for them yet).
 */
export function amountRowsSql(set: RawBuilder<unknown>) {
  return sql<{ id: string; amount: string; currency: string; title: string | null; occurred_at: Date | null }>`
    with s as materialized (${set}),
    -- Narrow to entries with a spending type first: the other fields are read for those only.
    spend as materialized (
      select distinct f.node_id from node_field f join s on s.id = f.node_id
      where f.key = 'doc_type' and f.review <> 'rejected' and f.value_text in (${sql.join(SPEND_TYPES)})
    ),
    best as (
      select distinct on (f.node_id, f.key) f.node_id, f.key, f.value_num, f.value_text
      from node_field f join spend s on s.node_id = f.node_id
      where f.key in ('amount_gross', 'currency', 'doc_type', 'issuer', 'invoice_no') and f.review <> 'rejected'
      order by f.node_id, f.key, (f.origin = 'user') desc, (f.review in ('confirmed', 'corrected')) desc, f.confidence desc
    ),
    p as (
      select node_id,
             max(value_num) filter (where key = 'amount_gross') as amount,
             upper(coalesce(max(value_text) filter (where key = 'currency'), 'EUR')) as currency,
             max(value_text) filter (where key = 'doc_type') as doc_type,
             lower(btrim(max(value_text) filter (where key = 'issuer'))) as issuer,
             lower(btrim(max(value_text) filter (where key = 'invoice_no'))) as invoice_no
      from best group by node_id
    ),
    c as (
      select p.*, n.title, n.occurred_at from p join node n on n.id = p.node_id
      where p.amount is not null and p.doc_type in (${sql.join(SPEND_TYPES)})
        and not exists (select 1 from edge e join p p2 on p2.node_id = e.src
                        where e.kind = 'attachment_of' and e.dst = p.node_id and e.review <> 'rejected' and p2.amount is not null)
    )
    select distinct on (coalesce(issuer || '|' || invoice_no, node_id::text))
           node_id as id, amount, currency, title, occurred_at
    from c
    order by coalesce(issuer || '|' || invoice_no, node_id::text), occurred_at asc nulls last`;
}

export interface Totals {
  count: number;
  /** Money spent, per currency (invoices and receipts only); empty when nothing has an amount. */
  sums: Array<{ currency: string; amount: number }>;
  /** Entries whose amount was counted. */
  withAmount: number;
}

export function sumByCurrency(rows: Array<{ amount: string | number; currency: string }>): Totals['sums'] {
  const by = new Map<string, number>();
  for (const r of rows) by.set(r.currency, Math.round(((by.get(r.currency) ?? 0) + Number(r.amount)) * 100) / 100);
  return [...by].map(([currency, amount]) => ({ currency, amount })).sort((a, b) => (a.currency === 'EUR' ? -1 : b.currency === 'EUR' ? 1 : a.currency.localeCompare(b.currency)));
}

export async function totals(tx: Tx, set: RawBuilder<unknown>, count?: number): Promise<Totals> {
  const rows = (await amountRowsSql(set).execute(tx)).rows;
  const n = count ?? (await sql<{ n: number }>`select count(*)::int as n from (${set}) s`.execute(tx)).rows[0]?.n ?? 0;
  return { count: n, sums: sumByCurrency(rows), withAmount: rows.length };
}

// ---- Folder view: facets of a filtered set --------------------------------------------------------

export interface TagFacet {
  id: string;
  /** Every tag shown as this folder (a tag and a topic of the same name are one folder). */
  ids: string[];
  type: string;
  title: string;
  /** The URL segment that opens it: the name, or the id when the name would read as something else. */
  segment: string;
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
  /** On a tag page: the sub-tag the entry is a member through (it is not a direct member). */
  via: { id: string; title: string } | null;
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

/** A tag's URL segment: its name, unless that could be read as a year, a type or a path. */
export const tagSegment = (t: { id: string; title: string }) => {
  const s = t.title.toLowerCase();
  return /\//.test(s) || /^(?:typ|type):/i.test(s) || /^(?:19|20)\d{2}(?:-\d{2})?$/.test(s) || /^q[1-4][-\s/]/.test(s) || UUID.test(s) ? t.id : s;
};

/** The filter of a folder path (tags by name or id, types, the period), in the person's time zone. */
export async function folderFilter(tx: Tx, actor: Actor, facets: FolderFacet[], locale: Locale = 'de') {
  const all = await visibleTags(tx, locale);
  const stored = locale === 'de' ? all : await visibleTags(tx, 'de');
  const resolved = resolveTagNames(all, facets.flatMap((f) => (f.kind === 'tag' ? [f.name] : [])), stored);
  const period = facets.find((f): f is Extract<FolderFacet, { kind: 'period' }> => f.kind === 'period');
  const filter: NodeFilter = {
    tags: resolved,
    types: facets.flatMap((f) => (f.kind === 'type' ? [f.key] : [])),
    ...(period ? { range: period.range } : {}),
    tz: await timezoneOf(tx, actor),
  };
  return { all, resolved, filter };
}

/**
 * One level of the folder tree: the set the path selects, the facets that still narrow it (tags that
 * co-occur, rolled up to their ancestors; years; doc types), its totals and a page of its entries.
 * The set is computed once per request (one statement for count, facets and items), then the
 * amounts; every query under RLS.
 */
export async function folderView(
  ctx: AppContext,
  actor: Actor,
  facets: FolderFacet[],
  opts: { locale?: Locale; limit?: number; offset?: number; sort?: 'asc' | 'desc'; tagId?: string } = {},
): Promise<FolderView> {
  return withTenant(ctx.db, actor, async (tx) => {
    const { all, resolved, filter } = await folderFilter(tx, actor, facets, opts.locale);
    const root = emptyFilter(filter);
    const tz = filter.tz!;
    const set = sql`select n.id from node n where ${filterSql('n', filter)}`;
    const limit = Math.min(opts.limit ?? 50, 1000);
    const viaIds = opts.tagId ? withDescendants(all, [opts.tagId]).filter((x) => x !== opts.tagId) : [];
    const row = (
      await sql<{
        count: number;
        tags: Array<{ key: string; count: number }> | null;
        years: Array<{ year: number; count: number }> | null;
        types: Array<{ key: string; count: number }> | null;
        items: Array<{ id: string; type: string; title: string | null; occurred_at: string | null; review: string | null; via_id: string | null; via_title: string | null }> | null;
      }>`
        with recursive g(id, key) as (select * from unnest(${all.map((t) => t.id)}::uuid[], ${all.map((t) => t.title.toLowerCase())}::text[])),
        s as materialized (
          select n.id, n.type, n.title, n.occurred_at, n.created_at, ${localDay(sql.ref('n.occurred_at'), tz)} as day
          from node n where ${filterSql('n', filter)}
        ),
        m as (select distinct e.src, e.dst from edge e join s on s.id = e.src
              where e.kind in ('tagged_with', 'about_topic') and e.review <> 'rejected'),
        up(src, tag) as (
          select src, dst from m
          union
          select up.src, t.parent_id from up join node t on t.id = up.tag where t.parent_id is not null
        )
        select
          (select count(*)::int from s) as count,
          (select json_agg(x) from (
             select g.key, count(distinct up.src)::int as count from up join g on g.id = up.tag group by g.key) x) as tags,
          (select json_agg(x) from (
             select extract(year from day)::int as year, count(*)::int as count from s where day is not null group by 1 order by 1 desc) x) as years,
          (select json_agg(x) from (
             select f.value_text as key, count(distinct f.node_id)::int as count
             from node_field f join s on s.id = f.node_id
             where f.key = 'doc_type' and f.review <> 'rejected' and f.value_text is not null group by 1 order by 2 desc) x) as types,
          (select json_agg(x) from (
             select s.id, s.type, s.title, s.occurred_at,
                    ${opts.tagId ? sql`(select e.review from edge e where e.src = s.id and e.dst = ${opts.tagId} and e.kind in ('tagged_with', 'about_topic') and e.review <> 'rejected' limit 1)` : sql`null`} as review,
                    ${viaIds.length ? sql`v.id` : sql`null`} as via_id, ${viaIds.length ? sql`v.title` : sql`null`} as via_title
             from s
             ${
               viaIds.length
                 ? sql`left join lateral (select t.id, t.title from edge e join node t on t.id = e.dst
                        where e.src = s.id and e.dst = any(${viaIds}::uuid[]) and e.kind in ('tagged_with', 'about_topic') and e.review <> 'rejected' limit 1) v on true`
                 : sql``
             }
             order by s.occurred_at ${opts.sort === 'asc' ? sql`asc` : sql`desc`} nulls last, s.created_at desc
             limit ${limit} offset ${opts.offset ?? 0}) x) as items`.execute(tx)
    ).rows[0]!;
    const sum = await totals(tx, set, row.count);

    const chosen = new Set(resolved.flatMap((r) => r.ids));
    const byId = new Map(all.map((t) => [t.id, t]));
    // Ancestors of a chosen tag never narrow it (every member of Zahnarzt is in Arzt).
    const above = new Set<string>();
    for (const id of chosen) for (let p = byId.get(id)?.parent_id; p && !above.has(p); p = byId.get(p)?.parent_id) above.add(p);
    const countByKey = new Map((row.tags ?? []).map((g) => [g.key, g]));
    // One folder per name: a tag and a topic called the same are one folder whose filter covers both.
    const groups = new Map<string, typeof all>();
    for (const t of all) {
      if (chosen.has(t.id) || above.has(t.id)) continue;
      const k = t.title.toLowerCase();
      groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    const tags: TagFacet[] = [...groups.values()]
      .map((ts) => {
        const t = ts.find((x) => x.type === 'topic') ?? ts[0]!;
        const g = countByKey.get(t.title.toLowerCase());
        const parentId = ts.find((x) => x.parent_id)?.parent_id ?? null;
        return { id: t.id, ids: ts.map((x) => x.id), type: t.type, title: t.title, segment: ts.length > 1 ? t.title.toLowerCase() : tagSegment(t), parentId, count: g?.count ?? 0, child: ts.some((x) => !!x.parent_id && chosen.has(x.parent_id)) };
      })
      // Root: top-level tags with something in them (the overview); deeper: what still narrows the set.
      .filter((t) => t.count > 0 && (root ? !t.parentId : t.count < row.count || t.child))
      .sort((a, b) => Number(b.child) - Number(a.child) || b.count - a.count || a.title.localeCompare(b.title));
    const years = filter.range ? [] : (row.years ?? []).filter((y) => root || y.count < row.count);
    const types = filter.types.length ? [] : (row.types ?? []).filter((x) => root || x.count < row.count);
    const items = row.items ?? [];
    const meta = await nodeMeta(tx, items.map((i) => i.id));
    return {
      path: facets.map((f) => {
        if (f.kind !== 'tag') return { ...f, segment: facetSegment(f), title: f.kind === 'period' ? f.token : f.key };
        const r = resolved.find((x) => x.name === f.name);
        const t = r?.ids[0] ? byId.get(r.ids[0]) : undefined;
        // A tag in the path by id shows by name; its segment is its name where that is unambiguous.
        return { ...f, segment: t ? (r!.ids.length > 1 ? t.title.toLowerCase() : tagSegment(t)) : f.name, title: t?.title ?? f.name, ids: r?.ids ?? [] };
      }),
      totals: sum,
      tags,
      years,
      types,
      items: items.map((i) => ({
        id: i.id,
        type: i.type,
        title: i.title,
        occurredAt: i.occurred_at ? new Date(i.occurred_at) : null,
        review: i.review,
        via: !i.review && i.via_id ? { id: i.via_id, title: i.via_title ?? '' } : null,
        meta: meta.get(i.id) ?? null,
      })),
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
    const parentId = tag.parent_id && all.some((x) => x.id === tag.parent_id) ? tag.parent_id : null;
    for (let p = parentId; p && ancestors.length < 10; ) {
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
    // Only this person's scan of the current description (another person's scan saw other entries).
    const scan = await tx
      .selectFrom('extraction')
      .select(['input_hash', 'finished_at', 'output'])
      .where('node_id', '=', id)
      .where('step', '=', SCAN_STEP)
      .where('input_hash', '=', scanHash(tag.title, tag.summary, actor.userId))
      .executeTakeFirst();
    return {
      id: tag.id,
      type: tag.type,
      title: builtinTitle((props.key as string | undefined) ?? null, tag.title, locale) ?? tag.title ?? '',
      description: tag.summary ?? '',
      color: typeof props.color === 'string' ? props.color : null,
      // A parent the person cannot see is not theirs to know about.
      parentId,
      ancestors,
      children: all.filter((t) => t.parent_id === id).map((t) => ({ id: t.id, title: t.title })),
      personal: tag.visibility === 'personal',
      suggestions,
      lastScan: scan ? { current: true, at: scan.finished_at, output: scan.output } : null,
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
): Promise<false | { members: number }> {
  return withTenant(ctx.db, actor, async (tx) => {
    const tag = await tx.selectFrom('node').select(['id', 'props', 'visibility', 'owner_id']).where('id', '=', id).where('type', 'in', [...TAG_TYPES]).where('deleted_at', 'is', null).executeTakeFirst();
    if (!tag) return false;
    if (input.parentId) {
      const parent = await tx.selectFrom('node').select(['id', 'visibility', 'owner_id']).where('id', '=', input.parentId).where('type', 'in', [...TAG_TYPES]).where('deleted_at', 'is', null).executeTakeFirst();
      if (!parent) throw new TagError('parent is not a tag');
      // A shared tag under someone's personal tag would vanish from everyone else's tree.
      if (parent.visibility === 'personal' && (tag.visibility === 'shared' || tag.owner_id !== parent.owner_id)) throw new TagError('parent less visible');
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
    // What the move means for the parent's folder ("Telekom enthält jetzt auch 2 Einträge aus mobilfunk").
    const members = input.parentId
      ? ((await sql<{ n: number }>`select count(distinct e.src)::int as n from edge e join node n on n.id = e.src and n.deleted_at is null
           where e.dst = ${id} and e.kind in ('tagged_with', 'about_topic') and e.review <> 'rejected'`.execute(tx)).rows[0]?.n ?? 0)
      : 0;
    return { members };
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
      // One statement for the edges, one for the feedback rows.
      const edges = await tx
        .updateTable('edge')
        .set({ review: 'rejected', updated_at: new Date() })
        .where('dst', '=', tagId)
        .where('src', 'in', remove)
        .where('kind', 'in', [...MEMBER_KINDS])
        .where('review', '<>', 'rejected')
        .returning(['id', 'kind', 'src', 'dst', 'origin', 'confidence'])
        .execute();
      if (edges.length)
        await tx
          .insertInto('feedback')
          .values(
            edges.map((e) => ({
              id: newId(),
              tenant_id: actor.tenantId,
              user_id: actor.userId,
              target_type: 'edge',
              target_id: e.id,
              verdict: 'wrong',
              previous: json({ kind: e.kind, src: e.src, dst: e.dst, origin: e.origin, confidence: e.confidence }),
              correction: null,
              note: 'removed from tag',
            })),
          )
          .execute();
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
export async function describedTags(tx: Tx, owner: string | null, limit = 200): Promise<DescribedTag[]> {
  return (
    await sql<DescribedTag>`
      select id, type, title, summary as description from node
      where type in ('tag', 'topic') and deleted_at is null and title is not null
        and coalesce(btrim(summary), '') <> ''
        and (visibility = 'shared' or owner_id = ${owner})
      -- The most recently edited first: a cap keeps what the user works on now.
      order by updated_at desc, title limit ${limit}`.execute(tx)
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

/** Per description and person: a scan only saw what that person can see. */
const scanHash = (title: string | null, description: string | null, userId: string) => hash(title ?? '', description ?? '', userId);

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
  const inputHash = scanHash(tag.title, tag.summary, actor.userId);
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
