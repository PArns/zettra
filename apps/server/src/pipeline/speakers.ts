import { createHash } from 'node:crypto';
import { assignSpeakers, matchVoice, pickSnippet, type PageText, type Voiceprint } from '@zettra/core';
import { sql } from 'kysely';
import type { Diarization, ModelCallReporter } from '../ai/model-router.js';
import type { Actor, AppContext } from '../context.js';
import { json, newId, withTenant, type Tx } from '../db/db.js';

export const DIARIZE_VERSION = 'diarize-v1';

/** Props of an audio node that is the recording of a meeting note. */
export interface MeetingRecordingProps {
  meeting?: { noteId: string; startedAt?: string };
}

/** Per-tenant switch (tenant.settings.meetings.speakerRecognition); on unless the user turned it off. */
export async function speakerRecognitionOn(ctx: AppContext, tenantId: string): Promise<boolean> {
  const t = await ctx.db.selectFrom('tenant').select('settings').where('id', '=', tenantId).executeTakeFirst();
  return (t?.settings as { meetings?: { speakerRecognition?: boolean } } | undefined)?.meetings?.speakerRecognition !== false;
}

export async function loadVoiceprints(tx: Tx): Promise<Voiceprint[]> {
  const rows = await tx
    .selectFrom('voiceprint')
    .innerJoin('node', 'node.id', 'voiceprint.person_id')
    .select(['voiceprint.person_id', 'voiceprint.embedding', 'voiceprint.samples'])
    .where('node.deleted_at', 'is', null)
    .execute();
  return rows.map((r) => ({ personId: r.person_id, embedding: r.embedding, samples: r.samples }));
}

/** Machine attribution of one diarization label to a person: utterances + participant edge, all unreviewed. */
export async function attributeLabel(tx: Tx, actor: Actor, recordingId: string, noteId: string | undefined, label: string, personId: string, score: number): Promise<void> {
  await tx
    .updateTable('utterance')
    .set({ person_id: personId, confidence: score, review: 'unreviewed', updated_at: new Date() })
    .where('recording_id', '=', recordingId)
    .where('speaker_label', '=', label)
    .where('origin', '=', 'model')
    .where('review', '=', 'unreviewed')
    .execute();
  if (noteId) {
    await tx
      .insertInto('edge')
      .values({ id: newId(), tenant_id: actor.tenantId, src: noteId, dst: personId, kind: 'participant', origin: 'model', confidence: score, review: 'unreviewed', evidence: json([{ reason: 'voice match', recordingId, label, score }]) })
      .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
      .execute();
  }
}

function hash(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);
}

/**
 * Meeting recordings: ASR segments → utterances, diarization labels → people. Idempotent: the
 * diarization is cached as an extraction (node, step, version, input hash); existing utterances are
 * kept, labels that already have a person or a question are left alone, and user decisions are
 * never touched (invariant 5). Returns the transcript with speaker names, for chunks and search.
 */
