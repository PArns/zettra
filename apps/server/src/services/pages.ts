import { builtinTitle, findDuePhrase, localDay, pageMentions, pageText, pageTodos, parseDuePhrase, setPageTodo, type Locale, type PageDoc, type PageNode } from '@zettra/core';
import { timezoneOf } from '../pipeline/meeting-actions.js';
import { taskTitle } from './assistant.js';
import { JobQueue } from '../queue.js';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { asSystem, json, newId, withTenant, type Tx } from '../db/db.js';

/** Largest page document accepted (serialised JSON). */
export const MAX_PAGE_BYTES = 2_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Evidence marker of the `mentions` edges a page owns (only these are removed with the mention). */
const PAGE_EVIDENCE = { source: 'page', reason: 'Auf der Seite erwähnt' };

export interface PageState {
  nodeId: string;
  /** 0 = no page yet. */
  version: number;
  doc: PageDoc | null;
  authorId: string | null;
  origin: string | null;
  updatedAt: Date | null;
  /** Without a page: the extracted text, so the editor can start from it (note body / working copy). */
  /** `extractionId` is missing while a fresh note is still being processed (text from its original). */
  seed?: { text: string; extractionId?: string } | undefined;
}

export type SaveResult = { status: 'saved'; version: number } | { status: 'conflict'; current: PageState } | { status: 'not_found' };

export interface SaveInput {
  doc: PageDoc;
  /** The version the client edited; the save only succeeds if it is still the newest. */
  baseVersion: number;
  origin?: 'user' | 'restore' | 'working_copy';
  restoredFrom?: number;
  basedOn?: string;
  /** The language the page was served in (live labels of machine tasks, built-in topics). */
  locale?: Locale | undefined;
}

async function liveNode(tx: Tx, id: string) {
  return tx.selectFrom('node').select(['id', 'type', 'occurred_at', 'created_at', 'visibility']).where('id', '=', id).where('deleted_at', 'is', null).executeTakeFirst();
}

/** What a mention or embed of a node one may not see shows instead of that node's title. */
export const HIDDEN_LABEL = '🔒';

/**
 * Who a page's text is for: `viewer` — this transaction's person (RLS decides); `shared` — everyone
 * in the tenant (indexing a shared page: only shared targets); `{ owner }` — indexing a personal
 * page as the system: only what its owner may see (shared targets and the owner's own).
 */
export type RefScope = 'viewer' | 'shared' | { owner: string | null };

/** The title a ref shows: a machine task's title and a built-in topic's name in the UI language. */
export function refTitle(r: { type: string; title: string | null; props: unknown }, locale: Locale): string | null {
  if (!r.title) return null;
  const props = (r.props ?? {}) as Record<string, unknown>;
  return r.type === 'task' ? taskTitle(r.title, props, locale) : builtinTitle(typeof props.key === 'string' ? props.key : null, r.title, locale);
}

/**
 * Mentions and embeds store the target's id and the title it had when linked; the current page
 * shows (and indexes) the target's *current* title, so a rename reaches every link. Only those
 * who may see the target (see `RefScope`) get it, everyone else the lock. The stored doc is never
 * rewritten; a deleted or untitled target keeps its stored label. `live: false` (old versions in
 * the history) only hides, so a past version keeps reading as it was written.
 */
export async function redactRefs(tx: Tx, doc: PageDoc, scope: RefScope, opts: { live?: boolean; locale?: Locale } = {}): Promise<PageDoc> {
  const ids = [...new Set(pageMentions(doc).filter((id) => UUID.test(id)))];
  if (!ids.length) return doc;
  const rows = await tx.selectFrom('node').select(['id', 'type', 'visibility', 'owner_id', 'title', 'props', 'deleted_at']).where('id', 'in', ids).execute();
  const ok = rows.filter((r) => scope === 'viewer' || r.visibility === 'shared' || (scope !== 'shared' && scope.owner !== null && r.owner_id === scope.owner));
  const live = new Map<string, string>();
  if (opts.live !== false)
    for (const r of ok) {
      const title = r.deleted_at ? null : refTitle(r, opts.locale ?? 'de');
      if (title) live.set(r.id, title);
    }
  return relabelRefs(doc, live, new Set(ok.map((r) => r.id)));
}

