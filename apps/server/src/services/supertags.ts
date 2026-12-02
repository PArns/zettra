import {
  BUILTIN_SUPERTAGS,
  builtinDefinition,
  coerceValue,
  descendants,
  localizeSupertag,
  pickBest,
  planMerge,
  resolveFields,
  slugKey,
  validateDefinition,
  valueColumn,
  type FieldValue,
  type Locale,
  type ResolvedField,
  type ReviewState,
  type SupertagDef,
  type SupertagField,
} from '@zettra/core';
import { sql, type RawBuilder } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, type Tx } from '../db/db.js';
import { titleChanged } from './pages.js';

/**
 * Supertags (design doc §16i). A definition is `node(type='supertag')`; applying it is a
 * `has_supertag` edge with provenance and review (user = confirmed, pipeline / agent = unreviewed,
 * rejected = kept and never re-suggested); field values stay in `node_field`. Definitions are only
 * ever created or changed by explicit user action (invariant 14).
 */

export class SupertagError extends Error {
  constructor(
    readonly status: 400 | 404,
    message: string,
  ) {
    super(message);
  }
}

interface SupertagProps {
  key: string;
  icon?: string | null;
  color?: string | null;
  parentId?: string | null;
  builtin?: boolean;
  hidden?: boolean;
  fields?: SupertagField[];
  docType?: string | null;
  nodeType?: string | null;
}

function toDef(r: { id: string; title: string | null; props: unknown }): SupertagDef {
  const p = r.props as SupertagProps;
  return {
    id: r.id,
    key: p.key,
    name: r.title ?? p.key,
    icon: p.icon ?? null,
    color: p.color ?? null,
    parentId: p.parentId ?? null,
    builtin: !!p.builtin,
    hidden: !!p.hidden,
    fields: p.fields ?? [],
    docType: p.docType ?? null,
    nodeType: p.nodeType ?? null,
  };
}

/** Inserts missing built-ins (parents first). Idempotent; a user supertag with the same key wins. */
export async function seedSupertags(tx: Tx, actor: Actor): Promise<void> {
  for (const b of BUILTIN_SUPERTAGS) {
    const parentId = b.parent
      ? (await tx.selectFrom('node').select('id').where('type', '=', 'supertag').where('deleted_at', 'is', null).where(sql<boolean>`props->>'key' = ${b.parent}`).executeTakeFirst())?.id ?? null
      : null;
    const { name, fields } = builtinDefinition(b);
    await tx
      .insertInto('node')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'supertag',
        title: name,
        source: 'seed',
        source_ref: `supertag:${b.key}`,
        status: 'ready',
        props: json({ key: b.key, icon: b.icon, color: b.color, parentId, builtin: true, fields, docType: b.docType ?? null, nodeType: b.nodeType ?? null } satisfies SupertagProps),
      })
      // Either unique index (seed ref or per-tenant key) means "already there".
      .onConflict((oc) => oc.doNothing())
      .execute();
  }
}

export async function loadDefs(tx: Tx, actor: Actor): Promise<SupertagDef[]> {
  const read = () => tx.selectFrom('node').select(['id', 'title', 'props']).where('type', '=', 'supertag').where('deleted_at', 'is', null).orderBy('created_at').execute();
  let rows = await read();
  const keys = new Set(rows.map((r) => (r.props as SupertagProps).key));
  if (BUILTIN_SUPERTAGS.some((b) => !keys.has(b.key))) {
    await seedSupertags(tx, actor);
    rows = await read();
  }
  return rows.map(toDef);
}

/** SQL: the node aliased `alias` is an instance of one of `ids` (explicitly or by its node type). */
export function memberSql(alias: string, defs: SupertagDef[], supertagId: string): RawBuilder<boolean> {
  const ids = descendants(defs, supertagId);
  const nodeTypes = defs.filter((d) => ids.includes(d.id) && d.nodeType).map((d) => d.nodeType!);
  return sql<boolean>`(exists (select 1 from edge se where se.src = ${sql.ref(`${alias}.id`)} and se.kind = 'has_supertag' and se.review <> 'rejected' and se.dst = any(${ids}::uuid[]))
    or ${sql.ref(`${alias}.type`)} = any(${nodeTypes}::text[]))`;
}

