import { createHash } from 'node:crypto';
import {
  buildEnrichPrompt,
  chunkPages,
  chunkText,
  deterministicFacts,
  eventText,
  type CalendarEvent,
  matchHints,
  DEFAULT_TOPICS,
  ENRICH_PROMPT_VERSION,
  enrichmentSchema,
  heuristicEnrichment,
  type Enrichment,
  type PageText,
} from '@zettra/core';
import type { ModelCallReport, PrivacyPolicy } from '../ai/model-router.js';
import type { Actor, AppContext } from '../context.js';
import { json, newId, vectorLiteral, withTenant, asSystem, type Tx } from '../db/db.js';
import { sha256Hex } from '../blob/blob-store.js';
import { ingestInTx, type IngestInput } from '../services/ingest.js';
import { quotaError, roomFor } from '../services/quota.js';
import { can } from '../services/groups.js';
import { currentPageText, titleChangedInTx } from '../services/pages.js';
import { applyEnrichment } from './apply.js';
import { applyGraph } from './graph.js';
import { assignCases, leaveCases } from '../services/cases.js';
import { linkNotesForEvent } from './meetings.js';
import { meetingActionsStep } from './meeting-actions.js';
import { speakerStep, type MeetingRecordingProps } from './speakers.js';
import { meetingNoteText } from '../services/meetings.js';
import { upsertEvents } from '../connectors/calendar.js';
import { classifyDomain } from '../services/domains.js';
import { describedTags } from '../services/tags.js';
import { sql } from 'kysely';
import { EXTRACT_VERSION, extractContent, identify, type ExtractResult } from './extract.js';
import { ScannerUnavailable, securityStep } from './security.js';
import { applyMailClass, type MailSignals } from './mail-class.js';
import { takeWithinRoom, type MailClass } from '@zettra/core';

const CHUNK_VERSION = 'chunk-v1';
/** Plain text derived from the user's page (design doc §16j). */
const PAGE_TEXT_VERSION = 'page-text-v1';
/** Per-mail limits against attachment bombs. */
export const MAIL_LIMITS = {
  maxAttachments: 50,
  maxAttachmentBytes: 200 * 1024 * 1024,
  maxNesting: 3,
} as const;
const ENRICH_VERSION = `enrich-${ENRICH_PROMPT_VERSION}`;
/** Described tags offered to the model (the prompt sends exactly these; they are part of the input hash). */
const ENRICH_MAX_TAGS = 50;

export function hash(...parts: string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 32);
}

export interface PipelineOutcome {
  nodeId: string;
  steps: Array<{ step: string; status: string; reused?: boolean; note?: string }>;
}

/**
 * Runs the full processing chain for one node (design doc §6.2). Every step writes an
 * `extraction` row keyed by (node, step, version, input hash), so re-runs are idempotent and
 * expensive steps (OCR, ASR, LLM) are reused unless `force` is set.
 */
export async function runPipeline(ctx: AppContext, tenantId: string, nodeId: string, force = false): Promise<PipelineOutcome> {
  const outcome: PipelineOutcome = { nodeId, steps: [] };
  try {
    await runSteps(ctx, tenantId, nodeId, force, outcome);
    return outcome;
  } catch (err) {
    const message = (err as Error).message.slice(0, 1000);
    // Waiting for the scanner is not a failure: the node stays queued and the job retries.
    const status = err instanceof ScannerUnavailable ? 'scanning' : 'failed';
    await withTenant(ctx.db, asSystem(tenantId), (tx) =>
      tx.updateTable('node').set({ status, error: message, updated_at: new Date() }).where('id', '=', nodeId).execute(),
    );
    throw err;
  }
}