/** The pure part of `redactRefs`: visible refs show their live title (if known), others the lock. */
export function relabelRefs(doc: PageDoc, live: Map<string, string>, visible: Set<string>): PageDoc {
  const walk = (n: PageNode): PageNode => {
    const id = n.attrs?.id;
    const ref = (n.type === 'mention' || n.type === 'embed') && typeof id === 'string';
    const label = !ref ? undefined : !visible.has(id) ? HIDDEN_LABEL : live.get(id);
    return {
      ...n,
      ...(label !== undefined ? { attrs: { ...n.attrs, label, ...(label === HIDDEN_LABEL ? { title: undefined } : {}) } } : {}),
      ...(n.content ? { content: n.content.map(walk) } : {}),
    };
  };
  return walk(doc) as PageDoc;
}

const REINDEX_BATCH = 500;

/**
 * The `mentioners` job: a node's title changed, so the pages that mention or embed it re-index
 * with the new title — each the usual debounced pipeline run, keyed by the page text's hash
 * (invariant 7), so only steps whose input changed redo anything. Pages are never rewritten.
 * Runs as the system (another person's page may mention a shared node), in batches.
 */
export async function reindexMentioners(ctx: AppContext, tenantId: string, nodeId: string): Promise<number> {
  let after = '00000000-0000-0000-0000-000000000000';
  let total = 0;
  for (;;) {
    const srcs = await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
      const rows = await tx
        .selectFrom('edge')
        .select('src')
        .where('dst', '=', nodeId)
        .where('kind', '=', 'mentions')
        .where('src', '>', after)
        .where(sql<boolean>`evidence @> ${json([{ source: 'page' }])}::jsonb`)
        .orderBy('src')
        .limit(REINDEX_BATCH)
        .execute();
      for (const { src } of rows) await ctx.queue.enqueuePageIndex(tx, { tenantId, nodeId: src });
      return rows.map((r) => r.src);
    });
    total += srcs.length;
    if (srcs.length < REINDEX_BATCH) return total;
    after = srcs[srcs.length - 1]!;
  }
}

/**
 * A person renamed a node (their change is committed): queue the `mentioners` job. A failure is
 * logged, never turned into an error for a rename that already happened.
 */
export async function titleChanged(ctx: AppContext, tenantId: string, nodeId: string): Promise<void> {
  await ctx.queue.enqueueMentioners({ tenantId, nodeId }).catch((e: unknown) => console.error('[mentioners]', nodeId, e));
}

/** The machine renamed a node inside `tx` (case title, sender name, action title): same job, in that transaction. */
export async function titleChangedInTx(tx: Tx, tenantId: string, nodeId: string): Promise<void> {
  await JobQueue.current?.enqueueMentioners({ tenantId, nodeId }, tx);
}

const isRef = (n: PageNode) => (n.type === 'mention' || n.type === 'embed') && typeof n.attrs?.id === 'string';
/** How a block's refs read in place: its text and its refs (id + label), in order. */
const reading = (n: PageNode) =>
  (n.content ?? []).map((c) => (c.type === 'text' ? (c.text ?? '') : isRef(c) ? `\u0000${String(c.attrs!.id)}\u0001${String(c.attrs!.label ?? '')}\u0000` : '')).join('');
/** The nodes that directly hold refs (paragraphs, headings, the doc for embeds), in document order. */
function holders(n: PageNode, out: PageNode[] = []): PageNode[] {
  if (n.content?.some(isRef)) out.push(n);
  n.content?.forEach((c) => holders(c, out));
  return out;
}