/** Resolves a supertag by id or key (for search filters and MCP). */
export function findDef(defs: SupertagDef[], idOrKey: string): SupertagDef | undefined {
  return defs.find((d) => d.id === idOrKey || d.key === idOrKey);
}

// ---- definitions ----------------------------------------------------------------------------

export async function listSupertags(ctx: AppContext, actor: Actor, locale: Locale, opts: { includeHidden?: boolean } = {}) {
  return withTenant(ctx.db, actor, async (tx) => {
    const defs = await loadDefs(tx, actor);
    const counts = new Map(
      (
        await sql<{ dst: string; n: number }>`
          select e.dst, count(*)::int as n from edge e join node n on n.id = e.src and n.deleted_at is null
          where e.kind = 'has_supertag' and e.review <> 'rejected' group by e.dst`.execute(tx)
      ).rows.map((r) => [r.dst, r.n]),
    );
    const typeCounts = new Map(
      (
        await sql<{ type: string; n: number }>`
          select type, count(*)::int as n from node where deleted_at is null
            and type = any(${defs.filter((d) => d.nodeType).map((d) => d.nodeType!)}::text[]) group by type`.execute(tx)
      ).rows.map((r) => [r.type, r.n]),
    );
    return defs
      .filter((d) => opts.includeHidden || !d.hidden)
      .map((d) => ({ ...present(defs, d, locale), count: (counts.get(d.id) ?? 0) + (d.nodeType ? (typeCounts.get(d.nodeType) ?? 0) : 0) }))
      .sort((a, b) => a.name.localeCompare(b.name, locale));
  });
}

/** A definition as the API returns it: own fields plus the resolved (inherited) ones. */
function present(defs: SupertagDef[], d: SupertagDef, locale: Locale) {
  const l = localizeSupertag(d, locale);
  const all = resolveFields(defs, d.id).map((f) => {
    const owner = defs.find((x) => x.id === f.from)!;
    return { ...f, label: localizeSupertag({ ...owner, fields: [f] }, locale).fields[0]!.label };
  });
  return { ...l, allFields: all };
}

export async function getSupertag(ctx: AppContext, actor: Actor, id: string, locale: Locale) {
  return withTenant(ctx.db, actor, async (tx) => {
    const defs = await loadDefs(tx, actor);
    const d = findDef(defs, id);
    return d ? present(defs, d, locale) : undefined;
  });
}

export interface DefinitionPatch {
  name?: string;
  icon?: string | null;
  color?: string | null;
  parentId?: string | null;
  fields?: SupertagField[];
  hidden?: boolean;
}

export async function createSupertag(ctx: AppContext, actor: Actor, input: DefinitionPatch & { name: string; key?: string }) {
  return withTenant(ctx.db, actor, async (tx) => {
    const defs = await loadDefs(tx, actor);
    const key = input.key ?? slugKey(input.name);
    const fields = input.fields ?? [];
    const errors = validateDefinition({ key, name: input.name, parentId: input.parentId ?? null, fields }, defs);
    if (errors.length) throw new SupertagError(400, errors.join('; '));
    const id = newId();
    await tx
      .insertInto('node')
      .values({
        id,
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'supertag',
        title: input.name.trim(),
        source: 'user',
        source_ref: null,
        status: 'ready',
        props: json({ key, icon: input.icon ?? null, color: input.color ?? null, parentId: input.parentId ?? null, builtin: false, hidden: false, fields } satisfies SupertagProps),
      })
      .execute();
    return id;
  });
}

export async function updateSupertag(ctx: AppContext, actor: Actor, id: string, patch: DefinitionPatch) {
  if (await updateSupertagInTx(ctx, actor, id, patch)) await titleChanged(ctx, actor.tenantId, id);
}

/** True when the name changed. */
function updateSupertagInTx(ctx: AppContext, actor: Actor, id: string, patch: DefinitionPatch): Promise<boolean> {
  return withTenant(ctx.db, actor, async (tx) => {
    const defs = await loadDefs(tx, actor);
    const d = defs.find((x) => x.id === id);
    if (!d) throw new SupertagError(404, 'supertag not found');
    const next = {
      ...d,
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.parentId !== undefined ? { parentId: patch.parentId } : {}),
      ...(patch.fields !== undefined ? { fields: patch.fields } : {}),
      ...(patch.hidden !== undefined ? { hidden: patch.hidden } : {}),
    };
    const errors = validateDefinition(next, defs.filter((x) => x.id !== id));
    if (errors.length) throw new SupertagError(400, errors.join('; '));
    const { id: _id, name, ...props } = next;
    await tx.updateTable('node').set({ title: name, props: json(props satisfies SupertagProps), updated_at: new Date() }).where('id', '=', id).execute();
    return name !== d.name;
  });
}