async function runSteps(ctx: AppContext, tenantId: string, nodeId: string, force: boolean, outcome: PipelineOutcome): Promise<void> {
  const node = await withTenant(ctx.db, asSystem(tenantId), (tx) =>
    tx.selectFrom('node').selectAll().where('id', '=', nodeId).executeTakeFirst(),
  );
  if (!node) throw new Error(`node ${nodeId} not found`);
  const actor: Actor = { tenantId, userId: node.owner_id ?? '', spaceId: node.space_id };
  const policy: PrivacyPolicy = 'local_only'; // SPEC-GAP: per account/source/topic policy (design doc §9)
  const report = (r: ModelCallReport) => logModelRun(ctx, tenantId, r);

  if (node.type === 'event' && !node.blob_sha256) {
    await runEventSteps(ctx, actor, nodeId, node.title, node.props as Record<string, unknown>, outcome, policy, report);
    return;
  }

  // ---- identify + extract -------------------------------------------------------------
  let pages: PageText[] = [];
  let extractionId: string | null = null;
  let extract: ExtractResult | undefined;
  /** Title/date the extractor found (e-mail subject, PDF metadata) — kept with the extraction for re-runs. */
  let found: { title?: string; occurredAt?: string } = {};
  if (node.blob_sha256) {
    const bytes = new Uint8Array(await ctx.blobs.get(node.blob_sha256));
    const ident = await identify(bytes, node.original_name ?? undefined, node.mime ?? undefined);

    // ---- security gate: nothing parses a file before it has been checked ------------------
    const sec = await securityStep(ctx, tenantId, { ...node, blob_sha256: node.blob_sha256 }, bytes, ident.mime, force);
    outcome.steps.push({
      step: 'security',
      status: 'succeeded',
      ...(sec.reused ? { reused: true } : {}),
      note: [sec.verdict, sec.av.status === 'infected' ? sec.av.signature : sec.av.status, ...sec.assessment.flags].filter(Boolean).join(' · '),
    });
    const released = node.security === 'released';
    // An e-mail's text stays readable (its attachments are gated as their own nodes); every other
    // quarantined file is never parsed.
    if (sec.verdict === 'quarantined' && !released && ident.kind !== 'email') {
      await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
        await tx.updateTable('node').set({ status: 'quarantined', content_kind: ident.kind, updated_at: new Date() }).where('id', '=', nodeId).execute();
        await leaveCases(tx, actor, nodeId);
      });
      return;
    }
    const inputHash = hash(node.blob_sha256, ctx.router.describe('ocr').model ?? '', ctx.router.describe('asr').model ?? '');
    const previous = force
      ? undefined
      : await withTenant(ctx.db, asSystem(tenantId), (tx) =>
          tx
            .selectFrom('extraction')
            .select(['id', 'output', 'status'])
            .where('node_id', '=', nodeId)
            .where('step_version', '=', EXTRACT_VERSION)
            .where('input_hash', '=', inputHash)
            .where('status', 'in', ['succeeded', 'skipped'])
            .executeTakeFirst(),
        );
    if (previous && previous.status === 'succeeded' && Array.isArray(previous.output?.pages)) {
      pages = previous.output.pages as PageText[];
      const out = previous.output as { foundTitle?: string; foundOccurredAt?: string; subject?: string; date?: string | null };
      found = {
        ...((out.foundTitle ?? out.subject) ? { title: (out.foundTitle ?? out.subject)! } : {}),
        ...((out.foundOccurredAt ?? out.date) ? { occurredAt: (out.foundOccurredAt ?? out.date)! } : {}),
      };
      extractionId = previous.id;
      outcome.steps.push({ step: 'extract', status: 'succeeded', reused: true });
    } else {
      extract = await extractContent(bytes, ident, node.original_name ?? undefined, { router: ctx.router, policy, report });
      pages = extract.pages;
      extractionId = await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
        await tx
          .updateTable('node')
          .set({ mime: ident.mime ?? null, content_kind: ident.kind, type: ident.kind === 'email' ? 'email' : node.type })
          .where('id', '=', nodeId)
          .execute();
        return saveExtraction(tx, tenantId, nodeId, extract!.step, EXTRACT_VERSION, inputHash, {
          status: extract!.status,
          model: extract!.model ?? null,
          error: extract!.reason ?? null,
          output: {
            ...extract!.output,
            pages: extract!.pages,
            ...(extract!.title ? { foundTitle: extract!.title } : {}),
            ...(extract!.occurredAt ? { foundOccurredAt: extract!.occurredAt } : {}),
          },
        });
      });
      found = { ...(extract.title ? { title: extract.title } : {}), ...(extract.occurredAt ? { occurredAt: extract.occurredAt } : {}) };
      outcome.steps.push({ step: extract.step, status: extract.status, ...(extract.reason ? { note: extract.reason } : {}) });
      if (extract.calendar?.length) await applyCalendarFile(ctx, actor, nodeId, extract.calendar);
      if (extract.archive?.length) await applyArchive(ctx, actor, nodeId, extract.archive);
    }
  }

  // ---- meetings: who said what in a recording; the typed paragraphs of a meeting note ---------
  const meeting = node.props as MeetingRecordingProps & { meetingNote?: boolean };
  if (meeting.meeting && node.blob_sha256 && extractionId) {
    const out = (extract?.output ??
      (await withTenant(ctx.db, asSystem(tenantId), (tx) => tx.selectFrom('extraction').select('output').where('id', '=', extractionId!).executeTakeFirst()))?.output) as
      | { segments?: Array<{ start: number; end: number; text: string }> }
      | undefined;
    if (out?.segments?.length) {
      const r = await speakerStep(ctx, actor, { id: nodeId, blob_sha256: node.blob_sha256, original_name: node.original_name, props: meeting }, { extractionId, segments: out.segments }, report, force);
      pages = r.pages;
      outcome.steps.push({ step: 'speakers', status: 'succeeded', note: r.note });
      // Action items are part of the `meetings` feature of the owner's group.
      if (meeting.meeting.noteId && !(await can(ctx, actor, 'meetings'))) outcome.steps.push({ step: 'meeting_actions', status: 'skipped', note: 'feature_disabled' });
      else if (meeting.meeting.noteId) {
        const a = await meetingActionsStep(ctx, actor, { id: nodeId, noteId: meeting.meeting.noteId, startedAt: meeting.meeting.startedAt }, (r, id) => logModelRun(ctx, tenantId, r, id), force);
        outcome.steps.push({ step: 'meeting_actions', status: 'succeeded', note: a.note, ...(a.reused ? { reused: true } : {}) });
      }
    }
  }
  if (meeting.meetingNote && !node.blob_sha256) pages = [{ text: await withTenant(ctx.db, asSystem(tenantId), (tx) => meetingNoteText(tx, nodeId)) }];
  // ---- the user's page: a note's content, or a document's annotations / working copy --------
  // Keyed by the text hash like every step (invariant 7); the page itself is never written here
  // (invariant 5). A note's page replaces its initial text; a document's page is indexed next to
  // the original's text, which enrichment keeps using alone.
  let pageChunks: { text: string; extractionId: string } | undefined;
  const page = await withTenant(ctx.db, asSystem(tenantId), (tx) => currentPageText(tx, nodeId));
  if (page) {
    const pageExtractionId = await withTenant(ctx.db, asSystem(tenantId), (tx) =>
      saveExtraction(tx, tenantId, nodeId, 'page_text', PAGE_TEXT_VERSION, hash(page.text), {
        status: 'succeeded',
        model: null,
        error: null,
        output: { version: page.version, chars: page.text.length },
      }),
    );
    outcome.steps.push({ step: 'page_text', status: 'succeeded', note: `v${page.version}` });
    if (node.type === 'note') {
      pages = page.text ? [{ text: page.text }] : [];
      extractionId = pageExtractionId;
    } else if (page.text) pageChunks = { text: page.text, extractionId: pageExtractionId };
  }

  // ---- e-mail: spam / bulk / normal, then sender, recipients and attachments ---------------
  let mailClass: MailClass | undefined;
  let mailOutput: { subject?: string; date?: string | null } | undefined;
  const isEmail = extract?.email || (await withTenant(ctx.db, asSystem(tenantId), (tx) => tx.selectFrom('node').select('type').where('id', '=', nodeId).executeTakeFirst()))?.type === 'email';
  if (isEmail) {
    const signals = (extract?.output ??
      (extractionId
        ? (await withTenant(ctx.db, asSystem(tenantId), (tx) => tx.selectFrom('extraction').select('output').where('id', '=', extractionId!).executeTakeFirst()))?.output
        : undefined)) as MailSignals | undefined;
    mailOutput = signals as typeof mailOutput;
    mailClass = await applyMailClass(ctx, actor, nodeId, signals ?? {});
    outcome.steps.push({ step: 'mail_class', status: 'succeeded', note: mailClass });
    if (extract?.email) await applyEmail(ctx, actor, nodeId, extract, mailClass);
  }

  // ---- chunk + embed --------------------------------------------------------------------
  await writeChunks(ctx, tenantId, nodeId, pages, extractionId, outcome, policy, report, pageChunks);

  // ---- spam: searchable (on request) but nothing is derived from it ------------------------
  if (mailClass === 'spam') {
    await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
      // Drop what earlier runs derived (e.g. before it was recognised as spam) — user decisions stay.
      await tx.deleteFrom('node_field').where('node_id', '=', nodeId).where('key', '<>', 'mail_class').where('origin', 'in', ['heuristic', 'model']).where('review', '=', 'unreviewed').execute();
      await tx
        .deleteFrom('edge')
        .where('src', '=', nodeId)
        .where('origin', 'in', ['heuristic', 'model'])
        .where('review', '=', 'unreviewed')
        .where('kind', 'in', ['about_topic', 'tagged_with', 'mentions', 'related', 'in_domain', 'same_entity', 'invoice_for', 'follows_up', 'notes_of', 'has_supertag'])
        .execute();
      await sql`delete from node t where t.type = 'task' and t.source = 'action' and t.source_ref like ${`${nodeId}:%`}
                and coalesce((t.props->>'done')::boolean, false) = false and coalesce((t.props->>'userEdited')::boolean, false) = false
                and not exists (select 1 from task_board b where b.node_id = t.id and b.origin = 'user')`.execute(tx);
      // Spam still gets its subject and date, so it can be recognised in the spam folder.
      const out = mailOutput ?? {};
      await tx
        .updateTable('node')
        .set({
          status: 'ready',
          error: null,
          updated_at: new Date(),
          ...(out.subject ? { title: out.subject.slice(0, 300) } : {}),
          ...(out.date ? { occurred_at: new Date(out.date) } : {}),
        })
        .where('id', '=', nodeId)
        .execute();
    });
    outcome.steps.push({ step: 'enrich', status: 'skipped', note: 'spam' });
    return;
  }

  // ---- enrich ---------------------------------------------------------------------------
  const fullText = pages.map((p) => p.text).join('\n\n');
  // Privacy per fact: documents about local-only topics (health …) never reach a cloud model.
  const sensitive = matchHints(fullText, DEFAULT_TOPICS).some((m) => ctx.config.LOCAL_ONLY_TOPICS.includes(m.key));
  // The owner's group may also rule out cloud models (feature `cloud_ai`).
  const llmPolicy: PrivacyPolicy = sensitive || !(await can(ctx, actor, 'cloud_ai')) ? 'local_only' : ctx.platform.policyFor(tenantId);
  const useLlm = ctx.router.llmAvailable(llmPolicy) && fullText.trim().length > 0;
  // The user's described tags are candidates for the model; they are part of its input (invariant 7).
  const userTags = useLlm
    ? (await withTenant(ctx.db, asSystem(tenantId), (tx) => describedTags(tx, node.visibility === 'personal' ? node.owner_id : null, ENRICH_MAX_TAGS))).map((t) => ({ name: t.title, description: t.description }))
    : [];
  const enrichHash = hash(fullText, useLlm ? ctx.router.describeLlm().model ?? '' : 'heuristic', ...(userTags.length ? [JSON.stringify(userTags)] : []));
  let enrichment: Enrichment | undefined;
  let enrichOrigin: 'model' | 'heuristic' = useLlm ? 'model' : 'heuristic';
  const cached = force
    ? undefined
    : await withTenant(ctx.db, asSystem(tenantId), (tx) =>
        tx
          .selectFrom('extraction')
          .select(['id', 'output', 'model'])
          .where('node_id', '=', nodeId)
          .where('step', '=', 'enrich')
          .where('step_version', '=', ENRICH_VERSION)
          .where('input_hash', '=', enrichHash)
          .where('status', '=', 'succeeded')
          .executeTakeFirst(),
      );
  let enrichExtractionId: string;
  if (cached) {
    enrichment = enrichmentSchema.parse(cached.output.enrichment);
    enrichOrigin = cached.model === 'heuristic' ? 'heuristic' : 'model';
    enrichExtractionId = cached.id;
    outcome.steps.push({ step: 'enrich', status: 'succeeded', reused: true });
  } else {
    let llmError: string | undefined;
    if (useLlm) {
      try {
        const raw = await ctx.router.chatJson(
          buildEnrichPrompt({ text: fullText, filename: node.original_name ?? undefined, topicKeys: DEFAULT_TOPICS.map((t) => t.key), userTags }),
          { purpose: 'enrich', policy: llmPolicy, promptVersion: ENRICH_PROMPT_VERSION, report, tenantId },
        );
        enrichment = enrichmentSchema.parse(raw);
        // Rules are reliable for some facts (issuer, recurring costs, contract terms) — fill gaps.
        for (const fact of deterministicFacts(fullText)) {
          if (!enrichment.fields.some((f) => f.key === fact.key)) enrichment.fields.push(fact);
        }
      } catch (err) {
        // Invalid model output is never partially written; fall back to heuristics.
        llmError = (err as Error).message.slice(0, 500);
        enrichOrigin = 'heuristic';
      }
    }
    enrichment ??= heuristicEnrichment({ text: fullText, filename: node.original_name ?? undefined });
    enrichExtractionId = await withTenant(ctx.db, asSystem(tenantId), (tx) =>
      saveExtraction(tx, tenantId, nodeId, 'enrich', ENRICH_VERSION, enrichHash, {
        status: 'succeeded',
        model: enrichOrigin === 'model' ? ctx.router.describeLlm().model ?? null : 'heuristic',
        error: llmError ?? null,
        output: { enrichment },
      }),
    );
    outcome.steps.push({ step: 'enrich', status: 'succeeded', note: enrichOrigin + (llmError ? ` (llm failed: ${llmError})` : '') });
  }

  await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    await applyEnrichment(tx, actor, nodeId, enrichment!, enrichOrigin, enrichExtractionId, {
      ...(found.title ? { fallbackTitle: found.title } : {}),
      ...(found.occurredAt ? { occurredAt: found.occurredAt } : {}),
      text: fullText,
    });
    await applyGraph(tx, actor, nodeId, enrichOrigin, fullText);
    await assignCases(tx, actor, nodeId);
    await tx.updateTable('node').set({ status: 'ready', error: null, updated_at: new Date() }).where('id', '=', nodeId).execute();
  });
  outcome.steps.push({ step: 'apply', status: 'succeeded' });
}

