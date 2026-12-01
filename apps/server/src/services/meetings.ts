import { alignMarks, matchVoice, updateVoiceprint } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, type Tx } from '../db/db.js';
import { attributeLabel, loadVoiceprints } from '../pipeline/speakers.js';
import { ingest } from './ingest.js';

/**
 * Meetings (design doc §16h): a meeting note is a `note` node without a file; its recording is an
 * audio node (`transcript_of` → note) whose props carry the recording start; ink strokes and typed
 * paragraphs are `note_mark` rows timed in seconds since that start.
 */

export async function createMeeting(ctx: AppContext, actor: Actor, input: { title: string; eventId?: string }): Promise<{ noteId: string } | undefined> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    if (input.eventId) {
      const ev = await tx.selectFrom('node').select('id').where('id', '=', input.eventId).where('type', '=', 'event').where('deleted_at', 'is', null).executeTakeFirst();
      if (!ev) return undefined;
    }
    const noteId = newId();
    await tx
      .insertInto('node')
      .values({ id: noteId, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId || null, type: 'note', title: input.title, source: 'meeting', status: 'ready', occurred_at: new Date(), props: json({ meetingNote: true, titleSource: 'user' }) })
      .execute();
    if (input.eventId) {
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: noteId, dst: input.eventId, kind: 'notes_of', origin: 'user', confidence: 1, review: 'confirmed', evidence: json([{ reason: 'Von dir verknüpft' }]) })
        .execute();
    }
    return { noteId };
  });
}

async function meetingNote(tx: Tx, noteId: string) {
  return tx.selectFrom('node').select(['id', 'title', 'props', 'created_at', 'occurred_at']).where('id', '=', noteId).where('type', '=', 'note').where('deleted_at', 'is', null).executeTakeFirst();
}

/** Stores the recording (immutable original) and starts the pipeline: ASR → diarize → speakers. */
export async function addRecording(
  ctx: AppContext,
  actor: Actor,
  noteId: string,
  input: { bytes: Uint8Array; filename: string; mime?: string; startedAt: string },
): Promise<{ nodeId: string; duplicate: boolean } | undefined> {
  const note = await withTenant(ctx.db, actor.tenantId, (tx) => meetingNote(tx, noteId));
  if (!note) return undefined;
  const meeting = { noteId, startedAt: input.startedAt };
  const r = await ingest(ctx, actor, {
    bytes: input.bytes,
    filename: input.filename,
    ...(input.mime ? { mime: input.mime } : {}),
    source: 'meeting',
    title: note.title ?? input.filename,
    props: { meeting },
    link: { nodeId: noteId, kind: 'transcript_of' },
  });
  if (r.duplicate) {
    // The same audio again: attach it to this note as well and re-run (cached steps are reused).
    await withTenant(ctx.db, actor.tenantId, async (tx) => {
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: r.nodeId, dst: noteId, kind: 'transcript_of', origin: 'user', confidence: 1, review: 'confirmed', evidence: json([]) })
        .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
        .execute();
      await tx.updateTable('node').set({ props: sql`props || ${json({ meeting })}::jsonb` }).where('id', '=', r.nodeId).where(sql<boolean>`not (props ? 'meeting')`).execute();
      await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: r.nodeId });
    });
  }
  return r;
}

export interface MarkInput {
  id?: string;
  kind: 'stroke' | 'text';
  t: number;
  page?: number;
  payload: Record<string, unknown>;
}

/** Batched marks; client ids make a retried batch harmless. Typed text makes the note searchable. */
export async function addMarks(ctx: AppContext, actor: Actor, noteId: string, marks: MarkInput[]): Promise<{ stored: number } | undefined> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    if (!(await meetingNote(tx, noteId))) return undefined;
    if (marks.length === 0) return { stored: 0 };
    const r = await tx
      .insertInto('note_mark')
      .values(marks.map((m) => ({ id: m.id ?? newId(), tenant_id: actor.tenantId, note_id: noteId, kind: m.kind, t: m.t, page: m.page ?? 1, payload: json(m.payload) })))
      .onConflict((oc) => oc.column('id').doNothing())
      .execute();
    if (marks.some((m) => m.kind === 'text')) await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: noteId });
    return { stored: r.reduce((s, x) => s + Number(x.numInsertedOrUpdatedRows ?? 0), 0) };
  });
}

