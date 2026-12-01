import { matchMeeting, planMerge, type MatchableEvent, type ReviewState } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor } from '../context.js';
import { json, newId, type Tx } from '../db/db.js';

/** Node types that can be the notes of a meeting (typed notes, scans, transcripts). */
export const NOTE_TYPES = ['note', 'document', 'transcript'];

interface EventProps {
  start?: string;
  end?: string;
  allDay?: boolean;
  organizer?: { email: string; name?: string } | null;
  attendees?: Array<{ email: string; name?: string }>;
}

async function candidateEvents(tx: Tx, around: Date): Promise<MatchableEvent[]> {
  const rows = await tx
    .selectFrom('node')
    .select(['id', 'title', 'props'])
    .where('type', '=', 'event')
    .where('deleted_at', 'is', null)
    .where('occurred_at', '>=', new Date(around.getTime() - 2 * 86400000))
    .where('occurred_at', '<=', new Date(around.getTime() + 86400000))
    .limit(200)
    .execute();
  return rows.map((r) => {
    const p = r.props as EventProps;
    return {
      id: r.id,
      title: r.title ?? '',
      start: p.start ?? '',
      end: p.end ?? p.start ?? '',
      allDay: !!p.allDay,
      people: [p.organizer, ...(p.attendees ?? [])].filter((x): x is { email: string; name?: string } => !!x),
    };
  });
}

/**
 * Links a note-like node to the meeting it belongs to (`notes_of`, unreviewed, with reasons).
 * The time is when the note was captured (created_at); planMerge keeps user decisions.
 */
export async function linkMeetingForNode(tx: Tx, actor: Actor, nodeId: string): Promise<string | undefined> {
  const node = await tx.selectFrom('node').select(['id', 'type', 'title', 'created_at', 'props']).where('id', '=', nodeId).executeTakeFirst();
  if (!node || !NOTE_TYPES.includes(node.type) || (node.props as { bulk?: boolean }).bulk) return undefined;
  const text = (await tx.selectFrom('chunk').select('text').where('node_id', '=', nodeId).orderBy('ord').limit(6).execute()).map((c) => c.text).join('\n');
  const events = await candidateEvents(tx, node.created_at);
  const match = events.length ? matchMeeting({ title: node.title ?? '', text, time: node.created_at.toISOString() }, events) : undefined;

  const existing = await tx.selectFrom('edge').select(['id', 'dst', 'review', 'origin']).where('src', '=', nodeId).where('kind', '=', 'notes_of').execute();
  const plan = planMerge(
    existing.map((e) => ({ id: e.id, identity: `notes_of:${e.dst}`, slot: 'notes_of', review: e.review as ReviewState, origin: e.origin })),
    match ? [{ identity: `notes_of:${match.eventId}`, slot: 'notes_of' }] : [],
    { managedSlots: ['notes_of'] },
  );
  if (plan.remove.length) await tx.deleteFrom('edge').where('id', 'in', plan.remove).execute();
  if (!match) return undefined;
  const evidence = json(match.reasons.map((reason) => ({ reason })));
  for (const u of plan.update) await tx.updateTable('edge').set({ confidence: match.score, evidence, updated_at: new Date() }).where('id', '=', u.id).execute();
  for (const _p of plan.insert) {
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: match.eventId, kind: 'notes_of', origin: 'heuristic', confidence: match.score, review: 'unreviewed', evidence, extraction_id: null })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
      .execute();
  }
  return match.eventId;
}

/** When an event arrives after its notes (calendar synced later): re-match notes around it. */
export async function linkNotesForEvent(tx: Tx, actor: Actor, eventId: string): Promise<number> {
  const ev = await tx.selectFrom('node').select(['props']).where('id', '=', eventId).executeTakeFirst();
  const p = (ev?.props ?? {}) as EventProps;
  if (!p.start || p.allDay) return 0;
  const start = new Date(p.start);
  const end = new Date(p.end ?? p.start);
  const notes = await sql<{ id: string }>`
    select n.id from node n
    where n.type in (${sql.join(NOTE_TYPES)}) and n.deleted_at is null
      and n.created_at between ${new Date(start.getTime() - 3600000)} and ${new Date(end.getTime() + 2 * 86400000)}
    limit 100`.execute(tx);
  let linked = 0;
  for (const n of notes.rows) if ((await linkMeetingForNode(tx, actor, n.id)) === eventId) linked++;
  return linked;
}