/**
 * A page is served with live (or hidden) labels (`served` = the stored page as this person got
 * it); a save puts the stored labels back, occurrence by occurrence, wherever a block still reads
 * exactly as served. So a rename never rewrites the user's document and an untouched to-do keeps
 * its text (= its task's key, invariant 5), even when one node is mentioned under two old labels.
 * A block the person typed or changed keeps the labels it arrives with — a to-do written after a
 * rename carries the new name. A ref still showing the lock gets its stored label back, so a save
 * by someone who saw it hidden never erases it.
 */
export function keepStoredLabels(doc: PageDoc, stored: PageDoc | null, served: PageDoc | null): PageDoc {
  if (!stored || !served) return doc;
  const byReading = new Map<string, unknown[][]>();
  const anyLabel = new Map<string, unknown>();
  const s = holders(stored);
  const v = holders(served); // same shape: relabelling keeps the structure
  s.forEach((h, i) => {
    const refs = h.content!.filter(isRef);
    const key = reading(v[i]!);
    byReading.set(key, [...(byReading.get(key) ?? []), refs.map((r) => r.attrs!.label)]);
    for (const r of refs) if (r.attrs!.label !== HIDDEN_LABEL) anyLabel.set(String(r.attrs!.id), r.attrs!.label);
  });
  const walk = (n: PageNode): PageNode => {
    if (!n.content) return n;
    let content = n.content.map(walk);
    if (n.content.some(isRef)) {
      const labels = byReading.get(reading(n))?.shift();
      let i = 0;
      content = content.map((c) => {
        if (!isRef(c)) return c;
        const id = String(c.attrs!.id);
        const label = labels ? labels[i++] : c.attrs!.label === HIDDEN_LABEL && anyLabel.has(id) ? anyLabel.get(id) : c.attrs!.label;
        return { ...c, attrs: { ...c.attrs, label } };
      });
    }
    return { ...n, content };
  };
  return walk(doc) as PageDoc;
}

async function stateInTx(tx: Tx, nodeId: string): Promise<PageState> {
  const row = await tx
    .selectFrom('page_version')
    .select(['version', 'doc', 'author_id', 'origin', 'created_at'])
    .where('node_id', '=', nodeId)
    .orderBy('version', 'desc')
    .limit(1)
    .executeTakeFirst();
  if (row) return { nodeId, version: row.version, doc: row.doc as PageDoc, authorId: row.author_id, origin: row.origin, updatedAt: row.created_at };
  // The readable text = newest successful text extraction (same rule as getNode).
  const ext = await tx
    .selectFrom('extraction')
    .select(['id', 'output'])
    .where('node_id', '=', nodeId)
    .where('status', '=', 'succeeded')
    .where(sql<boolean>`jsonb_typeof(output->'pages') = 'array'`)
    .orderBy('started_at', 'desc')
    .limit(1)
    .executeTakeFirst();
  const text = ((ext?.output?.pages ?? []) as Array<{ text: string }>).map((p) => p.text).join('\n\n').trim();
  return { nodeId, version: 0, doc: null, authorId: null, origin: null, updatedAt: null, ...(ext && text ? { seed: { text, extractionId: ext.id } } : {}) };
}

/** The current page of a node (version 0 and an optional seed when nothing was written yet). */
export async function getPage(ctx: AppContext, actor: Actor, nodeId: string, locale?: Locale): Promise<PageState | undefined> {
  const r = await withTenant(ctx.db, actor, async (tx) => {
    if (!(await liveNode(tx, nodeId))) return undefined;
    const raw = await stateInTx(tx, nodeId);
    const state = raw.doc ? { ...raw, doc: await redactRefs(tx, raw.doc, 'viewer', { locale }) } : raw;
    const blob = state.version === 0 && !state.seed
      ? await tx.selectFrom('node').select(['blob_sha256', 'mime']).where('id', '=', nodeId).where('type', '=', 'note').executeTakeFirst()
      : undefined;
    return { state, blob };
  });
  if (!r) return undefined;
  // A note that was just captured has no extraction yet: its typed text is the original itself.
  if (r.blob?.blob_sha256 && r.blob.mime?.startsWith('text/')) {
    const text = (await ctx.blobs.get(r.blob.blob_sha256)).toString('utf8').trim();
    if (text) return { ...r.state, seed: { text } };
  }
  return r.state;
}

