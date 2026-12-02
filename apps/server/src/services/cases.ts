import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, type Tx } from '../db/db.js';
import type { Locale } from '@zettra/core';
import { tenantActor } from '../bootstrap.js';
import { inDomainSql } from './domains.js';
import { taskTitle } from './assistant.js';
import { titleChanged, titleChangedInTx } from './pages.js';

/**
 * Cases ("Vorgänge", design doc §5.7 / §18 #8) assemble themselves from strong links between
 * content: replies in a mail thread, attachments, shared reference numbers, invoices for a
 * contract, notes of a meeting, invitations. Organisations, people and topics are deliberately not
 * case-forming — they connect too much. A connected component becomes a case when it has three
 * members, or two joined by a reference number / an explicit user link.
 *
 * Memberships are `in_case` edges (machine: heuristic + unreviewed). A rejected membership is never
 * re-created (invariant 4); a case the user created, renamed or set a status on is never removed
 * or retitled by the machine (invariant 5).
 */
export const CASE_EDGES = ['reply_to', 'attachment_of', 'related', 'invoice_for', 'follows_up', 'notes_of', 'invitation_for', 'transcript_of', 'part_of'] as const;
const STRONG_EDGES = new Set(['related', 'invoice_for', 'follows_up', 'part_of']);
export const CASE_MEMBER_TYPES = ['document', 'email', 'note', 'event', 'transcript'];
const MAX_COMPONENT = 300;

/**
 * A node that can be part of a case: live content that is neither spam nor a security-blocked
 * (quarantined) file. One definition for assembly, naming, rebuild and the suggestions.
 */
export const caseMemberSql = (alias: string) =>
  sql<boolean>`${sql.ref(`${alias}.deleted_at`)} is null and ${sql.ref(`${alias}.type`)} = any(${CASE_MEMBER_TYPES}::text[])
    and ${sql.ref(`${alias}.mail_class`)} is distinct from 'spam' and ${sql.ref(`${alias}.security`)} is distinct from 'quarantined'`;
const REFERENCE_KEYS = ['contract_no', 'policy_no', 'file_ref', 'customer_no', 'claim_no'];

export type CaseStatus = 'open' | 'waiting' | 'closed';

interface CaseProps {
  auto?: boolean;
  userTouched?: boolean;
  titleSource?: 'user' | 'machine';
  status?: CaseStatus;
  statusSource?: 'user';
  memberCount?: number;
  firstAt?: string | null;
  lastAt?: string | null;
}

/** Connected component of content nodes over case-forming edges, starting at `seed`. */
async function component(tx: Tx, seed: string): Promise<{ members: Set<string>; strong: boolean }> {
  const members = new Set<string>([seed]);
  let strong = false;
  let frontier = [seed];
  while (frontier.length && members.size < MAX_COMPONENT) {
    const rows = await sql<{ a: string; b: string; kind: string; origin: string }>`
      select e.src as a, e.dst as b, e.kind, e.origin
      from edge e
      join node s on s.id = e.src and ${caseMemberSql('s')}
      join node d on d.id = e.dst and ${caseMemberSql('d')}
      where e.kind = any(${[...CASE_EDGES]}::text[]) and e.review <> 'rejected'
        and (e.src = any(${frontier}::uuid[]) or e.dst = any(${frontier}::uuid[]))`.execute(tx);
    const next: string[] = [];
    for (const r of rows.rows) {
      if (STRONG_EDGES.has(r.kind) || (r.kind !== 'attachment_of' && r.origin === 'user')) strong = true;
      for (const id of [r.a, r.b]) {
        if (!members.has(id) && members.size < MAX_COMPONENT) {
          members.add(id);
          next.push(id);
        }
      }
    }
    frontier = next;
  }
  return { members, strong };
}