/** User-made supertags go to the trash (their edges stay as history); built-ins can only be hidden. */
export async function deleteSupertag(ctx: AppContext, actor: Actor, id: string) {
  return withTenant(ctx.db, actor, async (tx) => {
    const d = (await loadDefs(tx, actor)).find((x) => x.id === id);
    if (!d) throw new SupertagError(404, 'supertag not found');
    if (d.builtin) throw new SupertagError(400, 'built-in supertags cannot be deleted — hide them instead');
    await tx.updateTable('node').set({ deleted_at: new Date() }).where('id', '=', id).execute();
  });
}

// ---- applying ------------------------------------------------------------------------------

async function feedback(tx: Tx, actor: Actor, targetType: string, targetId: string, verdict: 'correct' | 'wrong' | 'partial', previous: unknown, correction?: unknown) {
  await tx
    .insertInto('feedback')
    .values({ id: newId(), tenant_id: actor.tenantId, user_id: actor.userId || null, target_type: targetType, target_id: targetId, verdict, previous: json(previous), correction: correction === undefined ? null : json(correction), note: null })
    .execute();
}

export type By = { origin: 'user' } | { origin: 'agent'; agent?: string; reason?: string; confidence?: number };

async function target(tx: Tx, actor: Actor, nodeId: string, supertagId: string) {
  const node = await tx.selectFrom('node').select(['id', 'type']).where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
  const defs = await loadDefs(tx, actor);
  const def = findDef(defs, supertagId);
  if (!node || node.type === 'supertag') throw new SupertagError(404, 'node not found');
  if (!def) throw new SupertagError(404, 'supertag not found');
  const edge = await tx.selectFrom('edge').selectAll().where('src', '=', nodeId).where('dst', '=', def.id).where('kind', '=', 'has_supertag').executeTakeFirst();
  return { node, def, defs, edge };
}

/**
 * User: applies the supertag (confirmed; confirms a machine suggestion). Agent: proposes it
 * unreviewed (invariant 13), unless the user rejected it before (invariant 4).
 */
export async function applySupertag(ctx: AppContext, actor: Actor, nodeId: string, supertagId: string, by: By): Promise<'applied' | 'proposed' | 'exists' | 'rejected_before'> {
  return withTenant(ctx.db, actor, async (tx) => {
    const { node, def, edge } = await target(tx, actor, nodeId, supertagId);
    if (by.origin === 'agent') {
      if (edge?.review === 'rejected') return 'rejected_before';
      if (edge || def.nodeType === node.type) return 'exists';
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: def.id, kind: 'has_supertag', origin: 'agent', confidence: by.confidence ?? 0.6, review: 'unreviewed', evidence: json([{ agent: by.agent ?? 'mcp-agent', reason: by.reason ?? '' }]), extraction_id: null })
        .execute();
      return 'proposed';
    }
    if (edge) {
      if (edge.review !== 'confirmed') {
        await tx.updateTable('edge').set({ review: 'confirmed', updated_at: new Date() }).where('id', '=', edge.id).execute();
        await feedback(tx, actor, 'edge', edge.id, edge.review === 'rejected' ? 'wrong' : 'correct', { kind: edge.kind, dst: def.id, origin: edge.origin, review: edge.review });
      }
      return 'applied';
    }
    await tx.insertInto('edge').values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: def.id, kind: 'has_supertag', origin: 'user', confidence: 1, review: 'confirmed' }).execute();
    return 'applied';
  });
}

/** Removing keeps the edge as `rejected`, so the pipeline never suggests it again (invariant 4). */
export async function removeSupertag(ctx: AppContext, actor: Actor, nodeId: string, supertagId: string): Promise<void> {
  return withTenant(ctx.db, actor, async (tx) => {
    const { node, def, edge } = await target(tx, actor, nodeId, supertagId);
    if (!edge && def.nodeType === node.type) throw new SupertagError(400, `every ${node.type} is a ${def.key}`);
    if (!edge || edge.review === 'rejected') return;
    await tx.updateTable('edge').set({ review: 'rejected', updated_at: new Date() }).where('id', '=', edge.id).execute();
    await feedback(tx, actor, 'edge', edge.id, 'wrong', { kind: edge.kind, dst: def.id, origin: edge.origin, review: edge.review });
  });
}

