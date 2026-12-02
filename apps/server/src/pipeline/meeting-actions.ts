import { createHash } from 'node:crypto';
import {
  ACTION_ITEMS_PROMPT_VERSION,
  actionKey,
  buildActionItemsPrompt,
  DEFAULT_TIMEZONE,
  DEFAULT_TOPICS,
  dedupeActionItems,
  heuristicActionItems,
  localDay,
  matchHints,
  parseActionItems,
  parseDuePhrase,
  resolveAssignee,
  sameAction,
  type TranscriptActionItem,
  type TranscriptLine,
} from '@zettra/core';
import { sql } from 'kysely';
import type { ModelCallReport, PrivacyPolicy } from '../ai/model-router.js';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, asSystem, type Tx } from '../db/db.js';
import { can } from '../services/groups.js';

export const MEETING_ACTIONS_VERSION = ACTION_ITEMS_PROMPT_VERSION;

const hash = (...parts: string[]) => createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);

/** The people an assignee name can mean (shortcut: the 2000 most recent; upgrade to a name query if tenants grow past that). */
export async function peopleFor(tx: Tx, meetingId: string): Promise<Array<{ id: string; name: string }>> {
  const rows = await sql<{ id: string; title: string }>`
    select n.id, n.title from node n
    left join edge e on e.src = ${meetingId} and e.dst = n.id and e.kind = 'participant' and e.review <> 'rejected'
    where n.type = 'person' and n.deleted_at is null and n.title is not null
    order by (e.id is not null) desc, n.updated_at desc
    limit 2000`.execute(tx);
  return rows.rows.map((r) => ({ id: r.id, name: r.title }));
}

/** Participants win a tie ("Anna" = the Anna who was in the meeting). */
export function resolveIn(name: string, people: Array<{ id: string; name: string }>, participants: Set<string>): string | undefined {
  return resolveAssignee(name, people.filter((p) => participants.has(p.id))) ?? resolveAssignee(name, people);
}

/** What the Prüfen queue counts of action items — the same definition for its list and the badge. */
export const reviewActionWhere = sql<boolean>`a.review = 'unreviewed' and exists (select 1 from node m where m.id = a.meeting_id and m.deleted_at is null)`;

/**
 * Open suggestions (one meeting's, or all of them for the Prüfen queue). A self-commitment's
 * assignee and the speaker's name follow the speaker assignment, so later answers fill them in.
 */
export async function actionSuggestions(tx: Tx, opts: { meetingId?: string; limit?: number }) {
  const rows = await sql<{
    id: string; title: string; due: string | null; due_phrase: string | null; at: number; utterance_id: string | null; speaker: string | null; quote: string;
    origin: string; confidence: number; assignee_id: string | null; assignee: string | null; assignee_name: string | null; meeting_id: string; meeting_title: string | null;
  }>`
    select a.id, a.title, a.due::text as due, a.due_phrase, a.at, a.utterance_id, coalesce(sp.title, a.speaker) as speaker, a.quote, a.origin, a.confidence,
           p.id as assignee_id, p.title as assignee, a.assignee_name, a.meeting_id, m.title as meeting_title
    from action_item a
    join node m on m.id = a.meeting_id
    left join utterance u on u.id = a.utterance_id
    left join node sp on sp.id = u.person_id and sp.deleted_at is null
    left join node p on p.id = coalesce(a.assignee_id, case when a.assignee_self then u.person_id end) and p.deleted_at is null
    where ${reviewActionWhere} and ${opts.meetingId ? sql<boolean>`a.meeting_id = ${opts.meetingId}` : sql<boolean>`true`}
    order by ${opts.meetingId ? sql`a.at` : sql`a.confidence asc, a.created_at desc`}
    limit ${opts.limit ?? 500}`.execute(tx);
  return rows.rows.map((r) => ({
    id: r.id,
    title: r.title,
    due: r.due,
    duePhrase: r.due_phrase,
    at: r.at,
    utteranceId: r.utterance_id,
    speaker: r.speaker,
    quote: r.quote,
    origin: r.origin,
    confidence: r.confidence,
    assigneeId: r.assignee_id,
    assigneeName: r.assignee ?? r.assignee_name,
    meetingId: r.meeting_id,
    meetingTitle: r.meeting_title,
  }));
}