/** A readable title: organisation + shared reference, else organisation + topic, else the thread subject. */
async function caseTitle(tx: Tx, members: string[]): Promise<string> {
  const org = (
    await sql<{ title: string }>`
      select o.title from edge e join node o on o.id = e.dst and o.type = 'org' and o.deleted_at is null
      where e.src = any(${members}::uuid[]) and e.kind = 'sender' and e.review <> 'rejected'
      group by o.title order by count(*) desc, o.title limit 1`.execute(tx)
  ).rows[0]?.title;
  const ref = (
    await sql<{ v: string }>`
      select f.value_text as v from node_field f
      where f.node_id = any(${members}::uuid[]) and f.key = any(${REFERENCE_KEYS}::text[]) and f.review <> 'rejected' and f.value_text is not null
      group by f.value_text having count(distinct f.node_id) >= 2 order by count(*) desc limit 1`.execute(tx)
  ).rows[0]?.v;
  if (org && ref) return `${org} · ${ref}`;
  const topic = (
    await sql<{ title: string }>`
      select t.title from edge e join node t on t.id = e.dst and t.type = 'topic'
      where e.src = any(${members}::uuid[]) and e.kind = 'about_topic' and e.review <> 'rejected'
      group by t.title order by count(*) desc limit 1`.execute(tx)
  ).rows[0]?.title;
  if (org && topic) return `${org} · ${topic}`;
  const first = (
    await sql<{ title: string | null; type: string }>`
      select n.title, n.type from node n where n.id = any(${members}::uuid[]) and n.title is not null and ${caseMemberSql('n')}
      order by (n.type = 'email') desc, n.occurred_at asc nulls last limit 1`.execute(tx)
  ).rows[0];
  const subject = (first?.title ?? '').replace(/^\s*((re|aw|wg|fw|fwd|antw)\s*:\s*)+/i, '').trim();
  if (org && subject) return `${org} · ${subject}`;
  return subject || org || ref || 'Vorgang';
}

/**
 * Re-evaluates the case of the component that contains `nodeId`: creates, extends, merges or
 * dissolves machine cases; never touches user decisions. Idempotent.
 */
export async function assignCases(tx: Tx, actor: Actor, nodeId: string): Promise<string | undefined> {
  const node = await tx.selectFrom('node').select(['type', 'mail_class', 'security']).where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
  if (!node || !CASE_MEMBER_TYPES.includes(node.type) || node.mail_class === 'spam' || node.security === 'quarantined') return undefined;
  const { members, strong } = await component(tx, nodeId);
  const ids = [...members];
  const qualifies = ids.length >= 3 || (ids.length === 2 && strong);

  // Cases already attached to this component (any membership, also rejected — to respect them).
  const links = await tx
    .selectFrom('edge as e')
    .innerJoin('node as c', 'c.id', 'e.dst')
    .select(['e.id as edge_id', 'e.src', 'e.dst as case_id', 'e.review', 'e.origin', 'c.props', 'c.created_at'])
    .where('e.kind', '=', 'in_case')
    .where('e.src', 'in', ids)
    .where('c.type', '=', 'case')
    .where('c.deleted_at', 'is', null)
    .execute();
  const caseIds = [...new Set(links.filter((l) => l.review !== 'rejected').map((l) => l.case_id))];
  const caseInfo = new Map(links.map((l) => [l.case_id, { props: (l.props ?? {}) as CaseProps, created: l.created_at }]));
  const isUserCase = (id: string) => !!caseInfo.get(id)?.props.userTouched || caseInfo.get(id)?.props.auto === false;

  if (!qualifies) {
    // No longer part of a matter (e.g. the linking edge was rejected): these nodes leave machine
    // cases; a machine case left with fewer than two members dissolves. User cases stay as they are.
    for (const id of caseIds) {
      if (isUserCase(id)) continue;
      await tx.deleteFrom('edge').where('dst', '=', id).where('kind', '=', 'in_case').where('src', 'in', ids).where('origin', '<>', 'user').where('review', '=', 'unreviewed').execute();
      const left = await tx.selectFrom('edge').select('src').where('dst', '=', id).where('kind', '=', 'in_case').where('review', '<>', 'rejected').execute();
      if (left.length < 2) {
        await tx.deleteFrom('edge').where('dst', '=', id).where('kind', '=', 'in_case').where('origin', '<>', 'user').where('review', '=', 'unreviewed').execute();
        await tx.updateTable('node').set({ deleted_at: new Date() }).where('id', '=', id).execute();
      } else {
        await refreshCase(tx, id);
      }
    }
    return undefined;
  }

  // The primary case: a user case first, else the oldest machine case, else a new one.
  const ordered = caseIds.sort((a, b) => Number(isUserCase(b)) - Number(isUserCase(a)) || caseInfo.get(a)!.created.getTime() - caseInfo.get(b)!.created.getTime());
  let caseId = ordered[0];
  if (!caseId) {
    caseId = newId();
    await tx
      .insertInto('node')
      .values({
        id: caseId,
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'case',
        title: await caseTitle(tx, ids),
        source: 'case',
        source_ref: null,
        status: 'ready',
        props: json({ auto: true, titleSource: 'machine' } satisfies CaseProps),
      })
      .execute();
  }
  // Merge other machine cases of this component into the primary.
  for (const other of ordered.slice(1)) {
    if (isUserCase(other)) continue;
    await tx.deleteFrom('edge').where('dst', '=', other).where('kind', '=', 'in_case').where('review', '<>', 'rejected').where('origin', '<>', 'user').execute();
    const left = await tx.selectFrom('edge').select('id').where('dst', '=', other).where('kind', '=', 'in_case').where('review', '<>', 'rejected').executeTakeFirst();
    if (!left) await tx.updateTable('node').set({ deleted_at: new Date() }).where('id', '=', other).execute();
  }

  const rejected = new Set(links.filter((l) => l.review === 'rejected' && l.case_id === caseId).map((l) => l.src));
  const present = new Set(links.filter((l) => l.review !== 'rejected' && l.case_id === caseId).map((l) => l.src));
  for (const id of ids) {
    if (present.has(id) || rejected.has(id)) continue;
    await tx
      .insertInto('edge')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        src: id,
        dst: caseId,
        kind: 'in_case',
        origin: 'heuristic',
        confidence: strong ? 0.8 : 0.65,
        review: 'unreviewed',
        evidence: json([{ reason: 'linked by thread, attachment, reference number or meeting' }]),
        extraction_id: null,
      })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
      .execute();
  }
  await refreshCase(tx, caseId);
  return caseId;
}