/**
 * Appends a new page version (optimistic concurrency on `baseVersion`), syncs the page's user
 * `mentions` edges and schedules re-indexing. Originals and extractions are never touched.
 */
export async function savePage(ctx: AppContext, actor: Actor, nodeId: string, input: SaveInput): Promise<SaveResult> {
  return withTenant(ctx.db, actor, (tx) => savePageInTx(ctx, tx, actor, nodeId, input));
}

async function savePageInTx(ctx: AppContext, tx: Tx, actor: Actor, nodeId: string, input: SaveInput): Promise<SaveResult> {
  const node = await liveNode(tx, nodeId);
  if (!node) return { status: 'not_found' };
  // Serialise saves of one page; the unique (node_id, version) is the final guard.
  await sql`select pg_advisory_xact_lock(hashtext(${nodeId}::text))`.execute(tx);
  const current = await stateInTx(tx, nodeId);
  const served = current.doc ? await redactRefs(tx, current.doc, 'viewer', { locale: input.locale }) : null;
  if (current.version !== input.baseVersion) return { status: 'conflict', current: { ...current, doc: served } };
  const version = input.baseVersion + 1;
  input = { ...input, doc: keepStoredLabels(input.doc, current.doc, served) };
  await tx
    .insertInto('page_version')
    .values({
      id: newId(),
      tenant_id: actor.tenantId,
      node_id: nodeId,
      version,
      doc: json(input.doc),
      author_id: actor.userId || null,
      origin: input.origin ?? 'user',
      restored_from: input.restoredFrom ?? null,
      based_on: input.basedOn ?? null,
      chars: pageText(input.doc).length,
    })
    .execute();
  await syncMentions(tx, actor, nodeId, pageMentions(input.doc));
  if (node.type === 'note') await syncNoteTodos(tx, actor, nodeId, input.doc, node.occurred_at ?? node.created_at, node.visibility === 'personal');
  await tx.updateTable('node').set({ updated_at: new Date() }).where('id', '=', nodeId).execute();
  await ctx.queue.enqueuePageIndex(tx, { tenantId: actor.tenantId, nodeId });
  return { status: 'saved', version };
}

/**
 * A note's to-do finished or reopened elsewhere (dashboard, MCP) ticks its box in the note: a new
 * page version on top of the newest one, with only that item changed (found by the text key the
 * task keeps). Saved under the page lock, so it never overwrites a concurrent save; an editor that
 * is still open on the older version gets the usual conflict instead of losing anything.
 */
export async function checkPageTodo(ctx: AppContext, tx: Tx, actor: Actor, noteId: string, key: string, checked: boolean): Promise<boolean> {
  await sql`select pg_advisory_xact_lock(hashtext(${noteId}::text))`.execute(tx);
  const current = await stateInTx(tx, noteId);
  const doc = current.doc ? setPageTodo(current.doc, key, checked) : undefined;
  if (!doc) return false;
  return (await savePageInTx(ctx, tx, actor, noteId, { doc, baseVersion: current.version })).status === 'saved';
}