async function writeChunks(
  ctx: AppContext,
  tenantId: string,
  nodeId: string,
  pages: PageText[],
  extractionId: string | null,
  outcome: PipelineOutcome,
  policy: PrivacyPolicy,
  report: (r: ModelCallReport) => Promise<void>,
  page?: { text: string; extractionId: string },
): Promise<void> {
  const base = chunkPages(pages).map((c) => ({ ...c, extractionId }));
  const chunks = [
    ...base,
    ...(page ? chunkText(page.text).map((c, i) => ({ ord: base.length + i, text: c.text, anchor: { ...c.anchor, source: 'page' }, extractionId: page.extractionId })) : []),
  ];
  await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    await tx.deleteFrom('chunk').where('node_id', '=', nodeId).execute();
    for (let i = 0; i < chunks.length; i += 200) {
      const batch = chunks.slice(i, i + 200);
      await tx
        .insertInto('chunk')
        .values(
          batch.map((c) => ({
            id: newId(),
            tenant_id: tenantId,
            node_id: nodeId,
            extraction_id: c.extractionId,
            ord: c.ord,
            text: c.text,
            anchor: json(c.anchor),
            embedding: null,
            embedding_model: null,
          })),
        )
        .execute();
    }
  });
  outcome.steps.push({ step: CHUNK_VERSION, status: 'succeeded', note: `${chunks.length} chunks` });

  if (chunks.length > 0 && ctx.router.available('embed')) {
    await embedNode(ctx, tenantId, nodeId, policy, report);
    outcome.steps.push({ step: 'embed', status: 'succeeded' });
  } else {
    outcome.steps.push({ step: 'embed', status: 'skipped', note: ctx.router.available('embed') ? 'no text' : 'no embedding model configured' });
  }
}