// ---- field values --------------------------------------------------------------------------

const COLUMN = { text: 'value_text', num: 'value_num', date: 'value_date', node: 'value_node', bool: 'value_bool' } as const;

interface StoredField {
  id: string;
  key: string;
  value_text: string | null;
  value_num: string | number | null;
  value_date: Date | null;
  value_node: string | null;
  value_bool: boolean | null;
  origin: string;
  review: string;
  confidence: number;
  ref_title?: string | null;
  ref_type?: string | null;
}

/** The shown value of a field. Any set column is shown, so a changed field type never hides data. */
function valueOut(r: StoredField | undefined) {
  if (!r) return null;
  const value =
    r.value_node !== null
      ? { id: r.value_node, title: r.ref_title ?? null, type: r.ref_type ?? null }
      : r.value_num !== null
        ? Number(r.value_num)
        : r.value_date !== null
          ? r.value_date.toISOString().slice(0, 10)
          : r.value_bool ?? r.value_text;
  return { fieldId: r.id, value, origin: r.origin, review: r.review, confidence: r.confidence };
}

function sameValue(r: StoredField, v: FieldValue): boolean {
  if ('text' in v) return r.value_text === v.text;
  if ('num' in v) return r.value_num !== null && Number(r.value_num) === v.num;
  if ('date' in v) return !!r.value_date && r.value_date.toISOString().slice(0, 10) === v.date;
  if ('node' in v) return r.value_node === v.node;
  return r.value_bool === v.bool;
}

function columns(v: FieldValue) {
  return {
    value_text: 'text' in v ? v.text : null,
    value_num: 'num' in v ? v.num : null,
    value_date: 'date' in v ? new Date(`${v.date}T00:00:00Z`) : null,
    value_node: 'node' in v ? v.node : null,
    value_bool: 'bool' in v ? v.bool : null,
  };
}

async function storedFields(tx: Tx, nodeIds: string[], keys?: string[]): Promise<Array<StoredField & { node_id: string }>> {
  if (!nodeIds.length) return [];
  let q = tx
    .selectFrom('node_field as f')
    .leftJoin('node as vn', (j) => j.onRef('vn.id', '=', 'f.value_node').on('vn.deleted_at', 'is', null))
    .select(['f.id', 'f.node_id', 'f.key', 'f.value_text', 'f.value_num', 'f.value_date', 'f.value_node', 'f.value_bool', 'f.origin', 'f.review', 'f.confidence', 'vn.title as ref_title', 'vn.type as ref_type'])
    .where('f.node_id', 'in', nodeIds);
  if (keys) q = keys.length ? q.where('f.key', 'in', keys) : q.where(sql<boolean>`false`);
  return (await q.execute()) as Array<StoredField & { node_id: string }>;
}

/** The node's supertags (explicit and intrinsic) with their fields and current values. */
export async function nodeSupertags(ctx: AppContext, actor: Actor, nodeId: string, locale: Locale) {
  return withTenant(ctx.db, actor, async (tx) => {
    const node = await tx.selectFrom('node').select(['id', 'type']).where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!node) return undefined;
    const defs = await loadDefs(tx, actor);
    const edges = await tx.selectFrom('edge').select(['id', 'dst', 'origin', 'review', 'confidence']).where('src', '=', nodeId).where('kind', '=', 'has_supertag').where('review', '<>', 'rejected').execute();
    const best = pickBest(await storedFields(tx, [nodeId]));
    return defs
      .filter((d) => d.nodeType === node.type || edges.some((e) => e.dst === d.id))
      .map((d) => {
        const e = edges.find((x) => x.dst === d.id);
        const p = present(defs, d, locale);
        return {
          id: d.id,
          key: d.key,
          name: p.name,
          icon: d.icon,
          color: d.color,
          builtin: d.builtin,
          intrinsic: !e,
          edge: e ? { id: e.id, origin: e.origin, review: e.review, confidence: e.confidence } : null,
          fields: p.allFields.map((f) => ({ ...f, value: valueOut(best.get(f.key)) })),
        };
      });
  });
}