/**
 * A file that turned out to be blocked leaves its machine cases; what is left of each case is
 * re-evaluated (it dissolves when too small, else its title is recomputed without the file).
 */
export async function leaveCases(tx: Tx, actor: Actor, nodeId: string): Promise<void> {
  const left = await tx.deleteFrom('edge').where('src', '=', nodeId).where('kind', '=', 'in_case').where('origin', '<>', 'user').where('review', '=', 'unreviewed').returning('dst').execute();
  for (const { dst } of left) {
    const rest = await tx.selectFrom('edge').select('src').where('dst', '=', dst).where('kind', '=', 'in_case').where('review', '<>', 'rejected').executeTakeFirst();
    if (rest) await assignCases(tx, actor, rest.src);
  }
}

/** Recomputes a case's cached facts (dates, member count) and its machine title. */
export async function refreshCase(tx: Tx, caseId: string): Promise<void> {
  // Personal when all members are one person's personal items, else shared (decided over all
  // members, also those this transaction cannot see).
  await sql`select zettra_case_visibility(${caseId}::uuid)`.execute(tx);
  const c = await tx.selectFrom('node').select(['props', 'visibility', 'title', 'tenant_id']).where('id', '=', caseId).executeTakeFirst();
  if (!c) return;
  const props = (c.props ?? {}) as CaseProps;
  // A shared case is described by its shared members only: a personal mail in it must not lend
  // the case its subject (the member itself is hidden from others by RLS).
  const stats = (
    await sql<{ n: number; first: Date | null; last: Date | null; ids: string[] }>`
      select count(*)::int as n, min(m.occurred_at) as first, max(m.occurred_at) as last, array_agg(m.id) as ids
      from edge e join node m on m.id = e.src and ${caseMemberSql('m')}
      where e.dst = ${caseId} and e.kind = 'in_case' and e.review <> 'rejected'
        and (${c.visibility === 'personal'} or m.visibility = 'shared')`.execute(tx)
  ).rows[0]!;
  const title = props.titleSource === 'user' || !stats.ids?.length ? undefined : await caseTitle(tx, stats.ids);
  await tx
    .updateTable('node')
    .set({
      ...(title ? { title } : {}),
      occurred_at: stats.last,
      props: json({ ...props, memberCount: stats.n, firstAt: stats.first?.toISOString() ?? null, lastAt: stats.last?.toISOString() ?? null }),
      updated_at: new Date(),
    })
    .where('id', '=', caseId)
    .execute();
  if (title && title !== c.title) await titleChangedInTx(tx, c.tenant_id, caseId);
}