/** A to-do the user wrote, with what the note says about it (meeting notes: "@Anna … bis Freitag"). */
export interface NoteTodo {
  text: string;
  checked: boolean;
  due?: string | undefined;
  assigneeId?: string | undefined;
  assigneeName?: string | undefined;
  /** Meeting notes: seconds into the recording when it was written. */
  at?: number | undefined;
  /** The date chip on the item (the user's own pick): later moves of the chip move the due date. */
  chipDue?: string | undefined;
  /** The assignee is a person node the user `@`-mentioned (not a name the machine resolved). */
  assigneePicked?: boolean | undefined;
  /** Mentions one of the writer's personal items: the task is personal too. */
  personal?: boolean | undefined;
}

/**
 * A note's checkboxes are real tasks in "Zu erledigen": the user wrote them, so they are
 * `origin: user`, confirmed, and linked to the note (`due_for`). Ticking the box in the note marks
 * the task done (and back); finishing the task elsewhere is kept until the box itself changes.
 * A to-do removed from the note leaves the list. A resolved `@name` is the machine's reading of
 * the user's text, so its `assigned_to` edge is unreviewed; an `@`-mentioned person node on the
 * line is the user's own pick and assigns it the same way.
 * The due date is the item's date chip (picked by the user), else a due phrase in its text
 * ("bis Freitag") when the to-do is first written, counted from the note's date in the person's zone.
 */
async function syncNoteTodos(tx: Tx, actor: Actor, nodeId: string, doc: PageDoc, noteDate: Date, notePersonal: boolean): Promise<void> {
  const ref = localDay(noteDate, await timezoneOf(tx, actor));
  const todos = pageTodos(doc);
  const mentioned = [...new Set(todos.flatMap((x) => x.mentions))].filter((id) => UUID.test(id));
  // A to-do about one's own personal item (its title is in the to-do's text) is personal, also in
  // a shared note; a to-do about someone else's (invisible here) is theirs and left alone.
  const seen = mentioned.length ? await tx.selectFrom('node').select(['id', 'visibility']).where('id', 'in', mentioned).execute() : [];
  const personalRefs = new Set(notePersonal ? [] : seen.filter((r) => r.visibility === 'personal').map((r) => r.id));
  const visible = new Set(seen.map((r) => r.id));
  const people = new Map(
    mentioned.length
      ? (await tx.selectFrom('node').select(['id', 'title']).where('id', 'in', mentioned).where('type', '=', 'person').where('deleted_at', 'is', null).execute()).map((p) => [p.id, p.title])
      : [],
  );
  await syncTodos(
    tx,
    actor,
    nodeId,
    todos.filter((x) => x.mentions.every((id) => !UUID.test(id) || visible.has(id))).map(({ mentions, due: chip, ...x }) => {
      const phrase = chip ? undefined : findDuePhrase(x.text);
      const assigneeId = mentions.find((id) => people.has(id));
      return {
        ...x,
        due: chip ?? (phrase ? parseDuePhrase(phrase, ref) : undefined),
        ...(chip ? { chipDue: chip } : {}),
        ...(mentions.some((id) => personalRefs.has(id)) ? { personal: true } : {}),
        ...(assigneeId ? { assigneeId, assigneeName: people.get(assigneeId) ?? undefined, assigneePicked: true } : {}),
      };
    }),
  );
}