/** The field definition a key has on this node (its supertags', inherited included). */
function nodeField(defs: SupertagDef[], applied: string[], key: string): ResolvedField | undefined {
  for (const id of applied) {
    const f = resolveFields(defs, id).find((x) => x.key === key);
    if (f) return f;
  }
  return undefined;
}

async function appliedIds(tx: Tx, defs: SupertagDef[], node: { id: string; type: string }): Promise<string[]> {
  const edges = await tx.selectFrom('edge').select('dst').where('src', '=', node.id).where('kind', '=', 'has_supertag').where('review', '<>', 'rejected').execute();
  return defs.filter((d) => d.nodeType === node.type || edges.some((e) => e.dst === d.id)).map((d) => d.id);
}

/**
 * Sets a supertag field. User: corrects the shown value in place (`corrected`, the old value is
 * kept in feedback) or adds a confirmed one; pipeline re-runs never overwrite it (invariant 5).
 * Agent: an unreviewed proposal next to it (invariant 13), never one the user rejected.
 */
export async function setField(
  ctx: AppContext,
  actor: Actor,
  nodeId: string,
  key: string,
  raw: unknown,
  by: By,
): Promise<'set' | 'proposed' | 'exists' | 'rejected_before'> {
  return withTenant(ctx.db, actor, async (tx) => {
    const node = await tx.selectFrom('node').select(['id', 'type']).where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!node) throw new SupertagError(404, 'node not found');
    const defs = await loadDefs(tx, actor);
    const field = nodeField(defs, await appliedIds(tx, defs, node), key);
    if (!field) throw new SupertagError(400, `"${key}" is not a field of this node's supertags`);
    const value = coerceValue(field, raw);
    if (typeof value === 'string') throw new SupertagError(400, `${field.label}: ${value}`);
    if ('node' in value) {
      const ref = await tx.selectFrom('node').select('id').where('id', '=', value.node).where('deleted_at', 'is', null).executeTakeFirst();
      if (!ref || ref.id === nodeId) throw new SupertagError(400, 'linked node not found');
    }
    const rows = await storedFields(tx, [nodeId], [key]);
    const same = rows.find((r) => sameValue(r, value));

    if (by.origin === 'agent') {
      if (same?.review === 'rejected') return 'rejected_before';
      if (same) return 'exists';
      await tx
        .insertInto('node_field')
        .values({ id: newId(), tenant_id: actor.tenantId, node_id: nodeId, key, ...columns(value), origin: 'agent', confidence: by.confidence ?? 0.6, review: 'unreviewed', extraction_id: null, evidence: json([{ agent: by.agent ?? 'mcp-agent', reason: by.reason ?? '' }]) })
        .execute();
      return 'proposed';
    }

    if (same && same.review !== 'rejected') {
      if (same.review === 'unreviewed') {
        await tx.updateTable('node_field').set({ review: 'confirmed', updated_at: new Date() }).where('id', '=', same.id).execute();
        await feedback(tx, actor, 'node_field', same.id, 'correct', { key, origin: same.origin, confidence: same.confidence });
      }
      return 'set';
    }
    const shown = pickBest(rows).get(key);
    if (shown) {
      await tx.updateTable('node_field').set({ ...columns(value), origin: 'user', review: 'corrected', confidence: 1, updated_at: new Date() }).where('id', '=', shown.id).execute();
      await feedback(tx, actor, 'node_field', shown.id, 'wrong', { key, text: shown.value_text, num: shown.value_num, date: shown.value_date, node: shown.value_node, bool: shown.value_bool, origin: shown.origin, confidence: shown.confidence }, value);
    } else {
      await tx.insertInto('node_field').values({ id: newId(), tenant_id: actor.tenantId, node_id: nodeId, key, ...columns(value), origin: 'user', confidence: 1, review: 'confirmed', extraction_id: null, evidence: json([]) }).execute();
    }
    return 'set';
  });
}