/** The eraser: the user removes their own marks. */
export async function deleteMarks(ctx: AppContext, actor: Actor, noteId: string, ids: string[]): Promise<number> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const r = await tx.deleteFrom('note_mark').where('note_id', '=', noteId).where('id', 'in', ids).returning('kind').execute();
    if (r.some((m) => m.kind === 'text')) await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: noteId });
    return r.length;
  });
}

/** The typed paragraphs of a meeting note, in time order — its searchable text. */
export async function meetingNoteText(tx: Tx, noteId: string): Promise<string> {
  const rows = await tx.selectFrom('note_mark').select('payload').where('note_id', '=', noteId).where('kind', '=', 'text').orderBy('t').orderBy('created_at').execute();
  return rows.map((r) => String((r.payload as { text?: string }).text ?? '')).filter(Boolean).join('\n\n');
}

async function names(tx: Tx, ids: string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map();
  const rows = await tx.selectFrom('node').select(['id', 'title']).where('id', 'in', [...new Set(ids)]).execute();
  return new Map(rows.map((r) => [r.id, r.title ?? '']));
}

type QuestionRow = { id: string; recording_id: string; speaker_label: string; snippet_start: number; snippet_end: number; candidates: Array<{ personId: string; score: number }>; seconds: number; created_at: Date; status: string };

async function shapeQuestions(tx: Tx, rows: QuestionRow[]) {
  const recNotes = rows.length
    ? await tx.selectFrom('edge').innerJoin('node as n', 'n.id', 'edge.dst').select(['edge.src', 'n.id', 'n.title']).where('edge.kind', '=', 'transcript_of').where('edge.src', 'in', rows.map((r) => r.recording_id)).execute()
    : [];
  const noteOf = new Map(recNotes.map((r) => [r.src, { id: r.id, title: r.title }]));
  const nm = await names(tx, rows.flatMap((r) => r.candidates.map((c) => c.personId)));
  return rows.map((r) => ({
    id: r.id,
    recordingId: r.recording_id,
    note: noteOf.get(r.recording_id) ?? null,
    label: r.speaker_label,
    snippet: { start: r.snippet_start, end: r.snippet_end },
    seconds: r.seconds,
    candidates: r.candidates.filter((c) => nm.has(c.personId)).map((c) => ({ ...c, name: nm.get(c.personId)! })),
    status: r.status,
    createdAt: r.created_at,
  }));
}

const QUESTION_COLS = ['id', 'recording_id', 'speaker_label', 'snippet_start', 'snippet_end', 'candidates', 'seconds', 'created_at', 'status'] as const;

export async function listQuestions(ctx: AppContext, actor: Actor, recordingId?: string) {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    let q = tx
      .selectFrom('speaker_question')
      .innerJoin('node as rec', 'rec.id', 'speaker_question.recording_id')
      .select(QUESTION_COLS.map((c) => `speaker_question.${c}` as const))
      .where('speaker_question.status', '=', 'open')
      .where('rec.deleted_at', 'is', null);
    if (recordingId) q = q.where('speaker_question.recording_id', '=', recordingId);
    return shapeQuestions(tx, (await q.orderBy('speaker_question.created_at', 'desc').limit(100).execute()) as QuestionRow[]);
  });
}