/** Assigns every content node not yet in a case (backfill after an upgrade, or on demand). */
export async function rebuildCases(ctx: AppContext, actor: Actor): Promise<number> {
  const ids = await withTenant(ctx.db, actor, async (tx) =>
    (
      await sql<{ id: string }>`
        select n.id from node n
        where ${caseMemberSql('n')}
          and not exists (select 1 from edge e where e.src = n.id and e.kind = 'in_case')
          and exists (select 1 from edge e where (e.src = n.id or e.dst = n.id) and e.kind = any(${[...CASE_EDGES]}::text[]) and e.review <> 'rejected')
        order by n.created_at`.execute(tx)
    ).rows.map((r) => r.id),
  );
  // One short transaction per node: no long lock-holding transaction next to the live pipeline.
  const done = new Set<string>();
  let cases = 0;
  for (const nodeId of ids) {
    if (done.has(nodeId)) continue;
    const members = await withTenant(ctx.db, actor, async (tx) => {
      const id = await assignCases(tx, actor, nodeId);
      return id ? (await tx.selectFrom('edge').select('src').where('dst', '=', id).where('kind', '=', 'in_case').execute()).map((m) => m.src) : undefined;
    });
    if (members) {
      cases++;
      members.forEach((m) => done.add(m));
    }
  }
  return cases;
}

/**
 * Startup backfill for content that existed before cases did — once per tenant. New content gets
 * its case in the pipeline; without the flag, every loose pair (a mail with one attachment) would
 * be re-checked on every start.
 */
export async function backfillCases(ctx: AppContext): Promise<void> {
  for (const t of await ctx.db.selectFrom('tenant').select(['id', 'settings']).execute()) {
    if ((t.settings as { casesBackfilled?: boolean }).casesBackfilled) continue;
    const actor = await tenantActor(ctx.db, t.id);
    if (!actor) continue;
    const n = await rebuildCases(ctx, actor);
    await ctx.db.updateTable('tenant').set({ settings: sql`settings || '{"casesBackfilled": true}'::jsonb` }).where('id', '=', t.id).execute();
    if (n) console.log(`[cases] assembled ${n} case(s) for tenant ${t.id}`);
  }
}

// ---- read side ---------------------------------------------------------------------------------

export interface CaseSummary {
  id: string;
  title: string | null;
  status: CaseStatus;
  statusSource: 'user' | 'auto';
  members: number;
  openTasks: number;
  nextDue: string | null;
  firstAt: string | null;
  lastAt: string | null;
  auto: boolean;
  unreviewed: number;
}

/** Status: the user's choice wins; else open tasks or activity in the last 30 days → open, > 90 days quiet → closed. */
function deriveStatus(props: CaseProps, openTasks: number, lastAt: string | null): CaseStatus {
  if (props.statusSource === 'user' && props.status) return props.status;
  if (openTasks > 0) return 'open';
  const quietDays = lastAt ? (Date.now() - Date.parse(lastAt)) / 86_400_000 : 999;
  return quietDays <= 30 ? 'open' : quietDays > 90 ? 'closed' : 'waiting';
}

export async function listCases(ctx: AppContext, actor: Actor, opts: { status?: CaseStatus; domainId?: string } = {}): Promise<CaseSummary[]> {
  const rows = await withTenant(ctx.db, actor, async (tx) =>
    (
      await sql<{ id: string; title: string | null; props: CaseProps; members: number; open_tasks: number; next_due: Date | null; unreviewed: number }>`
        select c.id, c.title, c.props,
          (select count(*)::int from edge e join node m on m.id = e.src and m.deleted_at is null where e.dst = c.id and e.kind = 'in_case' and e.review <> 'rejected') as members,
          (select count(*)::int from edge e join edge te on te.dst = e.src and te.kind = 'due_for' join node t on t.id = te.src and t.type = 'task' and t.deleted_at is null
             where e.dst = c.id and e.kind = 'in_case' and e.review <> 'rejected'
               and coalesce((t.props->>'done')::boolean, false) = false and coalesce((t.props->>'dismissed')::boolean, false) = false) as open_tasks,
          (select min(t.occurred_at) from edge e join edge te on te.dst = e.src and te.kind = 'due_for' join node t on t.id = te.src and t.type = 'task' and t.deleted_at is null
             where e.dst = c.id and e.kind = 'in_case' and e.review <> 'rejected'
               and coalesce((t.props->>'done')::boolean, false) = false and coalesce((t.props->>'dismissed')::boolean, false) = false) as next_due,
          (select count(*)::int from edge e where e.dst = c.id and e.kind = 'in_case' and e.review = 'unreviewed') as unreviewed
        from node c
        where c.type = 'case' and c.deleted_at is null
          and ${
            opts.domainId
              ? sql<boolean>`exists (select 1 from edge e join node m on m.id = e.src where e.dst = c.id and e.kind = 'in_case' and e.review <> 'rejected' and ${inDomainSql('m', opts.domainId)})`
              : sql<boolean>`true`
          }
        order by c.occurred_at desc nulls last
        limit 300`.execute(tx)
    ).rows,
  );
  const out = rows.map((r) => {
    const props = r.props ?? {};
    const status = deriveStatus(props, r.open_tasks, props.lastAt ?? null);
    return {
      id: r.id,
      title: r.title,
      status,
      statusSource: props.statusSource === 'user' ? ('user' as const) : ('auto' as const),
      members: r.members,
      openTasks: r.open_tasks,
      nextDue: r.next_due ? r.next_due.toISOString().slice(0, 10) : null,
      firstAt: props.firstAt ?? null,
      lastAt: props.lastAt ?? null,
      auto: props.auto !== false && !props.userTouched,
      unreviewed: r.unreviewed,
    };
  });
  return opts.status ? out.filter((c) => c.status === opts.status) : out;
}