// SPEC-GAP: a to-do task's title (and `assigneeName`) is the to-do's text with the mention labels
// stored in the page, which is also the task's key (`source_ref`). After a rename the task still
// reads the old name until the to-do is edited; following it needs a key that names the ref by id
// (with a lookup by the old key while existing tasks migrate). Board cards already show the live
// assignee from the `assigned_to` edge; `assigneeName` is only their fallback.
export async function syncTodos(tx: Tx, actor: Actor, nodeId: string, all: NoteTodo[], extraProps: Record<string, unknown> = {}): Promise<void> {
  const todos = all.slice(0, 200);
  const refOf = (text: string) => `${nodeId}:${text.toLowerCase().slice(0, 300)}`;
  const existing = await tx
    .selectFrom('node')
    .select(['id', 'source_ref', 'props', 'deleted_at'])
    .where('type', '=', 'task')
    .where('source', '=', 'note')
    .where('source_ref', 'like', `${nodeId}:%`)
    .execute();
  const byRef = new Map(existing.map((e) => [e.source_ref!, e]));
  const now = new Date();
  for (const todo of todos) {
    const ref = refOf(todo.text);
    const row = byRef.get(ref);
    if (row) {
      const props = row.props as Record<string, unknown>;
      // The chip moved in the note → the task's due date follows; a date set elsewhere stays until then.
      const chip = todo.chipDue ?? null;
      const chipMoved = (props.noteDue ?? null) !== chip;
      if (props.noteChecked === todo.checked && !row.deleted_at && !chipMoved) continue;
      let next = props.noteChecked === todo.checked ? props : { ...props, done: todo.checked, doneAt: todo.checked ? now.toISOString() : null, noteChecked: todo.checked };
      if (chipMoved) next = { ...next, noteDue: chip };
      await tx
        .updateTable('node')
        .set({ props: json(next), deleted_at: null, updated_at: now, ...(chipMoved ? { occurred_at: chip ? new Date(`${chip}T00:00:00Z`) : null } : {}) })
        .where('id', '=', row.id)
        .execute();
      continue;
    }
    const id = newId();
    const created = await tx
      .insertInto('node')
      .values({
        id,
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        ...(todo.personal && actor.userId ? { visibility: 'personal' as const } : {}),
        type: 'task',
        title: todo.text.slice(0, 300),
        occurred_at: todo.due ? new Date(`${todo.due}T00:00:00Z`) : null,
        source: 'note',
        source_ref: ref,
        status: 'ready',
        props: json({
          kind: 'todo',
          done: todo.checked,
          ...(todo.checked ? { doneAt: now.toISOString() } : {}),
          noteChecked: todo.checked,
          confidence: 1,
          origin: 'user',
          userEdited: true,
          ...(todo.assigneeName ? { assigneeName: todo.assigneeName } : {}),
          ...(todo.at !== undefined ? { at: todo.at } : {}),
          ...(todo.chipDue ? { noteDue: todo.chipDue } : {}),
          ...extraProps,
        }),
      })
      // A task of this to-do that this person cannot see (someone's personal one) already exists.
      .onConflict((oc) => oc.columns(['tenant_id', 'source', 'source_ref']).where('source_ref', 'is not', null).doNothing())
      .returning('id')
      .executeTakeFirst()
      .then((r) => r?.id);
    if (!created) continue;
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: id, dst: nodeId, kind: 'due_for', origin: 'user', confidence: 1, review: 'confirmed', evidence: json([{ source: 'page', reason: 'To-do in der Notiz' }]), extraction_id: null })
      .execute();
    if (todo.assigneeId) {
      const picked = todo.assigneePicked
        ? { origin: 'user', confidence: 1, review: 'confirmed', evidence: json([{ source: 'page', reason: 'Person im To-do erwähnt' }]) }
        : { origin: 'heuristic', confidence: 0.9, review: 'unreviewed', evidence: json([{ quote: todo.text, reason: `@${todo.assigneeName ?? ''}` }]) };
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: id, dst: todo.assigneeId, kind: 'assigned_to', ...picked, extraction_id: null })
        .execute();
    }
  }
  const keep = new Set(todos.map((x) => refOf(x.text)));
  const gone = existing.filter((e) => !e.deleted_at && !keep.has(e.source_ref!)).map((e) => e.id);
  if (gone.length) await tx.updateTable('node').set({ deleted_at: now }).where('id', 'in', gone).execute();
}

/**
 * `@`/`[[` mentions and embedded cards → confirmed user `mentions` edges, marked with the page
 * evidence. A link that already existed for its own reason (drawn by hand, a confirmed machine
 * guess) only gains the page marker; removing the mention or the card takes back only what the
 * page added: a page-only edge is deleted, any other edge keeps its origin, review and evidence.
 */