export async function saveExtraction(
  tx: Tx,
  tenantId: string,
  nodeId: string,
  step: string,
  version: string,
  inputHash: string,
  data: { status: string; model: string | null; error: string | null; output: unknown },
): Promise<string> {
  const row = await tx
    .insertInto('extraction')
    .values({
      id: newId(),
      tenant_id: tenantId,
      node_id: nodeId,
      step,
      step_version: version,
      input_hash: inputHash,
      model: data.model,
      status: data.status,
      error: data.error,
      output: json(data.output),
      finished_at: new Date(),
    })
    .onConflict((oc) =>
      oc.columns(['node_id', 'step', 'step_version', 'input_hash']).doUpdateSet({
        model: data.model,
        status: data.status,
        error: data.error,
        output: json(data.output),
        started_at: new Date(),
        finished_at: new Date(),
      }),
    )
    .returning('id')
    .executeTakeFirstOrThrow();
  return row.id;
}

async function embedNode(
  ctx: AppContext,
  tenantId: string,
  nodeId: string,
  policy: PrivacyPolicy,
  report: (r: ModelCallReport) => Promise<void>,
): Promise<void> {
  const rows = await withTenant(ctx.db, asSystem(tenantId), (tx) =>
    tx.selectFrom('chunk').select(['id', 'text']).where('node_id', '=', nodeId).orderBy('ord').execute(),
  );
  const model = ctx.router.describe('embed').model!;
  for (let i = 0; i < rows.length; i += 32) {
    const batch = rows.slice(i, i + 32);
    const vectors = await ctx.router.embed(
      batch.map((r) => r.text),
      { purpose: 'embed', policy, report },
    );
    await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
      for (let j = 0; j < batch.length; j++) {
        const v = vectors[j]!;
        if (v.length !== ctx.config.EMBED_DIM) {
          throw new Error(`embedding dim ${v.length} != EMBED_DIM ${ctx.config.EMBED_DIM}`);
        }
        await tx
          .updateTable('chunk')
          .set({ embedding: vectorLiteral(v), embedding_model: model })
          .where('id', '=', batch[j]!.id)
          .execute();
      }
    });
  }
}