export async function getMeeting(ctx: AppContext, actor: Actor, noteId: string) {
  const data = await withTenant(ctx.db, actor.tenantId, async (tx) => {
    const note = await meetingNote(tx, noteId);
    if (!note) return undefined;
    const event = await tx
      .selectFrom('edge')
      .innerJoin('node as e', 'e.id', 'edge.dst')
      .select(['e.id', 'e.title', 'e.occurred_at'])
      .where('edge.src', '=', noteId)
      .where('edge.kind', '=', 'notes_of')
      .where('edge.review', '<>', 'rejected')
      .where('e.deleted_at', 'is', null)
      .executeTakeFirst();
    const recording = await tx
      .selectFrom('edge')
      .innerJoin('node as r', 'r.id', 'edge.src')
      .select(['r.id', 'r.status', 'r.mime', 'r.error', 'r.props', 'r.created_at'])
      .where('edge.dst', '=', noteId)
      .where('edge.kind', '=', 'transcript_of')
      .where('r.deleted_at', 'is', null)
      .orderBy('r.created_at', 'desc')
      .executeTakeFirst();
    const utterances = recording
      ? await tx
          .selectFrom('utterance as u')
          .leftJoin('node as p', (j) => j.onRef('p.id', '=', 'u.person_id').on('p.deleted_at', 'is', null))
          .select(['u.id', 'u.start_s', 'u.end_s', 'u.text', 'u.speaker_label', 'u.person_id', 'p.title as person_name', 'u.review', 'u.origin', 'u.confidence'])
          .where('u.recording_id', '=', recording.id)
          .orderBy('u.ord')
          .execute()
      : [];
    const marks = await tx.selectFrom('note_mark').select(['id', 'kind', 't', 'page', 'payload']).where('note_id', '=', noteId).orderBy('t').orderBy('created_at').execute();
    return { note, event, recording, utterances, marks };
  });
  if (!data) return undefined;
  const { note, event, recording, utterances, marks } = data;
  const aligned = alignMarks(marks.map((m) => ({ id: m.id, t: m.t })), utterances.map((u) => ({ start: u.start_s, end: u.end_s })));
  return {
    note: { id: note.id, title: note.title, createdAt: note.created_at },
    event: event ? { id: event.id, title: event.title, occurredAt: event.occurred_at } : null,
    recording: recording
      ? { id: recording.id, status: recording.status, mime: recording.mime, error: recording.error, startedAt: (recording.props as { meeting?: { startedAt?: string } }).meeting?.startedAt ?? null }
      : null,
    utterances: utterances.map((u) => ({
      id: u.id,
      start: u.start_s,
      end: u.end_s,
      text: u.text,
      label: u.speaker_label,
      personId: u.person_name !== null ? u.person_id : null,
      personName: u.person_name,
      review: u.review,
      origin: u.origin,
      confidence: u.confidence,
    })),
    marks: marks.map((m) => {
      const i = aligned.get(m.id);
      return { id: m.id, kind: m.kind, t: m.t, page: m.page, payload: m.payload, utteranceId: i === undefined ? null : utterances[i]!.id };
    }),
    questions: recording ? await listQuestions(ctx, actor, recording.id) : [],
  };
}

async function noteOfRecording(tx: Tx, recordingId: string): Promise<string | undefined> {
  return (await tx.selectFrom('edge').select('dst').where('src', '=', recordingId).where('kind', '=', 'transcript_of').executeTakeFirst())?.dst;
}

async function confirmParticipant(tx: Tx, actor: Actor, noteId: string | undefined, personId: string): Promise<void> {
  if (!noteId) return;
  await tx
    .insertInto('edge')
    .values({ id: newId(), tenant_id: actor.tenantId, src: noteId, dst: personId, kind: 'participant', origin: 'user', confidence: 1, review: 'confirmed', evidence: json([{ reason: 'Stimme von dir bestätigt' }]) })
    .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doUpdateSet({ origin: 'user', confidence: 1, review: 'confirmed', updated_at: new Date() }))
    .execute();
}

async function personExists(tx: Tx, id: string): Promise<boolean> {
  return !!(await tx.selectFrom('node').select('id').where('id', '=', id).where('type', '=', 'person').where('deleted_at', 'is', null).executeTakeFirst());
}

export type Answer = { personId: string } | { newPerson: { name: string } } | { skip: true };

/**
 * The user says who a voice is. That person gets the label's utterances (confirmed), a confirmed
 * participant edge and — only from such answers (invariant 14) — a better voiceprint; other open
 * questions are then matched again and resolve on their own when now confident.
 */