async function syncMentions(tx: Tx, actor: Actor, nodeId: string, ids: string[]): Promise<void> {
  const wanted = ids.filter((id) => UUID.test(id) && id !== nodeId);
  const live = wanted.length
    ? (await tx.selectFrom('node').select('id').where('id', 'in', wanted).where('deleted_at', 'is', null).execute()).map((r) => r.id)
    : [];
  const marker = json([PAGE_EVIDENCE]);
  for (const dst of live) {
    // An explicit mention is the user's statement — it also confirms a machine guess for the same pair.
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst, kind: 'mentions', origin: 'user', review: 'confirmed', confidence: 1, evidence: marker })
      .onConflict((oc) =>
        oc.columns(['src', 'dst', 'kind']).doUpdateSet({
          origin: 'user',
          review: 'confirmed',
          confidence: 1,
          evidence: sql`case when edge.evidence @> ${json([{ source: 'page' }])}::jsonb then edge.evidence else coalesce(edge.evidence, '[]'::jsonb) || ${marker}::jsonb end`,
          updated_at: new Date(),
        }),
      )
      .execute();
  }
  const pageEdges = () => {
    let q = tx.updateTable('edge').where('src', '=', nodeId).where('kind', '=', 'mentions').where(sql<boolean>`evidence @> ${json([{ source: 'page' }])}::jsonb`);
    if (live.length) q = q.where('dst', 'not in', live);
    return q;
  };
  const otherEvidence = sql<boolean>`exists (select 1 from jsonb_array_elements(edge.evidence) x where x->>'source' is distinct from 'page')`;
  // Edges with a reason of their own stay; they only lose the page marker.
  await pageEdges()
    .set({ evidence: sql`(select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(edge.evidence) x where x->>'source' is distinct from 'page')`, updated_at: new Date() })
    .where(otherEvidence)
    .execute();
  let gone = tx.deleteFrom('edge').where('src', '=', nodeId).where('kind', '=', 'mentions').where(sql<boolean>`evidence @> ${json([{ source: 'page' }])}::jsonb`);
  if (live.length) gone = gone.where('dst', 'not in', live);
  await gone.execute();
}

export async function listPageVersions(ctx: AppContext, actor: Actor, nodeId: string) {
  return withTenant(ctx.db, actor, (tx) =>
    tx
      .selectFrom('page_version as v')
      .leftJoin('app_user as u', 'u.id', 'v.author_id')
      .select(['v.version', 'v.origin', 'v.restored_from', 'v.chars', 'v.created_at', 'v.author_id', 'u.display_name as author'])
      .where('v.node_id', '=', nodeId)
      .orderBy('v.version', 'desc')
      .limit(500)
      .execute(),
  );
}

export async function getPageVersion(ctx: AppContext, actor: Actor, nodeId: string, version: number) {
  return withTenant(ctx.db, actor, async (tx) => {
    const row = await tx.selectFrom('page_version').select(['version', 'doc', 'origin', 'author_id', 'created_at']).where('node_id', '=', nodeId).where('version', '=', version).executeTakeFirst();
    // A past version reads as it was written: only what this person may not see is hidden.
    return row ? { ...row, doc: await redactRefs(tx, row.doc as PageDoc, 'viewer', { live: false }) } : undefined;
  });
}

/** Restoring never rewrites history: the old content becomes a new version. */
export async function restorePageVersion(ctx: AppContext, actor: Actor, nodeId: string, version: number, baseVersion: number): Promise<SaveResult> {
  return withTenant(ctx.db, actor, async (tx) => {
    const old = await tx.selectFrom('page_version').select('doc').where('node_id', '=', nodeId).where('version', '=', version).executeTakeFirst();
    if (!old) return { status: 'not_found' };
    return savePageInTx(ctx, tx, actor, nodeId, { doc: old.doc as PageDoc, baseVersion, origin: 'restore', restoredFrom: version });
  });
}

