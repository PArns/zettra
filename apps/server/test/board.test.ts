import { rankBetween } from '@zettra/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { json, newId, withTenant } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { boardTasks } from '../src/services/board.js';
import { createTask, quality, updateTask } from '../src/services/assistant.js';
import { myPerson, setMyPerson } from '../src/services/auth.js';
import { ingest } from '../src/services/ingest.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('board'));
});
afterAll(async () => {
  await close?.();
});

const board = async (a = actor, doneDays: number | null = 14) => (await boardTasks(ctx, a, { doneDays })).cards;
const card = async (id: string, a = actor) => (await board(a)).find((c) => c.id === id);

describe('task board', () => {
  it('shows every task, new ones in "todo", and moves one with a single rank', async () => {
    const a = (await createTask(ctx, actor, { title: 'A', origin: 'user' }))!;
    const b = (await createTask(ctx, actor, { title: 'B', origin: 'user' }))!;
    expect((await card(a))?.status).toBe('todo');
    const todo = (await board()).filter((c) => c.status === 'todo').map((c) => c.id);
    expect(todo.indexOf(a)).toBeLessThan(todo.indexOf(b));

    // B before A, then into "doing".
    const first = (await board()).find((c) => c.id === a)!;
    expect(await updateTask(ctx, actor, b, { status: 'todo', rank: rankBetween(null, first.rank) })).toBe(true);
    const after = (await board()).filter((c) => c.status === 'todo').map((c) => c.id);
    expect(after.indexOf(b)).toBeLessThan(after.indexOf(a));
    expect(await updateTask(ctx, actor, b, { status: 'doing', rank: rankBetween(null, null) })).toBe(true);
    expect((await card(b))?.status).toBe('doing');
  });

  it('keeps "Erledigt" in sync with done both ways', async () => {
    const id = (await createTask(ctx, actor, { title: 'Sync', origin: 'user', status: 'backlog' }))!;
    expect((await card(id))?.status).toBe('backlog');
    await updateTask(ctx, actor, id, { status: 'done' });
    const done = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select('props').where('id', '=', id).executeTakeFirstOrThrow());
    expect((done.props as Record<string, unknown>).done).toBe(true);
    expect((await card(id))?.status).toBe('done');
    // Re-opened elsewhere (Zia feed, note checkbox): back to the column it left.
    await updateTask(ctx, actor, id, { done: false });
    expect((await card(id))?.status).toBe('backlog');
    // Ticked off elsewhere: in "Erledigt"; moved out on the board: open again.
    await updateTask(ctx, actor, id, { done: true });
    expect((await card(id))?.status).toBe('done');
    await updateTask(ctx, actor, id, { status: 'doing' });
    const reopened = await card(id);
    expect(reopened?.status).toBe('doing');
    expect(reopened?.doneAt).toBeNull();
  });

  it('shows only recently done tasks unless asked for all', async () => {
    const id = (await createTask(ctx, actor, { title: 'Old', origin: 'user' }))!;
    await updateTask(ctx, actor, id, { done: true });
    await withTenant(ctx.db, actor, (tx) =>
      tx.updateTable('node').set({ props: json({ kind: 'todo', done: true, doneAt: '2020-01-01T00:00:00.000Z', origin: 'user' }) }).where('id', '=', id).execute(),
    );
    const recent = await boardTasks(ctx, actor, { doneDays: 14 });
    expect(recent.cards.some((c) => c.id === id)).toBe(false);
    expect(recent.hiddenDone).toBeGreaterThanOrEqual(1);
    expect((await board(actor, null)).some((c) => c.id === id)).toBe(true);
  });

  it("never lets an agent override the person's placement (invariants 5, 13)", async () => {
    const id = (await createTask(ctx, actor, { title: 'Agent task', origin: 'agent', status: 'backlog' }))!;
    const c = await card(id);
    expect(c?.machine).toBe('agent');
    expect(c?.status).toBe('backlog');
    expect(await updateTask(ctx, actor, id, { status: 'doing' }, { agent: true })).toBe(true);
    // The person moves it: from now on the agent cannot change its column.
    await updateTask(ctx, actor, id, { status: 'todo' });
    expect(await updateTask(ctx, actor, id, { status: 'backlog' }, { agent: true })).toBe('placed_by_user');
    expect((await card(id))?.status).toBe('todo');
    // Agents never move the person's own tasks.
    const own = (await createTask(ctx, actor, { title: 'Mine', origin: 'user' }))!;
    expect(await updateTask(ctx, actor, own, { status: 'doing' }, { agent: true })).toBe(false);
  });

  it('keeps a machine task the person placed when a later pipeline run no longer finds it', async () => {
    const text = ['Stadtwerke Musterstadt GmbH', 'Rechnung', 'Gesamtbetrag 84,00 €', 'Bitte zu zahlen bis 15.12.2026', 'IBAN DE89 3704 0044 0532 0130 00'].join('\n');
    const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(text), filename: 'rechnung.txt', source: 'upload' });
    await runPipeline(ctx, actor.tenantId, r.nodeId);
    const machine = async () =>
      withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select('id').where('type', '=', 'task').where('source', '=', 'action').where('source_ref', 'like', `${r.nodeId}:%`).execute());
    const [task] = await machine();
    expect(task).toBeDefined();
    expect((await card(task!.id))?.machine).toBe('zia');
    // Two tasks the next run will no longer find: one placed on the board, one untouched.
    const stale = newId();
    await withTenant(ctx.db, actor, async (tx) => {
      await tx.updateTable('node').set({ source_ref: `${r.nodeId}:gone` }).where('id', '=', task!.id).execute();
      await tx.insertInto('node').values({ id: stale, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId || null, type: 'task', title: 'stale', source: 'action', source_ref: `${r.nodeId}:stale`, status: 'ready', props: json({ kind: 'todo', done: false }) }).execute();
    });
    await updateTask(ctx, actor, task!.id, { status: 'doing' });
    await runPipeline(ctx, actor.tenantId, r.nodeId);
    const left = (await machine()).map((t) => t.id);
    expect(left).not.toContain(stale);
    expect(left).toContain(task!.id);
    const after = await card(task!.id);
    expect(after?.status).toBe('doing');
    // Placed by the person: theirs now, no "unreviewed machine" badge.
    expect(after?.machine).toBeNull();
  });

  it('reorders without touching the task, and renumbers a column whose keys grew long', async () => {
    const ids: string[] = [];
    for (const [title, rank] of [['R1', 'a'], ['R2', 'b'], ['R3', 'c']] as const) ids.push((await createTask(ctx, actor, { title, origin: 'user', status: 'backlog', rank }))!);
    const stamp = async (id: string) => (await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select('updated_at').where('id', '=', id).executeTakeFirstOrThrow())).updated_at.getTime();
    const before = await stamp(ids[2]!);
    // R3 lands between R1 and R2 with a key that grew long: the column is renumbered, order kept.
    expect(await updateTask(ctx, actor, ids[2]!, { status: 'backlog', rank: `a${'z'.repeat(69)}` })).toBe(true);
    const col = (await board()).filter((c) => c.status === 'backlog');
    expect(col.filter((c) => ids.includes(c.id)).map((c) => c.title)).toEqual(['R1', 'R3', 'R2']);
    expect(Math.max(...col.map((c) => c.rank.length))).toBeLessThan(10);
    expect(await stamp(ids[2]!)).toBe(before);
  });

  it('puts a card made in a domain view into that domain and counts the tasks outside it', async () => {
    const domain = await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select('id').where('type', '=', 'domain').executeTakeFirst());
    expect(domain).toBeDefined();
    const id = (await createTask(ctx, actor, { title: 'In domain', origin: 'user', status: 'todo', domainId: domain!.id }))!;
    const view = await boardTasks(ctx, actor, { doneDays: 14, domainId: domain!.id });
    expect(view.cards.some((c) => c.id === id)).toBe(true);
    expect(view.outsideDomain).toBeGreaterThan(0);
    expect(view.truncated).toEqual({ backlog: 0, todo: 0, doing: 0, done: 0 });
  });

  it('isolates tenants and personal tasks', async () => {
    const id = (await createTask(ctx, actor, { title: 'Tenant A only', origin: 'user', status: 'doing' }))!;
    const other = await createTenant(ctx.db, 'Board neighbour');
    expect((await board(other)).some((c) => c.id === id)).toBe(false);
    expect(await updateTask(ctx, other, id, { status: 'backlog' })).toBe(false);
    const rows = await withTenant(ctx.db, other, (tx) => tx.selectFrom('task_board').selectAll().execute());
    expect(rows).toHaveLength(0);
    // Writing a row into another tenant is refused by RLS.
    await expect(
      withTenant(ctx.db, other, (tx) => tx.insertInto('task_board').values({ node_id: id, tenant_id: actor.tenantId, status: 'todo', rank: 'm' }).execute()),
    ).rejects.toThrow();

    // A personal task is invisible to another member of the same tenant, with its board row.
    const personal = (await createTask(ctx, actor, { title: 'Private', origin: 'user', status: 'doing' }))!;
    await withTenant(ctx.db, actor, (tx) => tx.updateTable('node').set({ visibility: 'personal' }).where('id', '=', personal).execute());
    const member = { ...actor, userId: newId() };
    await withTenant(ctx.db, { tenantId: actor.tenantId, userId: '' }, (tx) =>
      tx.insertInto('app_user').values({ id: member.userId, tenant_id: actor.tenantId, email: `m-${member.userId}@example.org`, display_name: 'M', role: 'member' }).execute(),
    );
    expect((await board(member)).some((c) => c.id === personal)).toBe(false);
    const seen = await withTenant(ctx.db, member, (tx) => tx.selectFrom('task_board').select('node_id').where('node_id', '=', personal).execute());
    expect(seen).toHaveLength(0);
  });
  it('takes back "Nicht nötig": the card returns to its column, agents cannot undo', async () => {
    const id = (await createTask(ctx, actor, { title: 'Oops', origin: 'user', status: 'doing' }))!;
    expect(await updateTask(ctx, actor, id, { dismissed: true })).toBe(true);
    expect(await card(id)).toBeUndefined();
    const verdicts = async () =>
      (await withTenant(ctx.db, actor, (tx) => tx.selectFrom('feedback').select('verdict').where('target_id', '=', id).orderBy('created_at').orderBy('id').execute())).map((v) => v.verdict);
    expect(await verdicts()).toEqual(['wrong']);
    expect(await updateTask(ctx, actor, id, { dismissed: false }, { agent: true })).toBe(false);
    expect(await card(id)).toBeUndefined();
    // Another member cannot take back this person's verdict.
    const member = { ...actor, userId: newId() };
    await withTenant(ctx.db, { tenantId: actor.tenantId, userId: '' }, (tx) =>
      tx.insertInto('app_user').values({ id: member.userId, tenant_id: actor.tenantId, email: `u-${member.userId}@example.org`, display_name: 'U', role: 'member' }).execute(),
    );
    expect(await updateTask(ctx, member, id, { dismissed: false })).toBe(false);
    const weekly = async () => (await quality(ctx, actor)).weekly.reduce((n, w) => n + w.wrong, 0);
    const wrongBefore = await weekly();
    expect(await updateTask(ctx, actor, id, { dismissed: false })).toBe(true);
    expect((await card(id))?.status).toBe('doing');
    // Append-only: a counter-row, and the statistics count neither.
    expect(await verdicts()).toEqual(['wrong', 'withdrawn']);
    expect(await weekly()).toBe(wrongBefore - 1);
  });

  it('"Nur meine": assigned to my person node, or nobody\'s and mine; set by me only', async () => {
    const other = await createTenant(ctx.db, 'Me neighbour');
    await withTenant(ctx.db, actor, (tx) => tx.updateTable('app_user').set({ email: 'me@example.org' }).where('id', '=', actor.userId).execute());
    const [me, you] = [newId(), newId()];
    await withTenant(ctx.db, actor, (tx) =>
      tx
        .insertInto('node')
        .values([
          { id: me, tenant_id: actor.tenantId, space_id: actor.spaceId, type: 'person', title: 'Ich Selbst', props: json({ emails: ['ME@example.org'] }) },
          { id: you, tenant_id: actor.tenantId, space_id: actor.spaceId, type: 'person', title: 'Du', props: json({}) },
        ])
        .execute(),
    );
    // Offered by e-mail, but not linked until the person confirms (invariant 14).
    expect(await myPerson(ctx, actor)).toEqual({ person: null, suggestion: { id: me, title: 'Ich Selbst' } });
    const assign = async (task: string, person: string) =>
      withTenant(ctx.db, actor, (tx) =>
        tx.insertInto('edge').values({ id: newId(), tenant_id: actor.tenantId, src: task, dst: person, kind: 'assigned_to', origin: 'user', review: 'confirmed' }).execute(),
      );
    const mineA = (await createTask(ctx, actor, { title: 'Mine assigned', origin: 'user' }))!;
    const yours = (await createTask(ctx, actor, { title: 'Yours', origin: 'user' }))!;
    const nobodys = (await createTask(ctx, actor, { title: 'Nobody', origin: 'user' }))!;
    await assign(mineA, me);
    await assign(yours, you);
    expect((await boardTasks(ctx, actor, { doneDays: 14 })).linked).toBe(false);
    expect((await card(mineA))?.mine).toBe(false);
    expect((await card(nobodys))?.mine).toBe(true);

    // Another tenant's person cannot be linked; an own one can.
    const foreign = newId();
    await withTenant(ctx.db, other, (tx) =>
      tx.insertInto('node').values({ id: foreign, tenant_id: other.tenantId, space_id: other.spaceId, type: 'person', title: 'Fremd', props: json({}) }).execute(),
    );
    expect(await setMyPerson(ctx, actor, foreign)).toBe(false);
    expect(await setMyPerson(ctx, actor, mineA)).toBe(false); // not a person
    expect(await setMyPerson(ctx, actor, me)).toBe(true);
    expect(await myPerson(ctx, actor)).toEqual({ person: { id: me, title: 'Ich Selbst' }, suggestion: null });
    const b = await boardTasks(ctx, actor, { doneDays: 14 });
    expect(b.linked).toBe(true);
    const mine = new Set(b.cards.filter((c) => c.mine).map((c) => c.id));
    expect(mine.has(mineA)).toBe(true);
    expect(mine.has(nobodys)).toBe(true);
    expect(mine.has(yours)).toBe(false);
    // Another member: the same cards are not theirs.
    const member = { ...actor, userId: newId() };
    await withTenant(ctx.db, { tenantId: actor.tenantId, userId: '' }, (tx) =>
      tx.insertInto('app_user').values({ id: member.userId, tenant_id: actor.tenantId, email: `m-${member.userId}@example.org`, display_name: 'M', role: 'member' }).execute(),
    );
    expect((await boardTasks(ctx, member, { doneDays: 14 })).cards.filter((c) => [mineA, nobodys].includes(c.id) && c.mine)).toEqual([]);
    expect(await setMyPerson(ctx, actor, null)).toBe(true);
  });
});