export async function answerQuestion(ctx: AppContext, actor: Actor, id: string, answer: Answer): Promise<{ ok: true; personId?: string; autoResolved: string[] } | 'not_found' | 'bad_person'> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const q = await tx.selectFrom('speaker_question').selectAll().where('id', '=', id).where('status', '=', 'open').forUpdate().executeTakeFirst();
    if (!q) return 'not_found';
    if ('skip' in answer) {
      await tx.updateTable('speaker_question').set({ status: 'skipped', answered_at: new Date() }).where('id', '=', id).execute();
      return { ok: true, autoResolved: [] };
    }
    let personId: string;
    if ('personId' in answer) {
      if (!(await personExists(tx, answer.personId))) return 'bad_person';
      personId = answer.personId;
    } else {
      personId = newId();
      await tx
        .insertInto('node')
        .values({ id: personId, tenant_id: actor.tenantId, space_id: actor.spaceId, owner_id: actor.userId || null, type: 'person', title: answer.newPerson.name, source: 'meeting', status: 'ready', props: json({ titleSource: 'user' }) })
        .execute();
    }
    // Per-utterance corrections the user made stay as they are.
    await tx
      .updateTable('utterance')
      .set({ person_id: personId, origin: 'user', review: 'confirmed', confidence: 1, updated_at: new Date() })
      .where('recording_id', '=', q.recording_id)
      .where('speaker_label', '=', q.speaker_label)
      .where((eb) => eb.or([eb('origin', '=', 'model'), eb('review', '<>', 'confirmed')]))
      .execute();
    await confirmParticipant(tx, actor, await noteOfRecording(tx, q.recording_id), personId);
    if (q.embedding?.length) {
      const vp = await tx.selectFrom('voiceprint').selectAll().where('person_id', '=', personId).executeTakeFirst();
      const weight = Math.max(1, q.seconds);
      const embedding = updateVoiceprint(vp?.embedding ?? null, vp ? Math.max(1, vp.seconds) : 0, q.embedding, weight);
      await tx
        .insertInto('voiceprint')
        .values({ person_id: personId, tenant_id: actor.tenantId, embedding, samples: 1, seconds: q.seconds })
        .onConflict((oc) => oc.column('person_id').doUpdateSet({ embedding, samples: sql`voiceprint.samples + 1`, seconds: sql`voiceprint.seconds + ${q.seconds}`, updated_at: new Date() }))
        .execute();
    }
    await tx.updateTable('speaker_question').set({ status: 'answered', answer_person_id: personId, answered_by: 'user', answered_at: new Date() }).where('id', '=', id).execute();

    const autoResolved = await rematchOpenQuestions(tx, actor);
    for (const rec of new Set([q.recording_id, ...autoResolved.map((a) => a.recordingId)])) {
      // Re-chunk the transcript with the speaker names (cached ASR/diarization are reused).
      await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: rec });
    }
    return { ok: true, personId, autoResolved: autoResolved.map((a) => a.id) };
  });
}

/** Open questions against the current voiceprints: confident ones resolve (unreviewed), others get fresh candidates. */
async function rematchOpenQuestions(tx: Tx, actor: Actor): Promise<Array<{ id: string; recordingId: string }>> {
  const prints = await loadVoiceprints(tx);
  const open = await tx.selectFrom('speaker_question').select(['id', 'recording_id', 'speaker_label', 'embedding']).where('status', '=', 'open').where('embedding', 'is not', null).execute();
  const resolved: Array<{ id: string; recordingId: string }> = [];
  for (const q of open) {
    const m = matchVoice(q.embedding!, prints);
    if (m.decision === 'match' && m.personId) {
      await attributeLabel(tx, actor, q.recording_id, await noteOfRecording(tx, q.recording_id), q.speaker_label, m.personId, m.score);
      await tx.updateTable('speaker_question').set({ status: 'answered', answer_person_id: m.personId, answered_by: 'auto', answered_at: new Date(), candidates: json(m.candidates) }).where('id', '=', q.id).execute();
      resolved.push({ id: q.id, recordingId: q.recording_id });
    } else {
      await tx.updateTable('speaker_question').set({ candidates: json(m.candidates) }).where('id', '=', q.id).execute();
    }
  }
  return resolved;
}