/** Clears a field: every active value is rejected (kept, and the machine never re-creates it). */
// SPEC-GAP: a later, different machine value for a cleared key can still appear.
export async function clearField(ctx: AppContext, actor: Actor, nodeId: string, key: string): Promise<void> {
  return withTenant(ctx.db, actor, async (tx) => {
    const rows = (await storedFields(tx, [nodeId], [key])).filter((r) => r.review !== 'rejected');
    if (!rows.length) return;
    await tx.updateTable('node_field').set({ review: 'rejected', updated_at: new Date() }).where('id', 'in', rows.map((r) => r.id)).execute();
    for (const r of rows) await feedback(tx, actor, 'node_field', r.id, 'wrong', { key, text: r.value_text, num: r.value_num, date: r.value_date, node: r.value_node, bool: r.value_bool, origin: r.origin });
  });
}

// ---- instances -----------------------------------------------------------------------------

export interface InstanceFilter {
  key: string;
  op: 'eq' | 'contains' | 'gt' | 'lt' | 'empty' | 'set';
  value?: unknown;
}

export interface InstanceQuery {
  sort?: string;
  dir?: 'asc' | 'desc';
  filters?: InstanceFilter[];
  q?: string;
  limit?: number;
  offset?: number;
}

/** Same order as `pickBest`: user decisions, confirmed, then confidence. */
const BEST_ORDER = sql`(f.review = 'corrected' or f.origin = 'user') desc, (f.review = 'confirmed') desc, f.confidence desc`;

/**
 * All instances of a supertag (and of every supertag extending it) with their field values as
 * columns. Sorting and filtering run on the typed `node_field` columns (invariant 6).
 */
export async function supertagInstances(ctx: AppContext, actor: Actor, supertagId: string, query: InstanceQuery, locale: Locale) {
  return withTenant(ctx.db, actor, async (tx) => {
    const defs = await loadDefs(tx, actor);
    const def = findDef(defs, supertagId);
    if (!def) return undefined;
    const fields = present(defs, def, locale).allFields;
    const fieldOf = (key: string) => {
      const f = fields.find((x) => x.key === key);
      if (!f) throw new SupertagError(400, `unknown field "${key}"`);
      return f;
    };

    const where: RawBuilder<unknown>[] = [memberSql('n', defs, def.id)];
    for (const flt of query.filters ?? []) {
      const f = fieldOf(flt.key);
      const active = sql`f.node_id = n.id and f.key = ${f.key} and f.review <> 'rejected'`;
      if (flt.op === 'empty') where.push(sql`not exists (select 1 from node_field f where ${active})`);
      else if (flt.op === 'set') where.push(sql`exists (select 1 from node_field f where ${active})`);
      else if (flt.op === 'contains') {
        const pattern = '%' + String(flt.value ?? '').replace(/[%_\\]/g, (m) => '\\' + m) + '%';
        where.push(sql`exists (select 1 from node_field f left join node vn on vn.id = f.value_node where ${active} and (f.value_text ilike ${pattern} or vn.title ilike ${pattern}))`);
      } else {
        const v = coerceValue(f, flt.value);
        if (typeof v === 'string') throw new SupertagError(400, `${f.label}: ${v}`);
        const [col, val] = Object.entries(columns(v)).find(([, x]) => x !== null)!;
        const op = flt.op === 'eq' ? sql`=` : flt.op === 'gt' ? sql`>` : sql`<`;
        where.push(sql`exists (select 1 from node_field f where ${active} and ${sql.ref(`f.${col}`)} ${op} ${val})`);
      }
    }
    if (query.q?.trim()) where.push(sql`n.title ilike ${'%' + query.q.trim().replace(/[%_\\]/g, (m) => '\\' + m) + '%'}`);

    const dir = sql.raw(query.dir === 'asc' ? 'asc' : 'desc');
    const sortKey = query.sort ?? 'occurred_at';
    let sortExpr: RawBuilder<unknown>;
    if (sortKey === 'title') sortExpr = sql`lower(n.title)`;
    else if (sortKey === 'occurred_at' || sortKey === 'created_at') sortExpr = sql.ref(`n.${sortKey}`);
    else {
      const f = fieldOf(sortKey);
      const col = valueColumn(f.type);
      const expr = col === 'node' ? sql`coalesce(vn.title, f.value_text)` : sql.ref(`f.${COLUMN[col]}`);
      sortExpr = sql`(select ${expr} from node_field f left join node vn on vn.id = f.value_node where f.node_id = n.id and f.key = ${f.key} and f.review <> 'rejected' order by ${BEST_ORDER} limit 1)`;
    }
    // SPEC-GAP: offset pagination; switch to keyset on (sort value, id) for very large types.
    const limit = Math.min(Math.max(query.limit ?? 50, 1), 200);
    const offset = Math.max(query.offset ?? 0, 0);
    const rows = (
      await sql<{ id: string; type: string; title: string | null; occurred_at: Date | null; created_at: Date; total: number }>`
        select n.id, n.type, n.title, n.occurred_at, n.created_at, count(*) over ()::int as total
        from node n
        where n.deleted_at is null and n.type <> 'supertag' and n.mail_class is distinct from 'spam'
          and ${sql.join(where, sql` and `)}
        order by ${sortExpr} ${dir} nulls last, n.id
        limit ${limit} offset ${offset}`.execute(tx)
    ).rows;

    const ids = rows.map((r) => r.id);
    const stored = await storedFields(tx, ids, fields.map((f) => f.key));
    const memberships = ids.length
      ? await tx.selectFrom('edge').select(['src', 'dst', 'origin', 'review']).where('src', 'in', ids).where('kind', '=', 'has_supertag').where('dst', 'in', descendants(defs, def.id)).where('review', '<>', 'rejected').execute()
      : [];
    const total = rows[0]?.total ?? (offset > 0 ? (await sql<{ n: number }>`select count(*)::int as n from node n where n.deleted_at is null and n.type <> 'supertag' and n.mail_class is distinct from 'spam' and ${sql.join(where, sql` and `)}`.execute(tx)).rows[0]!.n : 0);
    return {
      supertag: { id: def.id, key: def.key, name: localizeSupertag(def, locale).name, icon: def.icon, color: def.color },
      columns: fields,
      total,
      offset,
      rows: rows.map((r) => {
        const best = pickBest(stored.filter((s) => s.node_id === r.id));
        const m = memberships.find((x) => x.src === r.id);
        return {
          node: { id: r.id, type: r.type, title: r.title, occurredAt: r.occurred_at },
          via: m ? { supertagId: m.dst, origin: m.origin, review: m.review } : null,
          values: Object.fromEntries(fields.map((f) => [f.key, valueOut(best.get(f.key))])),
        };
      }),
    };
  });
}