/** The zone a person counts days in: theirs, else the tenant's (Europe/Berlin by default). */
export async function timezoneOf(tx: Tx, actor: Actor): Promise<string> {
  const r = await sql<{ tz: string }>`
    select coalesce((select u.timezone from app_user u where u.id = ${actor.userId || null}::uuid), t.timezone) as tz
    from tenant t where t.id = ${actor.tenantId}`.execute(tx);
  return r.rows[0]?.tz ?? DEFAULT_TIMEZONE;
}

/**
 * Action items from a meeting recording (pipeline step `meeting_actions`). Keyed by (node, step,
 * version, input hash) — the hash covers the transcript and the model — so a re-run reuses the
 * output (invariant 7). Items are unreviewed suggestions with provenance (model run, extraction,
 * the utterance they quote); known items in any state, rejected ones included, are never created
 * again (invariants 2, 4, 5). Without a usable model a heuristic suggests the obvious ones.
 */
export async function meetingActionsStep(
  ctx: AppContext,
  actor: Actor,
  recording: { id: string; noteId: string; startedAt?: string | undefined },
  logRun: (r: ModelCallReport, id: string) => Promise<void>,
  force: boolean,
): Promise<{ note: string; reused: boolean }> {
  const { tenantId } = actor;
  const data = await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    const note = await tx.selectFrom('node').select(['occurred_at', 'created_at']).where('id', '=', recording.noteId).where('deleted_at', 'is', null).executeTakeFirst();
    const rows = await sql<{ id: string; start_s: number; text: string; label: string | null; name: string | null }>`
      select u.id, u.start_s, u.text, u.speaker_label as label, p.title as name
      from utterance u left join node p on p.id = u.person_id and p.deleted_at is null
      where u.recording_id = ${recording.id} order by u.ord`.execute(tx);
    return { note, rows: rows.rows, tz: await timezoneOf(tx, actor) };
  });
  if (!data.note || data.rows.length === 0) return { note: 'no transcript', reused: false };
  const labels = [...new Set(data.rows.map((r) => r.label).filter(Boolean))];
  const lines: TranscriptLine[] = data.rows.map((r) => ({
    id: r.id,
    start: r.start_s,
    text: r.text,
    speaker: r.name ?? (r.label ? `Sprecher ${labels.indexOf(r.label) + 1}` : null),
  }));
  const text = lines.map((l) => `${l.speaker ?? ''}: ${l.text}`).join('\n');

  // Privacy before routing (invariant 8): local-only topics never reach a cloud model, nor does
  // anything of a person whose group may not use cloud models (feature `cloud_ai`).
  const sensitive = matchHints(text, DEFAULT_TOPICS).some((m) => ctx.config.LOCAL_ONLY_TOPICS.includes(m.key));
  const policy: PrivacyPolicy = sensitive || !(await can(ctx, actor, 'cloud_ai')) ? 'local_only' : ctx.platform.policyFor(tenantId);
  const useLlm = ctx.router.llmAvailable(policy);
  const llmHash = hash(text, ctx.router.describeLlm().model ?? '');
  const heurHash = hash(text, 'heuristic');

  type Out = { items: TranscriptActionItem[]; modelRunId: string | null };
  const find = (h: string) =>
    withTenant(ctx.db, asSystem(tenantId), (tx) =>
      tx.selectFrom('extraction').select(['id', 'output', 'model']).where('node_id', '=', recording.id).where('step', '=', 'meeting_actions').where('step_version', '=', MEETING_ACTIONS_VERSION).where('input_hash', '=', h).where('status', '=', 'succeeded').executeTakeFirst(),
    );
  let cached = force ? undefined : await find(useLlm ? llmHash : heurHash);
  let reused = !!cached;
  let origin: 'model' | 'heuristic' = cached ? (cached.model === 'heuristic' ? 'heuristic' : 'model') : useLlm ? 'model' : 'heuristic';
  let out: Out | undefined = cached?.output as Out | undefined;
  let extractionId = cached?.id;
  let llmError: string | undefined;
  if (!out) {
    if (useLlm) {
      const runId = newId();
      try {
        const raw = await ctx.router.chatJson(buildActionItemsPrompt(lines), {
          purpose: 'meeting_actions',
          policy,
          promptVersion: ACTION_ITEMS_PROMPT_VERSION,
          report: (r) => logRun(r, runId),
          tenantId,
        });
        out = { items: parseActionItems(raw, lines), modelRunId: runId };
      } catch (err) {
        // Invalid or missing model output is never partially written; the heuristic steps in and
        // the model is asked again on the next run (its hash has no cached result).
        llmError = (err as Error).message.slice(0, 300);
        origin = 'heuristic';
        const prev = force ? undefined : await find(heurHash);
        if (prev) (out = prev.output as Out), (extractionId = prev.id), (reused = true);
      }
    }
    if (!out) {
      out = { items: heuristicActionItems(lines), modelRunId: null };
      origin = 'heuristic';
    }
    if (!extractionId) {
      const h = origin === 'model' ? llmHash : heurHash;
      extractionId = await withTenant(ctx.db, asSystem(tenantId), async (tx) =>
        (
          await tx
            .insertInto('extraction')
            .values({ id: newId(), tenant_id: tenantId, node_id: recording.id, step: 'meeting_actions', step_version: MEETING_ACTIONS_VERSION, input_hash: h, model: origin === 'model' ? (ctx.router.describeLlm().model ?? null) : 'heuristic', status: 'succeeded', error: llmError ?? null, output: json(out), finished_at: new Date() })
            .onConflict((oc) => oc.columns(['node_id', 'step', 'step_version', 'input_hash']).doUpdateSet({ output: json(out), error: llmError ?? null, finished_at: new Date() }))
            .returning('id')
            .executeTakeFirstOrThrow()
        ).id,
      );
    }
  }

  const started = recording.startedAt ? new Date(recording.startedAt) : undefined;
  const ref = localDay(started && !Number.isNaN(started.getTime()) ? started : (data.note.occurred_at ?? data.note.created_at), data.tz);
  const byId = new Map(lines.map((l) => [l.id, l]));
  const added = await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    const known = await tx.selectFrom('action_item').select(['id', 'title', 'at', 'review']).where('meeting_id', '=', recording.noteId).execute();
    // Keep a machine item only while the latest run still sees it; decided items always stay.
    const stale = known.filter((k) => k.review === 'unreviewed' && !out!.items.some((c) => sameAction(c, k))).map((k) => k.id);
    if (stale.length) await tx.deleteFrom('action_item').where('id', 'in', stale).execute();
    const decided = known.filter((k) => !stale.includes(k.id));
    const fresh = dedupeActionItems(out!.items, decided.map((k) => ({ title: k.title, at: k.at })));
    if (!fresh.length) return 0;
    const people = await peopleFor(tx, recording.noteId);
    const participants = new Set((await tx.selectFrom('edge').select('dst').where('src', '=', recording.noteId).where('kind', '=', 'participant').where('review', '<>', 'rejected').execute()).map((e) => e.dst));
    let n = 0;
    for (const it of fresh) {
      const line = byId.get(it.utteranceId);
      const assigneeId = it.assignee ? resolveIn(it.assignee, people, participants) : undefined;
      const due = it.duePhrase ? parseDuePhrase(it.duePhrase, ref) : undefined;
      const r = await tx
        .insertInto('action_item')
        .values({
          id: newId(),
          tenant_id: tenantId,
          meeting_id: recording.noteId,
          recording_id: recording.id,
          utterance_id: it.utteranceId,
          at: it.at,
          speaker: line?.speaker ?? null,
          quote: (line?.text ?? it.title).slice(0, 1000),
          key: actionKey(it.title),
          title: it.title.slice(0, 300),
          assignee_id: assigneeId ?? null,
          assignee_name: it.assignee ?? null,
          assignee_self: it.assigneeIsSpeaker,
          due: due ?? null,
          due_phrase: it.duePhrase ?? null,
          origin,
          review: 'unreviewed',
          confidence: it.confidence,
          extraction_id: extractionId ?? null,
          model_run_id: origin === 'model' ? out!.modelRunId : null,
        })
        .onConflict((oc) => oc.columns(['meeting_id', 'key']).doNothing())
        .execute();
      n += Number(r[0]?.numInsertedOrUpdatedRows ?? 0);
    }
    return n;
  });
  return { note: `${origin}: ${out.items.length} found, ${added} new${llmError ? ` (llm failed: ${llmError})` : ''}`, reused };
}