/** The user names (or clears) the speaker of one utterance; pipeline re-runs never overwrite it. */
export async function correctUtterance(ctx: AppContext, actor: Actor, id: string, personId: string | null): Promise<'ok' | 'not_found' | 'bad_person'> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const u = await tx.selectFrom('utterance').select(['id', 'recording_id']).where('id', '=', id).executeTakeFirst();
    if (!u) return 'not_found';
    if (personId && !(await personExists(tx, personId))) return 'bad_person';
    await tx.updateTable('utterance').set({ person_id: personId, origin: 'user', review: 'confirmed', confidence: 1, updated_at: new Date() }).where('id', '=', id).execute();
    if (personId) await confirmParticipant(tx, actor, await noteOfRecording(tx, u.recording_id), personId);
    await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: u.recording_id });
    return 'ok';
  });
}

/** What a person said, across meetings (rejected attributions excluded). */
export async function personStatements(ctx: AppContext, actor: Actor, personId: string, limit = 200) {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const rows = await sql<{ id: string; start_s: number; end_s: number; text: string; review: string; recording_id: string; recorded_at: Date; note_id: string | null; note_title: string | null }>`
      select u.id, u.start_s, u.end_s, u.text, u.review, u.recording_id, r.created_at as recorded_at, n.id as note_id, n.title as note_title
      from utterance u
      join node r on r.id = u.recording_id and r.deleted_at is null
      left join edge e on e.src = r.id and e.kind = 'transcript_of'
      left join node n on n.id = e.dst
      where u.person_id = ${personId} and u.review <> 'rejected'
      order by r.created_at desc, u.start_s
      limit ${limit}`.execute(tx);
    return rows.rows.map((r) => ({
      id: r.id,
      text: r.text,
      start: r.start_s,
      end: r.end_s,
      review: r.review,
      recordingId: r.recording_id,
      recordedAt: r.recorded_at,
      note: r.note_id ? { id: r.note_id, title: r.note_title } : null,
    }));
  });
}

export async function deleteVoiceprint(ctx: AppContext, actor: Actor, personId: string): Promise<boolean> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => Number((await tx.deleteFrom('voiceprint').where('person_id', '=', personId).executeTakeFirst()).numDeletedRows) > 0);
}

export async function meetingSettings(ctx: AppContext, actor: Actor) {
  const t = await ctx.db.selectFrom('tenant').select('settings').where('id', '=', actor.tenantId).executeTakeFirstOrThrow();
  const on = (t.settings as { meetings?: { speakerRecognition?: boolean } }).meetings?.speakerRecognition !== false;
  const voiceprints = await withTenant(ctx.db, actor.tenantId, async (tx) => Number((await tx.selectFrom('voiceprint').select((eb) => eb.fn.countAll().as('n')).executeTakeFirstOrThrow()).n));
  return { speakerRecognition: on, diarizationConfigured: ctx.router.available('diarize'), voiceprints };
}

/**
 * Switching speaker recognition off deletes every stored voice (voiceprints, the per-label
 * embeddings of questions and diarizations); utterances and names already attributed stay.
 */
export async function setSpeakerRecognition(ctx: AppContext, actor: Actor, on: boolean): Promise<void> {
  await ctx.db
    .updateTable('tenant')
    .set({ settings: sql`jsonb_set(settings, '{meetings}', coalesce(settings->'meetings', '{}'::jsonb) || jsonb_build_object('speakerRecognition', ${on}::boolean))` })
    .where('id', '=', actor.tenantId)
    .execute();
  if (on) return;
  await withTenant(ctx.db, actor.tenantId, async (tx) => {
    await tx.deleteFrom('voiceprint').execute();
    await tx.updateTable('speaker_question').set({ embedding: null }).where('embedding', 'is not', null).execute();
    await tx.updateTable('extraction').set({ output: sql`output - 'embeddings'` }).where('step', '=', 'diarize').execute();
  });
}