export async function speakerStep(
  ctx: AppContext,
  actor: Actor,
  node: { id: string; blob_sha256: string; original_name: string | null; props: MeetingRecordingProps },
  asr: { extractionId: string | null; segments: Array<{ start: number; end: number; text: string }> },
  report: ModelCallReporter,
  force: boolean,
): Promise<{ pages: PageText[]; note: string }> {
  const noteId = node.props.meeting?.noteId;
  const recognition = (await speakerRecognitionOn(ctx, actor.tenantId)) && ctx.router.available('diarize');

  // ---- diarization (cached per audio + model) ----------------------------------------------
  let diar: Diarization | undefined;
  if (recognition && asr.segments.length > 0) {
    const inputHash = hash(node.blob_sha256, ctx.router.describe('diarize').model ?? '');
    const cached = force
      ? undefined
      : await withTenant(ctx.db, actor.tenantId, (tx) =>
          tx.selectFrom('extraction').select(['id', 'output']).where('node_id', '=', node.id).where('step', '=', 'diarize').where('step_version', '=', DIARIZE_VERSION).where('input_hash', '=', inputHash).where('status', '=', 'succeeded').executeTakeFirst(),
        );
    // Embeddings are stripped when speaker recognition is switched off — then diarize again.
    if (cached?.output?.embeddings) {
      diar = cached.output as Diarization;
    } else {
      const bytes = new Uint8Array(await ctx.blobs.get(node.blob_sha256));
      diar = await ctx.router.diarize(bytes, node.original_name ?? 'audio', { purpose: 'diarize', report });
      await withTenant(ctx.db, actor.tenantId, (tx) =>
        tx
          .insertInto('extraction')
          .values({ id: newId(), tenant_id: actor.tenantId, node_id: node.id, step: 'diarize', step_version: DIARIZE_VERSION, input_hash: inputHash, model: ctx.router.describe('diarize').model ?? null, status: 'succeeded', output: json(diar), finished_at: new Date() })
          .onConflict((oc) => oc.columns(['node_id', 'step', 'step_version', 'input_hash']).doUpdateSet({ output: json(diar), finished_at: new Date() }))
          .execute(),
      );
    }
  }

  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    // ---- utterances -------------------------------------------------------------------------
    const existing = await tx.selectFrom('utterance').selectAll().where('recording_id', '=', node.id).orderBy('ord').execute();
    const stale = existing.length > 0 && existing[0]!.extraction_id !== asr.extractionId;
    const labelled = diar ? assignSpeakers(asr.segments, diar.segments) : asr.segments.map((s) => ({ ...s, speaker: null }));
    if (existing.length === 0 || stale) {
      // A new transcript (e.g. a better ASR model): carry user decisions over by time overlap.
      const decided = existing.filter((u) => u.origin === 'user' || u.review === 'confirmed');
      await tx.deleteFrom('utterance').where('recording_id', '=', node.id).execute();
      const rows = labelled.map((s, ord) => {
        let best: (typeof decided)[number] | undefined;
        let bestO = 0;
        for (const d of decided) {
          const o = Math.min(s.end, d.end_s) - Math.max(s.start, d.start_s);
          if (o > bestO) (best = d), (bestO = o);
        }
        return {
          id: newId(),
          tenant_id: actor.tenantId,
          recording_id: node.id,
          ord,
          start_s: s.start,
          end_s: s.end,
          text: s.text,
          speaker_label: s.speaker,
          person_id: best?.person_id ?? null,
          origin: best ? best.origin : 'model',
          review: best ? best.review : 'unreviewed',
          confidence: best ? best.confidence : 0,
          extraction_id: asr.extractionId,
        };
      });
      for (let i = 0; i < rows.length; i += 500) await tx.insertInto('utterance').values(rows.slice(i, i + 500)).execute();
    }

    // ---- match voices, or ask ---------------------------------------------------------------
    let matched = 0;
    let asked = 0;
    if (diar) {
      const prints = await loadVoiceprints(tx);
      const utts = await tx.selectFrom('utterance').select(['speaker_label', 'person_id', 'start_s', 'end_s']).where('recording_id', '=', node.id).execute();
      const questioned = new Set((await tx.selectFrom('speaker_question').select('speaker_label').where('recording_id', '=', node.id).execute()).map((q) => q.speaker_label));
      for (const [label, embedding] of Object.entries(diar.embeddings)) {
        const own = utts.filter((u) => u.speaker_label === label);
        if (own.length === 0 || questioned.has(label) || own.some((u) => u.person_id)) continue;
        const m = matchVoice(embedding, prints);
        if (m.decision === 'match' && m.personId) {
          await attributeLabel(tx, actor, node.id, noteId, label, m.personId, m.score);
          matched++;
          continue;
        }
        const snippet = pickSnippet(own.map((u) => ({ start: u.start_s, end: u.end_s, speaker: u.speaker_label })), label)!;
        await tx
          .insertInto('speaker_question')
          .values({
            id: newId(),
            tenant_id: actor.tenantId,
            recording_id: node.id,
            speaker_label: label,
            snippet_start: snippet.start,
            snippet_end: snippet.end,
            candidates: json(m.candidates),
            embedding,
            seconds: own.reduce((s, u) => s + (u.end_s - u.start_s), 0),
          })
          .onConflict((oc) => oc.columns(['recording_id', 'speaker_label']).doNothing())
          .execute();
        asked++;
      }
    }

    return {
      pages: [{ text: await transcriptText(tx, node.id) }],
      note: diar ? `${Object.keys(diar.embeddings).length} speakers, ${matched} recognised, ${asked} asked` : recognition ? 'no speech' : 'no diarization',
    };
  });
}

/** "Anna: …" lines (diarization label while unknown) — what chunks and search see. */
export async function transcriptText(tx: Tx, recordingId: string): Promise<string> {
  const rows = await sql<{ text: string; label: string | null; name: string | null }>`
    select u.text, u.speaker_label as label, p.title as name
    from utterance u left join node p on p.id = u.person_id and p.deleted_at is null
    where u.recording_id = ${recordingId} order by u.ord`.execute(tx);
  return rows.rows.map((r) => (r.name || r.label ? `${r.name ?? r.label}: ${r.text}` : r.text)).join('\n');
}