/** A pay task's amount for its own column; only while the title is the generated one that ends with it. */
function payAmount(kind: string | null, props: Record<string, unknown>): number | null {
  const amount = (props.titleParams as { amount?: unknown } | undefined)?.amount;
  return kind === 'pay' && !props.userEdited && typeof amount === 'number' ? amount : null;
}

export async function getCase(ctx: AppContext, actor: Actor, id: string, locale: Locale = 'de') {
  const summary = (await listCases(ctx, actor)).find((c) => c.id === id);
  if (!summary) return undefined;
  return withTenant(ctx.db, actor, async (tx) => {
    const timeline = (
      await sql<{ id: string; type: string; title: string | null; summary: string | null; occurred_at: Date | null; edge_id: string; review: string; origin: string; mail_class: string | null; thumb: boolean }>`
        select m.id, m.type, m.title, m.summary, m.occurred_at, e.id as edge_id, e.review, e.origin, m.mail_class,
               (m.blob_sha256 is not null and m.security = 'clean'
                and (m.content_kind in ('pdf', 'image', 'scan') or m.mime like 'image/%' or m.mime = 'application/pdf')) as thumb
        from edge e join node m on m.id = e.src and m.deleted_at is null
        where e.dst = ${id} and e.kind = 'in_case' and e.review <> 'rejected'
        order by m.occurred_at asc nulls last, m.created_at asc`.execute(tx)
    ).rows;
    const ids = timeline.map((t) => t.id);
    const tasks = ids.length
      ? (
          await sql<{ id: string; title: string; due: Date | null; done: boolean; node_id: string; kind: string | null; props: Record<string, unknown> }>`
            select t.id, t.title, t.occurred_at as due, coalesce((t.props->>'done')::boolean, false) as done, te.dst as node_id, t.props->>'kind' as kind, t.props
            from edge te join node t on t.id = te.src and t.type = 'task' and t.deleted_at is null
            where te.kind = 'due_for' and te.dst = any(${ids}::uuid[]) and coalesce((t.props->>'dismissed')::boolean, false) = false
            order by t.occurred_at asc nulls last`.execute(tx)
        ).rows
      : [];
    const parties = ids.length
      ? (
          await sql<{ id: string; type: string; title: string | null; n: number }>`
            select o.id, o.type, o.title, count(*)::int as n
            from edge e join node o on o.id = e.dst and o.type in ('org', 'person') and o.deleted_at is null
            where e.src = any(${ids}::uuid[]) and e.kind in ('sender', 'recipient', 'participant', 'mentions') and e.review <> 'rejected'
            group by o.id, o.type, o.title order by count(*) desc limit 12`.execute(tx)
        ).rows
      : [];
    return {
      ...summary,
      timeline: timeline.map((t) => ({
        id: t.id,
        type: t.type,
        title: t.title,
        summary: t.summary?.slice(0, 280) ?? null,
        date: t.occurred_at?.toISOString() ?? null,
        membership: { edgeId: t.edge_id, review: t.review, origin: t.origin },
        mailClass: t.mail_class,
        thumb: t.thumb,
      })),
      tasks: tasks.map((t) => ({
        id: t.id,
        title: taskTitle(t.title, t.props, locale),
        taskKind: t.kind ?? 'todo',
        due: t.due?.toISOString().slice(0, 10) ?? null,
        done: t.done,
        nodeId: t.node_id,
        amount: payAmount(t.kind, t.props),
      })),
      parties,
    };
  });
}