/** A new, empty (or pre-filled) note — no blob: its page is the content from the first keystroke. */
export async function createNote(ctx: AppContext, actor: Actor, input: { title?: string; doc?: PageDoc }): Promise<string> {
  return withTenant(ctx.db, actor, async (tx) => {
    const id = newId();
    await tx
      .insertInto('node')
      .values({
        id,
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'note',
        title: input.title ?? null,
        source: 'note',
        status: 'ready',
        occurred_at: new Date(),
        props: json(input.title ? { titleSource: 'user' } : {}),
      })
      .execute();
    if (input.doc) await savePageInTx(ctx, tx, actor, id, { doc: input.doc, baseVersion: 0 });
    return id;
  });
}

/** Plain text of the current page, for the pipeline (chunks, full text, embeddings). */
export async function currentPageText(tx: Tx, nodeId: string): Promise<{ version: number; text: string } | undefined> {
  const row = await tx.selectFrom('page_version').select(['version', 'doc']).where('node_id', '=', nodeId).orderBy('version', 'desc').limit(1).executeTakeFirst();
  if (!row) return undefined;
  // Indexed text (chunks, snippets, summary, Ask) carries live titles, but only those everyone who
  // can read it may see: a shared page's shared targets; a personal page's, what its owner sees.
  // (The pipeline runs as the system, so RLS would show it everything.)
  const node = await tx.selectFrom('node').select(['visibility', 'owner_id']).where('id', '=', nodeId).executeTakeFirst();
  return { version: row.version, text: pageText(await redactRefs(tx, row.doc as PageDoc, node?.visibility === 'personal' ? { owner: node.owner_id } : 'shared')) };
}

export interface RecentItem {
  id: string;
  type: string;
  title: string | null;
  /** First words of the content, for the list row. */
  excerpt: string | null;
  /** Last edit of the page, else when the node arrived. */
  editedAt: Date;
  pinned: boolean;
}

/**
 * Notes (or notes and documents) by last edit, the person's pinned ones first — the "Notizen" page
 * and the dashboard's "Zuletzt bearbeitet". Sorts on typed columns only (invariant 6).
 */
export async function recentNodes(
  ctx: AppContext,
  actor: Actor,
  opts: { types: string[]; limit?: number; domainId?: string | undefined; pinnedFirst?: boolean },
): Promise<RecentItem[]> {
  return withTenant(ctx.db, actor, async (tx) => {
    const rows = await sql<{ id: string; type: string; title: string | null; summary: string | null; edited_at: Date; pinned: boolean }>`
      select n.id, n.type, n.title, n.summary,
             greatest(n.created_at, coalesce((select max(v.created_at) from page_version v where v.node_id = n.id), n.created_at)) as edited_at,
             (s.pinned_at is not null) as pinned
      from node n
      left join node_user_state s on s.node_id = n.id and s.user_id = ${actor.userId}
      where n.deleted_at is null and n.type = any(${opts.types}::text[])
        and n.mail_class is distinct from 'spam'
        and ${opts.domainId ? sql<boolean>`exists (select 1 from edge de where de.src = n.id and de.kind = 'in_domain' and de.dst = ${opts.domainId} and de.review <> 'rejected')` : sql<boolean>`true`}
      order by ${opts.pinnedFirst ? sql`(s.pinned_at is not null) desc,` : sql``} edited_at desc
      limit ${Math.min(opts.limit ?? 50, 200)}`.execute(tx);
    return rows.rows.map((r) => ({
      id: r.id,
      type: r.type,
      title: r.title,
      // Markdown marks ("# ", "- ") are noise in a one-line excerpt.
      excerpt: r.summary ? r.summary.replace(/(^|\s)[#>*-]+(?=\s)/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 160) : null,
      editedAt: r.edited_at,
      pinned: r.pinned,
    }));
  });
}