/** Mail facts are deterministic: sender/recipients/thread become confirmed connector edges. */
/**
 * Room for `wanted` child files of a container (mail or archive): its nesting depth and how many
 * children it may create. Per level a mail may hold 50 files and an archive 200, but a ZIP of 100
 * ZIPs of 100 ZIPs would still fan out to a million nodes — so every container also draws on one
 * budget (MAX_CONTAINER_FILES) kept on the top-level node. Re-runs only draw for children beyond what they already got.
 */
async function claimChildren(ctx: AppContext, actor: Actor, nodeId: string, wanted: number): Promise<{ depth: number; granted: number }> {
  return withTenant(ctx.db, actor, async (tx) => {
    let root = nodeId;
    let depth = 0;
    for (; depth <= MAIL_LIMITS.maxNesting; depth++) {
      const parent = await tx.selectFrom('edge').select('dst').where('src', '=', root).where('kind', '=', 'attachment_of').executeTakeFirst();
      if (!parent) break;
      root = parent.dst;
    }
    if (depth >= MAIL_LIMITS.maxNesting || wanted <= 0) return { depth, granted: 0 };
    const self = await tx.selectFrom('node').select(sql<number>`coalesce((props->>'childrenGranted')::int, 0)`.as('had')).where('id', '=', nodeId).executeTakeFirstOrThrow();
    const extra = Math.max(0, wanted - self.had);
    // Row lock on the root: parallel workers unpacking siblings cannot overdraw the budget.
    const used = (
      await sql<{ used: number }>`select coalesce((props->>'descendants')::int, 0) as used from node where id = ${root} for update`.execute(tx)
    ).rows[0]?.used ?? 0;
    const take = Math.min(extra, Math.max(0, ctx.config.MAX_CONTAINER_FILES - used));
    if (take > 0) {
      await tx.updateTable('node').set({ props: sql`props || jsonb_build_object('descendants', ${used + take}::int)` }).where('id', '=', root).execute();
    }
    const granted = Math.min(wanted, self.had + take);
    await tx.updateTable('node').set({ props: sql`props || jsonb_build_object('childrenGranted', ${granted}::int)` }).where('id', '=', nodeId).execute();
    return { depth, granted };
  });
}