// ---- pipeline ------------------------------------------------------------------------------

/**
 * Suggests the built-in supertag of the node's (effective) doc_type as an unreviewed edge.
 * planMerge keeps user decisions, agent proposals and rejections; a changed doc_type withdraws
 * the old unreviewed suggestion.
 */
// SPEC-GAP: only doc_type → built-in; the LLM enrichment prompt does not see user-defined supertags yet.
export async function suggestSupertags(tx: Tx, actor: Actor, nodeId: string, origin: 'model' | 'heuristic', extractionId: string | null): Promise<void> {
  const defs = await loadDefs(tx, actor);
  const docTypeRow = pickBest(await storedFields(tx, [nodeId], ['doc_type'])).get('doc_type');
  const def = docTypeRow?.value_text ? defs.find((d) => d.builtin && d.docType === docTypeRow.value_text) : undefined;
  const proposals = def ? [{ identity: `has_supertag:${def.id}`, slot: 'has_supertag', dst: def.id, confidence: docTypeRow!.confidence }] : [];
  const existing = await tx.selectFrom('edge').select(['id', 'dst', 'review', 'origin']).where('src', '=', nodeId).where('kind', '=', 'has_supertag').execute();
  const plan = planMerge(
    existing.map((e) => ({ id: e.id, identity: `has_supertag:${e.dst}`, slot: 'has_supertag', review: e.review as ReviewState, origin: e.origin })),
    proposals,
    { managedSlots: ['has_supertag'] },
  );
  if (plan.remove.length) await tx.deleteFrom('edge').where('id', 'in', plan.remove).execute();
  for (const u of plan.update) await tx.updateTable('edge').set({ confidence: u.proposal.confidence, origin, extraction_id: extractionId, updated_at: new Date() }).where('id', '=', u.id).execute();
  for (const p of plan.insert) {
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: p.dst, kind: 'has_supertag', origin, confidence: p.confidence, review: 'unreviewed', evidence: json([{ reason: `doc_type = ${docTypeRow!.value_text}` }]), extraction_id: extractionId })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
      .execute();
  }
}
