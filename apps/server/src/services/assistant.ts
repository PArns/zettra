import { NOT_CONNECTIONS } from './node-meta.js';
import { actionTitle, buildGiroCode, cancellationLetter, type ActionTitleKind, type ActionTitleParams, type Locale } from '@zettra/core';
import { formats, messages } from '../i18n.js';
import { sql } from 'kysely';
import QRCode from 'qrcode';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant } from '../db/db.js';
import { inDomainSql } from './domains.js';
import { upcomingEvents } from '../connectors/calendar.js';
import { importantMails } from './dashboard.js';
import { checkMeetingTodo } from './meetings.js';
import { checkPageTodo, titleChanged } from './pages.js';
import { placeOnBoard, type BoardStatus, type OpenStatus } from './board.js';

/**
 * Zia: the proactive layer on top of the graph — what needs attention, what it costs, what
 * changed — instead of document lists (design doc §18).
 */

export type Bucket = 'overdue' | 'today' | 'week' | 'later' | 'undated';

/**
 * A machine-made task title in the requested language, rebuilt from its stored parameters; titles
 * the user edited (or tasks without parameters) are shown as stored.
 */
export function taskTitle(stored: string, props: Record<string, unknown>, locale: Locale): string {
  const params = props.titleParams as ActionTitleParams | undefined;
  if (!params || props.userEdited || locale === 'de') return stored;
  return actionTitle(String(props.kind) as ActionTitleKind, params, locale);
}

export interface TaskItem {
  id: string;
  title: string;
  kind: string;
  due: string | null;
  bucket: Bucket;
  docId: string | null;
  docTitle: string | null;
  confidence: number;
  canPay: boolean;
  /** The gross amount of the document the task is for, when one was recognised. */
  amount: number | null;
}