async function noteDropped(ctx: AppContext, actor: Actor, nodeId: string, dropped: number, reason: 'spam' | 'nesting' | 'limits' | 'quota'): Promise<void> {
  await withTenant(ctx.db, actor, (tx) =>
    tx
      .updateTable('node')
      .set({ props: sql`props || jsonb_build_object('droppedAttachments', ${dropped}::int, 'droppedReason', ${reason}::text)` })
      .where('id', '=', nodeId)
      .execute(),
  );
}

/**
 * Files from an archive go through the Briefkasten one by one (own node, own security gate,
 * `attachment_of` → the archive). Archives inside archives are opened up to the nesting limit.
 */
async function applyArchive(ctx: AppContext, actor: Actor, nodeId: string, all: NonNullable<ExtractResult['archive']>): Promise<void> {
  const { depth, granted } = await claimChildren(ctx, actor, nodeId, all.length);
  // Each extracted file counts against the owner's quota; what does not fit is not unpacked.
  const fit = await withinQuota(ctx, actor, all.slice(0, granted));
  let overQuota = fit.dropped;
  for (const e of fit.take) {
    const ok = await ingestChild(ctx, actor, { bytes: e.bytes, filename: e.filename, source: 'archive', props: { archivePath: e.path }, parent: { nodeId, kind: 'attachment_of' } });
    if (!ok) overQuota++;
  }
  const limited = all.length - granted;
  if (overQuota > 0) await noteDropped(ctx, actor, nodeId, limited + overQuota, 'quota');
  else if (limited > 0) await noteDropped(ctx, actor, nodeId, limited, depth >= MAIL_LIMITS.maxNesting ? 'nesting' : 'limits');
}

/** Ingests a child (archive entry, attachment); false when the owner's quota refused it. */
async function ingestChild(ctx: AppContext, actor: Actor, input: IngestInput): Promise<boolean> {
  try {
    await withTenant(ctx.db, actor, (tx) => ingestInTx(ctx, tx, actor, input));
    return true;
  } catch (err) {
    if (quotaError(err)) return false;
    throw err;
  }
}

/**
 * The children that still fit the owner's quota. Bytes already stored in the tenant are free (ingest
 * links to the existing node), so a re-run of a big archive does not drop what it unpacked before.
 */
