import { createHash } from 'node:crypto';
import { assessFile, combineVerdict, type SecurityAssessment, type SecurityVerdict } from '@zettra/core';
import type { AppContext } from '../context.js';
import { sql } from 'kysely';
import { json, newId, withTenant, asSystem } from '../db/db.js';
import type { AvResult } from '../security/clamav.js';

export const SECURITY_VERSION = 'security-v1';

export interface SecurityOutcome {
  verdict: SecurityVerdict;
  assessment: SecurityAssessment;
  av: AvResult;
  reused: boolean;
}

/** Thrown when AV_REQUIRED is set and the scanner is unreachable — the job retries later. */
export class ScannerUnavailable extends Error {}

/**
 * Security gate before any parser touches a file (design doc §6.1a): built-in heuristics
 * (programs, scripts, disguised names, macros, decompression bombs) plus clamd when configured.
 * Idempotent per (node, step, version, input_hash) like every pipeline step (invariant 7); the
 * result is kept as an extraction row (provenance) and mirrored into the typed `node.security`.
 */
export async function securityStep(
  ctx: AppContext,
  tenantId: string,
  node: { id: string; blob_sha256: string; original_name: string | null; mime: string | null; security: string | null },
  bytes: Uint8Array,
  sniffedMime: string | undefined,
  force: boolean,
): Promise<SecurityOutcome> {
  const inputHash = createHash('sha256')
    .update([node.blob_sha256, node.original_name ?? '', ctx.av ? 'clamav' : 'heuristic'].join('\u0000'))
    .digest('hex');
  if (!force) {
    const previous = await withTenant(ctx.db, asSystem(tenantId), (tx) =>
      tx
        .selectFrom('extraction')
        .select('output')
        .where('node_id', '=', node.id)
        .where('step', '=', 'security')
        .where('step_version', '=', SECURITY_VERSION)
        .where('input_hash', '=', inputHash)
        .where('status', '=', 'succeeded')
        .executeTakeFirst(),
    );
    const out = previous?.output as { verdict?: SecurityVerdict; assessment?: SecurityAssessment; av?: AvResult } | undefined;
    if (out?.verdict && out.assessment && out.av) return { verdict: out.verdict, assessment: out.assessment, av: out.av, reused: true };
  }

  const assessment = assessFile({ filename: node.original_name ?? undefined, sniffedMime, declaredMime: node.mime ?? undefined, bytes });
  let av: AvResult = { status: 'not_scanned' };
  if (ctx.av) {
    av = await ctx.av.scan(bytes);
    if (av.status === 'error' && ctx.config.AV_REQUIRED) throw new ScannerUnavailable(`virus scanner unavailable: ${av.message ?? 'error'}`);
  } else if (ctx.config.AV_REQUIRED) {
    throw new ScannerUnavailable('AV_REQUIRED is set but CLAMAV_HOST is not configured');
  }
  const verdict = combineVerdict(assessment, av);
  const reasons = [...(av.status === 'infected' ? [`virus: ${av.signature}`] : []), ...assessment.reasons];

  await withTenant(ctx.db, asSystem(tenantId), async (tx) => {
    await tx
      .insertInto('extraction')
      .values({
        id: newId(),
        tenant_id: tenantId,
        node_id: node.id,
        step: 'security',
        step_version: SECURITY_VERSION,
        input_hash: inputHash,
        model: av.engine ?? 'heuristic',
        status: 'succeeded',
        error: null,
        output: json({ verdict, assessment, av }),
        finished_at: new Date(),
      })
      .onConflict((oc) => oc.columns(['node_id', 'step', 'step_version', 'input_hash']).doUpdateSet({ output: json({ verdict, assessment, av }), finished_at: new Date() }))
      .execute();
    // A user's explicit release is never overwritten by a later run (invariant 5).
    const keepRelease = node.security === 'released';
    const summary = { verdict, flags: assessment.flags, reasons, av: { status: av.status, ...(av.signature ? { signature: av.signature } : {}), ...(av.engine ? { engine: av.engine } : {}), ...(av.version ? { version: av.version } : {}) }, scannedAt: new Date().toISOString() };
    await tx
      .updateTable('node')
      .set({
        security: keepRelease ? 'released' : verdict,
        props: sql`props || jsonb_build_object('security', ${JSON.stringify(summary)}::jsonb)`,
        ...(verdict === 'quarantined' && !keepRelease ? { status: 'quarantined', error: reasons.join('; ').slice(0, 500) } : {}),
        updated_at: new Date(),
      })
      .where('id', '=', node.id)
      .execute();
  });
  return { verdict, assessment, av, reused: false };
}