/** `soonDays`: the person's reminder horizon — due within it is "soon" (the `week` bucket). */
export function bucketOf(due: string | null, today: string, soonDays = 7): Bucket {
  if (!due) return 'undated';
  if (due < today) return 'overdue';
  if (due === today) return 'today';
  const soon = new Date(`${today}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + soonDays);
  return due <= soon.toISOString().slice(0, 10) ? 'week' : 'later';
}

const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

/**
 * Open tasks by due date. `about` narrows them to the tasks for one node (a note's own to-dos), or
 * also those for the nodes it links to (`linked`) — the "Offene Aufgaben" block in the editor.
 */
export async function openTasks(
  ctx: AppContext,
  actor: Actor,
  today = localToday(),
  domainId?: string,
  locale: Locale = 'de',
  soonDays?: number,
  about?: { nodeId: string; linked: boolean },
): Promise<TaskItem[]> {
  const horizon = soonDays ?? (await reminderPrefs(ctx, actor)).days;
  return withTenant(ctx.db, actor, async (tx) => {
    const rows = await sql<{
      id: string; title: string; occurred_at: Date | null; props: Record<string, unknown>;
      doc_id: string | null; doc_title: string | null; has_iban: boolean; amount: string | null;
    }>`
      select t.id, t.title, t.occurred_at, t.props, d.id as doc_id, d.title as doc_title,
             (select f.value_num from node_field f where f.node_id = d.id and f.key = 'amount_gross' and f.review <> 'rejected' order by f.confidence desc limit 1) as amount,
             exists(select 1 from node_field f where f.node_id = d.id and f.key = 'iban' and f.review <> 'rejected') as has_iban
      from node t
      left join edge e on e.src = t.id and e.kind = 'due_for'
      left join node d on d.id = e.dst and d.deleted_at is null
      where t.type = 'task' and t.deleted_at is null
        and coalesce((t.props->>'done')::boolean, false) = false
        and coalesce((t.props->>'dismissed')::boolean, false) = false
        and (t.props->>'snoozedUntil' is null or t.props->>'snoozedUntil' <= ${today})
        and ${domainId ? inDomainSql('t', domainId) : sql<boolean>`true`}
        and ${about ? aboutSql(about.nodeId, about.linked) : sql<boolean>`true`}
      order by t.occurred_at asc nulls last, t.created_at desc
      limit 200`.execute(tx);
    return rows.rows.map((r) => {
      const due = r.occurred_at ? r.occurred_at.toISOString().slice(0, 10) : null;
      return {
        id: r.id,
        title: taskTitle(r.title, r.props, locale),
        kind: String(r.props.kind ?? 'todo'),
        due,
        bucket: bucketOf(due, today, horizon),
        docId: r.doc_id,
        docTitle: r.doc_title,
        confidence: Number(r.props.confidence ?? 1),
        canPay: r.props.kind === 'pay' && r.has_iban,
        amount: r.amount === null ? null : Number(r.amount),
      };
    });
  });
}

/** The task is for the node, or (linked) for a node joined to it by a live, non-rejected link. */
function aboutSql(nodeId: string, linked: boolean) {
  const targets = linked
    ? sql`(select ${nodeId}::uuid union
           select case when l.src = ${nodeId}::uuid then l.dst else l.src end from edge l
           where (l.src = ${nodeId}::uuid or l.dst = ${nodeId}::uuid) and l.review <> 'rejected' and l.kind <> all(${NOT_CONNECTIONS}::text[]))`
    : sql`(select ${nodeId}::uuid)`;
  return sql<boolean>`exists (select 1 from edge f where f.src = t.id and f.kind = 'due_for' and f.dst in ${targets})`;
}

export async function updateTask(
  ctx: AppContext,
  actor: Actor,
  id: string,
  input: { done?: boolean; dismissed?: boolean; snoozeDays?: number; title?: string; due?: string | null; status?: BoardStatus; rank?: string },
  opts: { agent?: boolean } = {},
): Promise<boolean | 'placed_by_user'> {
  let renamed = false;
  const r = await updateTaskInTx(ctx, actor, id, input, opts, () => (renamed = true));
  if (renamed) await titleChanged(ctx, actor.tenantId, id);
  return r;
}

function updateTaskInTx(
  ctx: AppContext,
  actor: Actor,
  id: string,
  input: Parameters<typeof updateTask>[3],
  opts: { agent?: boolean },
  onRename: () => void,
): Promise<boolean | 'placed_by_user'> {
  return withTenant(ctx.db, actor, async (tx) => {
    const t = await tx.selectFrom('node').select(['props', 'title', 'source', 'source_ref', 'owner_id']).where('id', '=', id).where('type', '=', 'task').executeTakeFirst();
    if (!t) return false;
    // An agent (MCP) only changes tasks an agent created for this person; the person's own and
    // Zia's tasks stay the person's decision (invariant 13: no shortcut past the review).
    if (opts.agent && (t.source !== 'agent' || t.owner_id !== (actor.userId || null))) return false;
    // Taking back "not needed" is the person's undo; an agent may only dismiss.
    if (opts.agent && input.dismissed === false) return false;
    // …and only of their own "not needed": the last verdict they gave on this task must be it.
    const undoing = input.dismissed === false && !!(t.props as Record<string, unknown>).dismissed;
    if (undoing) {
      const last = await tx
        .selectFrom('feedback')
        .select('verdict')
        .where('target_type', '=', 'task')
        .where('target_id', '=', id)
        .where('user_id', '=', actor.userId)
        .orderBy('created_at', 'desc')
        .orderBy('id', 'desc')
        .executeTakeFirst();
      if (last?.verdict !== 'wrong') return false;
    }
    const props = { ...(t.props as Record<string, unknown>) };
    // A board move: "Erledigt" is done; an open column re-opens a done task and places it.
    const patch = { ...input };
    if (input.status === 'done') {
      if (!props.done) patch.done = true;
    } else if (input.status) {
      const placed = await placeOnBoard(tx, actor, id, input.status as OpenStatus, input.rank, opts.agent ? 'agent' : 'user');
      if (placed !== 'ok') return placed === 'refused' ? 'placed_by_user' : false;
      if (props.done) patch.done = false;
    }
    // Only a place on the board changed: the task itself (and its updated_at) stays as it was.
    const touchesNode = patch.done !== undefined || patch.dismissed !== undefined || patch.snoozeDays || patch.title !== undefined || patch.due !== undefined;
    if (!touchesNode) return true;
    if (patch.done !== undefined) {
      props.done = patch.done;
      props.doneAt = patch.done ? new Date().toISOString() : null;
    }
    if (patch.dismissed) props.dismissed = true;
    // Undone: back on the board in the column it left (its task_board row was kept). Feedback is
    // append-only: a 'withdrawn' row cancels the 'wrong' just before it (the statistics skip both).
    if (undoing) delete props.dismissed;
    if (patch.snoozeDays) {
      const d = new Date();
      d.setDate(d.getDate() + patch.snoozeDays);
      props.snoozedUntil = d.toISOString().slice(0, 10);
    }
    // A user-chosen due date (e.g. a task dragged onto another day) replaces any snooze.
    if (patch.due !== undefined) delete props.snoozedUntil;
    if (patch.title !== undefined || patch.due !== undefined) props.userEdited = true;
    await tx
      .updateTable('node')
      .set({
        props: json(props),
        ...(patch.title !== undefined ? { title: patch.title } : {}),
        ...(patch.due !== undefined ? { occurred_at: patch.due ? new Date(`${patch.due}T00:00:00Z`) : null } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    if (patch.title !== undefined && patch.title !== t.title) onRename();
    // A to-do written in a note (or a meeting's notes): its box there follows (two-way). The source
    // ref is "<note id>:<text key>"; the note's resync then records the box state on the task.
    if (patch.done !== undefined && t.source === 'note' && t.source_ref) {
      const noteId = t.source_ref.slice(0, 36);
      const key = t.source_ref.slice(37);
      if (props.meetingId) await checkMeetingTodo(ctx, tx, actor, noteId, key, patch.done);
      else await checkPageTodo(ctx, tx, actor, noteId, key, patch.done);
    }
    // "Not needed" is a judgement on the machine's suggestion → learning signal.
    if (patch.dismissed || patch.done || undoing) {
      await tx
        .insertInto('feedback')
        .values({
          id: newId(),
          tenant_id: actor.tenantId,
          user_id: actor.userId,
          target_type: 'task',
          target_id: id,
          verdict: undoing ? 'withdrawn' : patch.dismissed ? 'wrong' : 'correct',
          previous: json({ title: t.title, kind: props.kind }),
          correction: null,
          note: null,
        })
        .execute();
    }
    return true;
  });
}

/**
 * A new task, optionally for the node it is about (`due_for`). A user's task is confirmed and marked
 * user-edited, so no pipeline run ever rewrites or removes it; an agent's is unreviewed (invariant 13).
 * Returns undefined when `forNode` is not visible.
 */
export async function createTask(
  ctx: AppContext,
  actor: Actor,
  input: {
    title: string; due?: string | undefined; forNode?: string | undefined; kind?: string | undefined; origin: 'user' | 'agent'; agent?: string | undefined;
    /** Created straight into a board column (at `rank`). */
    status?: OpenStatus | undefined; rank?: string | undefined;
    /** The domain the person is looking at (a domain node id). */
    domainId?: string | undefined;
  },
): Promise<string | undefined> {
  return withTenant(ctx.db, actor, async (tx) => {
    if (input.forNode) {
      const target = await tx.selectFrom('node').select('id').where('id', '=', input.forNode).where('deleted_at', 'is', null).executeTakeFirst();
      if (!target) return undefined;
    }
    const agent = input.origin === 'agent';
    const id = newId();
    await tx
      .insertInto('node')
      .values({
        id,
        tenant_id: actor.tenantId,
        space_id: actor.spaceId,
        owner_id: actor.userId || null,
        type: 'task',
        title: input.title,
        occurred_at: input.due ? new Date(`${input.due}T00:00:00Z`) : null,
        source: agent ? 'agent' : 'user',
        source_ref: null,
        status: 'ready',
        props: json(
          agent
            ? { kind: input.kind ?? 'todo', done: false, confidence: 1, origin: 'agent', agent: input.agent ?? 'mcp-agent', review: 'unreviewed' }
            : { kind: input.kind ?? 'todo', done: false, confidence: 1, origin: 'user', userEdited: true },
        ),
      })
      .execute();
    if (input.forNode) {
      await tx
        .insertInto('edge')
        .values(
          agent
            ? { id: newId(), tenant_id: actor.tenantId, src: id, dst: input.forNode, kind: 'due_for', origin: 'agent', confidence: 0.9, review: 'unreviewed', evidence: json([{ agent: input.agent ?? 'mcp-agent', reason: 'task created by agent' }]), extraction_id: null }
            : { id: newId(), tenant_id: actor.tenantId, src: id, dst: input.forNode, kind: 'due_for', origin: 'user', confidence: 1, review: 'confirmed', evidence: json([{ reason: 'Von dir verknüpft' }]), extraction_id: null },
        )
        .execute();
    }
    if (input.status) await placeOnBoard(tx, actor, id, input.status, input.rank, input.origin);
    // Made while the board shows one domain: it belongs there (else it would vanish from the view).
    if (input.domainId && (await tx.selectFrom('node').select('id').where('id', '=', input.domainId).where('type', '=', 'domain').executeTakeFirst())) {
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: id, dst: input.domainId, kind: 'in_domain', origin: input.origin, confidence: 1, review: input.origin === 'user' ? 'confirmed' : 'unreviewed', evidence: json([{ reason: 'Im Bereich angelegt' }]), extraction_id: null })
        .execute();
    }
    return id;
  });
}

export interface LedgerItem {
  nodeId: string;
  title: string | null;
  issuer: string | null;
  monthly: number;
  amount: number | null;
  interval: string | null;
  review: string;
}

/** Life ledger: recurring costs per provider (latest document wins), normalised to per month. */
export async function ledger(ctx: AppContext, actor: Actor, domainId?: string): Promise<{ items: LedgerItem[]; monthlyTotal: number; yearlyTotal: number }> {
  return withTenant(ctx.db, actor, async (tx) => {
    const rows = await sql<{
      node_id: string; title: string | null; issuer: string | null; monthly: string; amount: string | null; interval: string | null; review: string;
    }>`
      select distinct on (coalesce(lower(i.value_text), n.id::text))
             n.id as node_id, n.title, i.value_text as issuer, m.value_num as monthly,
             a.value_num as amount, iv.value_text as interval, m.review
      from node_field m
      join node n on n.id = m.node_id and n.deleted_at is null
      left join node_field i on i.node_id = n.id and i.key = 'issuer' and i.review <> 'rejected'
      left join node_field a on a.node_id = n.id and a.key = 'recurring_amount' and a.review <> 'rejected'
      left join node_field iv on iv.node_id = n.id and iv.key = 'recurring_interval' and iv.review <> 'rejected'
      where m.key = 'monthly_cost' and m.review <> 'rejected'
        and ${domainId ? inDomainSql('n', domainId) : sql<boolean>`true`}
      order by coalesce(lower(i.value_text), n.id::text), n.occurred_at desc nulls last, n.created_at desc`.execute(tx);
    const items = rows.rows
      .map((r) => ({
        nodeId: r.node_id,
        title: r.title,
        issuer: r.issuer,
        monthly: Number(r.monthly),
        amount: r.amount === null ? null : Number(r.amount),
        interval: r.interval,
        review: r.review,
      }))
      .sort((a, b) => b.monthly - a.monthly);
    const monthlyTotal = Math.round(items.reduce((s, i) => s + i.monthly, 0) * 100) / 100;
    return { items, monthlyTotal, yearlyTotal: Math.round(monthlyTotal * 12 * 100) / 100 };
  });
}

export interface ContractItem {
  nodeId: string;
  title: string | null;
  issuer: string | null;
  cancelBy: string | null;
  end: string | null;
  notice: string | null;
  monthly: number | null;
  daysLeft: number | null;
}

/** Contract radar: everything with a term, sorted by the cancellation window. */
export async function contracts(ctx: AppContext, actor: Actor, domainId?: string): Promise<ContractItem[]> {
  return withTenant(ctx.db, actor, async (tx) => {
    const rows = await sql<{
      node_id: string; title: string | null; issuer: string | null; cancel_by: Date | null; contract_end: Date | null; notice: string | null; monthly: string | null;
    }>`
      select n.id as node_id, n.title,
        max(f.value_text) filter (where f.key = 'issuer') as issuer,
        max(f.value_date) filter (where f.key = 'cancel_by') as cancel_by,
        max(f.value_date) filter (where f.key = 'contract_end') as contract_end,
        max(f.value_text) filter (where f.key = 'notice_period') as notice,
        max(f.value_num) filter (where f.key = 'monthly_cost') as monthly
      from node n join node_field f on f.node_id = n.id and f.review <> 'rejected'
      where n.deleted_at is null and ${domainId ? inDomainSql('n', domainId) : sql<boolean>`true`}
      group by n.id, n.title
      having max(f.value_date) filter (where f.key in ('cancel_by', 'contract_end')) is not null
          or max(f.value_text) filter (where f.key = 'notice_period') is not null
      order by max(f.value_date) filter (where f.key = 'cancel_by') asc nulls last
      limit 200`.execute(tx);
    const today = new Date(`${localToday()}T00:00:00Z`).getTime();
    return rows.rows.map((r) => {
      const cancelBy = r.cancel_by ? r.cancel_by.toISOString().slice(0, 10) : null;
      return {
        nodeId: r.node_id,
        title: r.title,
        issuer: r.issuer,
        cancelBy,
        end: r.contract_end ? r.contract_end.toISOString().slice(0, 10) : null,
        notice: r.notice,
        monthly: r.monthly === null ? null : Number(r.monthly),
        daysLeft: cancelBy ? Math.round((new Date(`${cancelBy}T00:00:00Z`).getTime() - today) / 86400000) : null,
      };
    });
  });
}

/** New machine-made connections the user may want to glance at ("Zia hat verknüpft …"). */
export async function recentLinks(ctx: AppContext, actor: Actor, limit = 6, domainId?: string) {
  return withTenant(ctx.db, actor, async (tx) =>
    (
      await sql<{
        id: string; kind: string; confidence: number; evidence: Array<{ reason?: string; quote?: string; agent?: string }>; origin: string;
        src_id: string; src_title: string | null; src_type: string; dst_id: string; dst_title: string | null; dst_type: string;
      }>`
        select e.id, e.kind, e.confidence, e.evidence, e.origin,
               s.id as src_id, s.title as src_title, s.type as src_type, d.id as dst_id, d.title as dst_title, d.type as dst_type
        from edge e
        join node s on s.id = e.src and s.deleted_at is null
        join node d on d.id = e.dst and d.deleted_at is null
        where e.review = 'unreviewed' and e.kind in ('related', 'mentions', 'sender', 'in_case', 'follows_up', 'same_entity')
          and e.origin in ('heuristic', 'model', 'agent')
          and ${domainId ? inDomainSql('s', domainId) : sql<boolean>`true`}
        order by e.created_at desc
        limit ${limit}`.execute(tx)
    ).rows,
  );
}

export interface ReminderPrefs {
  /** Days ahead that payments, deadlines and appointments count as "soon". */
  days: number;
  /** Whether Zia prepares the daily summary (the briefing). */
  dailyBrief: boolean;
}

export async function reminderPrefs(ctx: AppContext, actor: Actor): Promise<ReminderPrefs> {
  const row = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('app_user').select(['remind_days', 'daily_brief']).where('id', '=', actor.userId).executeTakeFirst());
  return { days: row?.remind_days ?? 7, dailyBrief: row?.daily_brief ?? true };
}

export async function setReminderPrefs(ctx: AppContext, actor: Actor, patch: Partial<ReminderPrefs>): Promise<void> {
  if (patch.days === undefined && patch.dailyBrief === undefined) return;
  await withTenant(ctx.db, actor, (tx) =>
    tx
      .updateTable('app_user')
      .set({ ...(patch.days !== undefined ? { remind_days: patch.days } : {}), ...(patch.dailyBrief !== undefined ? { daily_brief: patch.dailyBrief } : {}) })
      .where('id', '=', actor.userId)
      .execute(),
  );
}

export async function attention(ctx: AppContext, actor: Actor, domainId?: string, locale: Locale = 'de') {
  const today = localToday();
  const reminders = await reminderPrefs(ctx, actor);
  const [tasks, money, links, radar, events, mails] = await Promise.all([
    openTasks(ctx, actor, today, domainId, locale, reminders.days),
    ledger(ctx, actor, domainId),
    recentLinks(ctx, actor, 6, domainId),
    contracts(ctx, actor, domainId),
    upcomingEvents(ctx, actor, reminders.days, domainId ? (a) => inDomainSql(a, domainId) : undefined),
    importantMails(ctx, actor, domainId),
  ]);
  const counts = { overdue: 0, today: 0, week: 0, later: 0, undated: 0 } as Record<Bucket, number>;
  for (const t of tasks) counts[t.bucket]++;
  const newToday = await withTenant(ctx.db, actor, async (tx) =>
    (
      await sql<{ n: number }>`select count(*)::int as n from node n where n.deleted_at is null and n.type in ('document','email','note') and n.created_at > now() - interval '24 hours' and ${domainId ? inDomainSql('n', domainId) : sql<boolean>`true`}`.execute(tx)
    ).rows[0]!.n,
  );
  return { today, reminders, tasks, counts, ledger: money, links, contracts: radar.filter((c) => c.daysLeft !== null && c.daysLeft >= 0 && c.daysLeft <= 90), newToday, events, mails };
}

/** The morning brief — plain sentences in the user's language, meant to be read aloud. */
export async function brief(ctx: AppContext, actor: Actor, domainId?: string, locale: Locale = 'de') {
  const m = messages(locale);
  const f = formats(locale);
  const a = await attention(ctx, actor, domainId, locale);
  // The daily summary is switched off: nothing to read out.
  if (!a.reminders.dailyBrief) return { text: '', lines: [] as string[] };
  const user = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('app_user').select('display_name').where('id', '=', actor.userId).executeTakeFirst());
  const lines: string[] = [`${m.hello(new Date().getHours())}${user?.display_name ? `, ${user.display_name}` : ''}. ${m.todayIs(f.longDay(a.today))}`];
  const list = (items: TaskItem[]) => items.slice(0, 3).map((t) => t.title).join('; ');
  const overdue = a.tasks.filter((t) => t.bucket === 'overdue');
  const todays = a.tasks.filter((t) => t.bucket === 'today');
  const week = a.tasks.filter((t) => t.bucket === 'week');
  const todaysEvents = a.events.filter((e) => e.start.slice(0, 10) === a.today || (e.start <= `${a.today}T23:59` && e.start >= `${a.today}T00:00`));
  if (todaysEvents.length) {
    const fmt = (e: (typeof todaysEvents)[number]) => (e.all_day ? e.title : `${f.time(e.start)} ${e.title}`);
    lines.push(m.eventsToday(todaysEvents.length, todaysEvents.slice(0, 3).map(fmt).join('; ')));
  }
  if (overdue.length) lines.push(m.overdue(overdue.length, list(overdue)));
  if (todays.length) lines.push(m.dueToday(list(todays)));
  if (week.length) lines.push(m.thisWeek(list(week), week.length - 3));
  if (!overdue.length && !todays.length && !week.length) lines.push(m.nothingDue());
  const soonCancel = a.contracts.filter((c) => (c.daysLeft ?? 99) <= 30);
  for (const c of soonCancel.slice(0, 2)) lines.push(m.cancelWindow(c.issuer ?? c.title ?? m.aContract(), c.daysLeft ?? 0, f.longDay(c.cancelBy!)));
  if (a.ledger.items.length) lines.push(m.fixedCosts(f.money(a.ledger.monthlyTotal)));
  if (a.newToday) lines.push(m.newItems(a.newToday));
  if (a.links.length) lines.push(m.newLinks());
  return { text: lines.join(' '), lines, attention: a, locale };
}

/** Learning curve (design doc §18 #5): how often the machine was right, per task and origin. */
export async function quality(ctx: AppContext, actor: Actor) {
  return withTenant(ctx.db, actor, async (tx) => {
    const edges = await sql<{ kind: string; origin: string; review: string; n: number }>`
      select kind, origin, review, count(*)::int as n from edge
      where origin in ('heuristic', 'model', 'agent') group by 1, 2, 3`.execute(tx);
    const fields = await sql<{ key: string; origin: string; review: string; n: number }>`
      select key, origin, review, count(*)::int as n from node_field
      where (origin in ('heuristic', 'model', 'agent') or review = 'corrected')
        and not evidence @> '[{"superseded":"correction"}]'::jsonb
      group by 1, 2, 3`.execute(tx);
    const weekly = await sql<{ week: Date; correct: number; wrong: number }>`
      with f as (
        select created_at, verdict,
               lead(verdict) over (partition by user_id, target_type, target_id order by created_at, id) as next
        from feedback)
      -- A withdrawn verdict (an undone "Nicht nötig") counts as neither, nor does the one it cancels.
      select date_trunc('week', created_at) as week,
             count(*) filter (where verdict = 'correct')::int as correct,
             count(*) filter (where verdict <> 'correct')::int as wrong
      from f where verdict <> 'withdrawn' and next is distinct from 'withdrawn'
      group by 1 order by 1 desc limit 12`.execute(tx);
    const agents = await sql<{ agent: string; review: string; n: number }>`
      select coalesce(evidence->0->>'agent', 'unbekannt') as agent, review, count(*)::int as n
      from edge where origin = 'agent' group by 1, 2`.execute(tx);
    type Row = { task: string; origin: string; confirmed: number; corrected: number; rejected: number; unreviewed: number; precision: number | null };
    const fold = (rows: Array<{ origin: string; review: string; n: number; task: string }>): Row[] => {
      const m = new Map<string, Row>();
      for (const r of rows) {
        const k = `${r.task}|${r.origin}`;
        const row = m.get(k) ?? { task: r.task, origin: r.origin, confirmed: 0, corrected: 0, rejected: 0, unreviewed: 0, precision: null };
        if (r.review === 'confirmed') row.confirmed += r.n;
        else if (r.review === 'corrected') row.corrected += r.n;
        else if (r.review === 'rejected') row.rejected += r.n;
        else row.unreviewed += r.n;
        m.set(k, row);
      }
      for (const row of m.values()) {
        const judged = row.confirmed + row.corrected + row.rejected;
        row.precision = judged ? Math.round((row.confirmed / judged) * 100) / 100 : null;
      }
      return [...m.values()].sort((a, b) => b.confirmed + b.rejected + b.corrected - (a.confirmed + a.rejected + a.corrected));
    };
    return {
      links: fold(edges.rows.map((r) => ({ ...r, task: r.kind }))),
      fields: fold(fields.rows.map((r) => ({ ...r, task: r.key }))),
      agents: fold(agents.rows.map((r) => ({ ...r, task: r.agent, origin: 'agent' }))),
      weekly: weekly.rows.reverse().map((w) => ({ week: w.week.toISOString().slice(0, 10), correct: w.correct, wrong: w.wrong })),
    };
  });
}

async function fieldMap(ctx: AppContext, actor: Actor, nodeId: string) {
  return withTenant(ctx.db, actor, async (tx) => {
    const node = await tx.selectFrom('node').select(['title']).where('id', '=', nodeId).executeTakeFirst();
    if (!node) return undefined;
    const rows = await tx
      .selectFrom('node_field')
      .select(['key', 'value_text', 'value_num', 'value_date'])
      .where('node_id', '=', nodeId)
      .where('review', '<>', 'rejected')
      .execute();
    const f = Object.fromEntries(rows.map((r) => [r.key, r]));
    return { title: node.title, f };
  });
}

/** GiroCode SVG for an invoice-like document; undefined if IBAN or name is missing. */
export async function giroCodeSvg(ctx: AppContext, actor: Actor, nodeId: string): Promise<string | undefined> {
  const data = await fieldMap(ctx, actor, nodeId);
  const iban = data?.f.iban?.value_text;
  if (!data || !iban) return undefined;
  const payload = buildGiroCode({
    name: data.f.issuer?.value_text ?? data.title ?? 'Empfänger',
    iban,
    ...(data.f.amount_gross?.value_num ? { amount: Number(data.f.amount_gross.value_num) } : {}),
    remittance: [data.f.invoice_no?.value_text && `RE ${data.f.invoice_no.value_text}`, data.f.customer_no?.value_text && `KD ${data.f.customer_no.value_text}`]
      .filter(Boolean)
      .join(' '),
  });
  return QRCode.toString(payload, { type: 'svg', errorCorrectionLevel: 'M', margin: 1 });
}

export async function cancellationDraft(ctx: AppContext, actor: Actor, nodeId: string): Promise<string | undefined> {
  const data = await fieldMap(ctx, actor, nodeId);
  if (!data) return undefined;
  const iso = (d: Date | null | undefined) => (d ? d.toISOString().slice(0, 10) : undefined);
  const end = iso(data.f.contract_end?.value_date);
  return cancellationLetter({
    ...(data.f.issuer?.value_text ? { issuer: data.f.issuer.value_text } : {}),
    ...(data.f.contract_no?.value_text ? { contractNo: data.f.contract_no.value_text } : {}),
    ...(data.f.customer_no?.value_text ? { customerNo: data.f.customer_no.value_text } : {}),
    ...(end ? { effectiveEnd: end } : {}),
    ...(data.title ? { subject: data.title } : {}),
  });
}