async function withinQuota<T extends { bytes: Uint8Array }>(ctx: AppContext, actor: Actor, items: T[]): Promise<{ take: T[]; dropped: number }> {
  const room = await roomFor(ctx, actor);
  if (items.length === 0 || (room.bytes === null && room.docs === null)) return { take: items, dropped: 0 };
  const shas = items.map((i) => sha256Hex(i.bytes));
  const known = new Set(
    (await withTenant(ctx.db, actor, (tx) => tx.selectFrom('node').select('blob_sha256').where('blob_sha256', 'in', shas).where('deleted_at', 'is', null).execute())).map((r) => r.blob_sha256),
  );
  const fits = new Set(takeWithinRoom(items.filter((_, i) => !known.has(shas[i]!)), (i) => i.bytes.length, room).take);
  const take = items.filter((it, i) => known.has(shas[i]!) || fits.has(it));
  return { take, dropped: items.length - take.length };
}

async function applyEmail(ctx: AppContext, actor: Actor, nodeId: string, extract: ExtractResult, mailClass: MailClass): Promise<void> {
  const email = extract.email!;
  // Attachments go through the Briefkasten themselves (own node, own pipeline, own security
  // gate). Limits stop "attachment bombs": too many parts, too many bytes, mails nested in mails.
  let budget = MAIL_LIMITS.maxAttachmentBytes;
  // Spam attachments are not imported at all (marking the mail "not spam" re-runs this).
  const wanted = mailClass === 'spam' ? [] : email.attachments.slice(0, MAIL_LIMITS.maxAttachments).filter((a) => (budget -= a.bytes.length) >= 0);
  const { depth, granted } = await claimChildren(ctx, actor, nodeId, wanted.length);
  const fit = await withinQuota(ctx, actor, wanted.slice(0, granted));
  let overQuota = fit.dropped;
  for (const att of fit.take) {
    const ok = await ingestChild(ctx, actor, { bytes: att.bytes, filename: att.filename, mime: att.mime, source: 'email-attachment', parent: { nodeId, kind: 'attachment_of' } });
    if (!ok) overQuota++;
  }
  const limited = email.attachments.length - wanted.slice(0, granted).length;
  if (overQuota > 0) await noteDropped(ctx, actor, nodeId, limited + overQuota, 'quota');
  else if (limited > 0) await noteDropped(ctx, actor, nodeId, limited, mailClass === 'spam' ? 'spam' : depth >= MAIL_LIMITS.maxNesting ? 'nesting' : 'limits');
  await withTenant(ctx.db, actor, async (tx) => {
    if (email.messageId) {
      await tx
        .updateTable('node')
        .set({ source_ref: email.messageId })
        .where('id', '=', nodeId)
        .where('source_ref', 'is', null)
        .where(({ not, exists, selectFrom }) =>
          not(
            exists(
              selectFrom('node as other')
                .select('other.id')
                .whereRef('other.source', '=', 'node.source')
                .where('other.source_ref', '=', email.messageId!),
            ),
          ),
        )
        .execute();
    }
    const link = async (src: string, dst: string, kind: string) => {
      if (src === dst) return;
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src, dst, kind, origin: 'connector', review: 'confirmed', confidence: 1 })
        .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
        .execute();
    };
    for (const p of email.from) await link(nodeId, await personFor(tx, actor, p), 'sender');
    for (const p of [...email.to, ...email.cc]) await link(nodeId, await personFor(tx, actor, p), 'recipient');
    const parentIds = [email.inReplyTo, ...email.references].filter((x): x is string => !!x);
    if (parentIds.length > 0) {
      const parents = await tx.selectFrom('node').select('id').where('type', '=', 'email').where('source_ref', 'in', parentIds).execute();
      for (const p of parents) await link(nodeId, p.id, 'reply_to');
    }
  });
}

async function personFor(tx: Tx, actor: Actor, party: { address: string; name?: string }): Promise<string> {
  const ref = `mailto:${party.address}`;
  const inserted = await tx
    .insertInto('node')
    .values({
      id: newId(),
      tenant_id: actor.tenantId,
      space_id: actor.spaceId,
      owner_id: actor.userId || null,
      type: 'person',
      title: party.name || party.address,
      source: 'email-address',
      source_ref: ref,
      status: 'ready',
      props: json({ emails: [party.address] }),
    })
    .onConflict((oc) => oc.columns(['tenant_id', 'source', 'source_ref']).where('source_ref', 'is not', null).doNothing())
    .returning('id')
    .executeTakeFirst();
  if (inserted) return inserted.id;
  const existing = await tx
    .selectFrom('node')
    .select(['id', 'title'])
    .where('source', '=', 'email-address')
    .where('source_ref', '=', ref)
    .executeTakeFirstOrThrow();
  // Upgrade a bare address to a display name once we learn it.
  if (party.name && existing.title === party.address) {
    await tx.updateTable('node').set({ title: party.name }).where('id', '=', existing.id).execute();
    await titleChangedInTx(tx, actor.tenantId, existing.id);
  }
  return existing.id;
}