/** User edits: title and status become the user's (never overwritten by the machine). */
export async function updateCase(ctx: AppContext, actor: Actor, id: string, patch: { title?: string | null; status?: CaseStatus | null }): Promise<boolean> {
  const r = await updateCaseInTx(ctx, actor, id, patch);
  if (r === 'renamed') await titleChanged(ctx, actor.tenantId, id);
  return r !== false;
}

/** `renamed`: the user set a different title (a title handed back to the machine is `refreshCase`'s). */
function updateCaseInTx(ctx: AppContext, actor: Actor, id: string, patch: { title?: string | null; status?: CaseStatus | null }): Promise<boolean | 'renamed'> {
  return withTenant(ctx.db, actor, async (tx) => {
    const c = await tx.selectFrom('node').select(['props', 'title']).where('id', '=', id).where('type', '=', 'case').where('deleted_at', 'is', null).executeTakeFirst();
    if (!c) return false;
    const props = { ...((c.props ?? {}) as CaseProps), userTouched: true };
    // `title: null` hands the title back to the machine.
    if (patch.title !== undefined) props.titleSource = patch.title === null ? 'machine' : 'user';
    if (patch.status !== undefined) {
      if (patch.status === null) {
        delete props.status;
        delete props.statusSource;
      } else {
        props.status = patch.status;
        props.statusSource = 'user';
      }
    }
    await tx
      .updateTable('node')
      .set({ props: json(props), ...(typeof patch.title === 'string' ? { title: patch.title } : {}), updated_at: new Date() })
      .where('id', '=', id)
      .execute();
    if (patch.title === null) await refreshCase(tx, id);
    return typeof patch.title === 'string' && patch.title !== c.title ? 'renamed' : true;
  });
}

/** A case created by hand from a set of nodes (user-owned from the start). */
export async function createCase(ctx: AppContext, actor: Actor, title: string, nodeIds: string[]): Promise<string> {
  return withTenant(ctx.db, actor, async (tx) => {
    const id = newId();
    await tx
      .insertInto('node')
      .values({ id, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId || null, type: 'case', title, source: 'case', source_ref: null, status: 'ready', props: json({ auto: false, userTouched: true, titleSource: 'user' } satisfies CaseProps) })
      .execute();
    for (const n of nodeIds) await setMembership(tx, actor, id, n, true);
    await refreshCase(tx, id);
    return id;
  });
}

async function setMembership(tx: Tx, actor: Actor, caseId: string, nodeId: string, member: boolean): Promise<{ id: string; created: boolean }> {
  const row = await tx
    .insertInto('edge')
    .values({
      id: newId(),
      tenant_id: actor.tenantId,
      src: nodeId,
      dst: caseId,
      kind: 'in_case',
      origin: 'user',
      confidence: 1,
      review: member ? 'confirmed' : 'rejected',
      evidence: json([{ reason: member ? 'added by you' : 'removed by you' }]),
      extraction_id: null,
    })
    .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ review: member ? 'confirmed' : 'rejected', origin: 'user', updated_at: new Date() }))
    .returning(['id', sql<boolean>`(xmax = 0)`.as('created')])
    .executeTakeFirstOrThrow();
  return { id: row.id, created: row.created };
}

/**
 * Add (confirmed) or remove (rejected — stays out on later runs) a member, by explicit user action.
 * Returns the membership edge (`created`: it did not exist before, so an undo may delete it), or
 * null when the case or the node is not there.
 */
export async function setCaseMember(ctx: AppContext, actor: Actor, caseId: string, nodeId: string, member: boolean): Promise<{ edgeId: string; created: boolean } | null> {
  return withTenant(ctx.db, actor, async (tx) => {
    const c = await tx.selectFrom('node').select('id').where('id', '=', caseId).where('type', '=', 'case').where('deleted_at', 'is', null).executeTakeFirst();
    const n = await tx.selectFrom('node').select('id').where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst();
    if (!c || !n) return null;
    const e = await setMembership(tx, actor, caseId, nodeId, member);
    await refreshCase(tx, caseId);
    return { edgeId: e.id, created: e.created };
  });
}

/** After a membership edge was removed (undo of an add): the case's dates and counts follow. */
export async function refreshCaseById(ctx: AppContext, actor: Actor, caseId: string): Promise<void> {
  await withTenant(ctx.db, actor, (tx) => refreshCase(tx, caseId));
}