export async function logModelRun(ctx: AppContext, tenantId: string, r: ModelCallReport, id = newId()): Promise<void> {
  await withTenant(ctx.db, asSystem(tenantId), (tx) =>
    tx
      .insertInto('model_run')
      .values({
        id,
        tenant_id: tenantId,
        purpose: r.purpose,
        provider: r.provider,
        model: r.model,
        prompt_version: r.promptVersion ?? null,
        input_tokens: r.inputTokens ?? null,
        output_tokens: r.outputTokens ?? null,
        latency_ms: r.latencyMs,
        ok: r.ok,
        error: r.error ?? null,
        cost_usd: r.costUsd ?? 0,
      })
      .execute(),
  ).catch((err) => console.error('[model_run]', err));
}


/** Events (from calendar sync or .ics files): index, people, domain, matching meeting notes. */
async function runEventSteps(
  ctx: AppContext,
  actor: Actor,
  nodeId: string,
  title: string | null,
  props: Record<string, unknown>,
  outcome: PipelineOutcome,
  policy: PrivacyPolicy,
  report: (r: ModelCallReport) => Promise<void>,
): Promise<void> {
  type Party = { email: string; name?: string };
  const organizer = (props.organizer as Party | null) ?? undefined;
  const attendees = (props.attendees as Party[] | undefined) ?? [];
  const text = eventText({
    title: title ?? '',
    ...(props.location ? { location: String(props.location) } : {}),
    ...(props.description ? { description: String(props.description) } : {}),
    ...(organizer ? { organizer } : {}),
    attendees,
  });
  await writeChunks(ctx, actor.tenantId, nodeId, [{ text }], null, outcome, policy, report);
  await withTenant(ctx.db, actor, async (tx) => {
    for (const p of [organizer, ...attendees].filter((x): x is Party => !!x)) {
      const personId = await personFor(tx, actor, { address: p.email, ...(p.name ? { name: p.name } : {}) });
      await tx
        .insertInto('edge')
        .values({ id: newId(), tenant_id: actor.tenantId, src: nodeId, dst: personId, kind: 'participant', origin: 'connector', confidence: 1, review: 'confirmed', evidence: json([]) })
        .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
        .execute();
    }
    await classifyDomain(tx, actor, nodeId, text);
    const linked = await linkNotesForEvent(tx, actor, nodeId);
    await assignCases(tx, actor, nodeId);
    await tx.updateTable('node').set({ status: 'ready', error: null, updated_at: new Date() }).where('id', '=', nodeId).execute();
    outcome.steps.push({ step: 'event', status: 'succeeded', note: `${attendees.length} Teilnehmer, ${linked} Notizen verknüpft` });
  });
}

/**
 * An .ics file or calendar invitation in a mail: its events become event nodes — or, when the
 * calendar sync already knows the occurrence (same UID/key), the existing event is linked.
 */
async function applyCalendarFile(ctx: AppContext, actor: Actor, nodeId: string, events: CalendarEvent[]): Promise<void> {
  const parentEmail = await withTenant(ctx.db, actor, (tx) =>
    tx
      .selectFrom('edge')
      .innerJoin('node as m', 'm.id', 'edge.dst')
      .select('m.id')
      .where('edge.src', '=', nodeId)
      .where('edge.kind', '=', 'attachment_of')
      .where('m.type', '=', 'email')
      .executeTakeFirst(),
  );
  const keys = events.map((e) => e.key);
  const known = await withTenant(ctx.db, actor, (tx) =>
    tx.selectFrom('node').select(['id', 'source_ref']).where('type', '=', 'event').where('deleted_at', 'is', null).where('source_ref', 'in', keys.length ? keys : ['-']).execute(),
  );
  const knownByKey = new Map(known.map((k) => [k.source_ref, k.id]));
  const fresh = events.filter((e) => !knownByKey.has(e.key));
  const res = await upsertEvents(ctx, actor, fresh, { source: parentEmail ? 'invite' : `ics:${nodeId}`, derivedFrom: nodeId });
  const eventIds = [...knownByKey.values(), ...res.ids];
  if (parentEmail) {
    await withTenant(ctx.db, actor, async (tx) => {
      for (const id of eventIds) {
        await tx
          .insertInto('edge')
          .values({ id: newId(), tenant_id: actor.tenantId, src: parentEmail.id, dst: id, kind: 'invitation_for', origin: 'connector', confidence: 1, review: 'confirmed', evidence: json([{ reason: 'Kalendereinladung im Anhang' }]) })
          .onConflict((oc) => oc.columns(['src', 'dst', 'kind']).doNothing())
          .execute();
      }
    });
  }
}
