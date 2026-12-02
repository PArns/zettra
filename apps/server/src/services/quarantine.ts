import type { SecurityFlag } from '@zettra/core';
import { sql } from 'kysely';
import type { Actor, AppContext } from '../context.js';
import { newId, withTenant } from '../db/db.js';
import { securityStep } from '../pipeline/security.js';
import { encryptedZip, zipPassword } from '../security/zip-crypto.js';
import { leaveCases } from './cases.js';

/**
 * The quarantine (design doc §6.1a): every security-blocked file, so it can be found again, with
 * why it was blocked. Who sees what: a tenant admin (role owner, a super admin, or the single user
 * without login) sees every blocked file of the tenant; everybody else sees their own.
 *
 * Decisions:
 *  - Blocked files keep counting against the owner's quota (they occupy storage); "Endgültig
 *    löschen" removes the node and its derivations, which frees it.
 *  - Releasing is an admin action, logged (feedback row: who, when, what it was) and reversible
 *    (quarantine again). A file a virus scanner identified (a signature) is released only by a
 *    super admin — heuristics can be wrong, a signature match practically never is.
 *  - A blocked file is never served as itself (no preview, no plain download). Admins may take
 *    it out as a password-protected ZIP (random password shown once), logged like a release.
 */

export interface QuarantineScope {
  /** Sees and manages every blocked file of the tenant; may release heuristic blocks. */
  admin: boolean;
  /** May also release files a virus scanner identified. */
  superadmin: boolean;
}

export interface QuarantineItem {
  id: string;
  name: string;
  mime: string | null;
  sizeBytes: number | null;
  sha256: string | null;
  receivedAt: Date;
  ownerId: string | null;
  owner: string | null;
  /** upload | email | archive | folder | connector | agent | other */
  source: string;
  /** The mail or archive it came in, with the mail's sender. */
  parent: { id: string; type: string; title: string | null; from: string | null } | null;
  flags: SecurityFlag[];
  reasons: string[];
  /** Virus scanner result as stored by the security step. */
  av: { status: string; signature?: string; engine?: string; version?: string } | null;
  scannedAt: string | null;
  /** May the viewer release it (admin; for a scanner hit: super admin)? */
  canRelease: boolean;
}

/** Where a file came from, from its typed `source` column. */
export function sourceKind(source: string): string {
  if (source === 'upload' || source === 'note') return 'upload';
  if (source === 'email-attachment') return 'email';
  if (source === 'archive') return 'archive';
  if (source === 'folder') return 'folder';
  if (/^(imap|gmail|cal|ics):/.test(source)) return 'connector';
  if (source === 'mcp') return 'agent';
  return 'other';
}

/** Only a super admin releases what a virus scanner identified. */
export const canRelease = (scope: QuarantineScope, av: { status?: string } | null | undefined) => (av?.status === 'infected' ? scope.superadmin : scope.admin);

const visible = (actor: Actor, scope: QuarantineScope) => (scope.admin || !actor.userId ? sql<boolean>`true` : sql<boolean>`n.owner_id = ${actor.userId}::uuid`);

type Row = {
  id: string; title: string | null; original_name: string | null; mime: string | null; size_bytes: string | null; blob_sha256: string | null; created_at: Date; source: string;
  owner_id: string | null; owner: string | null; props: Record<string, unknown>; error: string | null;
  parent_id: string | null; parent_type: string | null; parent_title: string | null; parent_from: string | null;
};

async function rows(tx: Parameters<Parameters<typeof withTenant>[2]>[0], actor: Actor, scope: QuarantineScope, id?: string): Promise<Row[]> {
  return (
    await sql<Row>`
      select n.id, n.title, n.original_name, n.mime, b.size_bytes, n.blob_sha256, n.created_at, n.source, n.owner_id, u.display_name as owner, n.props, n.error,
             p.id as parent_id, p.type as parent_type, p.title as parent_title,
             (select o.title from edge se join node o on o.id = se.dst where se.src = p.id and se.kind = 'sender' and se.review <> 'rejected' limit 1) as parent_from
      from node n
      left join blob b on b.sha256 = n.blob_sha256
      left join app_user u on u.id = n.owner_id
      left join lateral (
        select pn.id, pn.type, pn.title from edge pe join node pn on pn.id = pe.dst
        where pe.src = n.id and pe.kind = 'attachment_of' limit 1
      ) p on true
      where n.security = 'quarantined' and n.deleted_at is null and ${visible(actor, scope)}
        and ${id ? sql<boolean>`n.id = ${id}::uuid` : sql<boolean>`true`}
      order by n.created_at desc
      limit 1000`.execute(tx)
  ).rows;
}

function shape(r: Row, scope: QuarantineScope): QuarantineItem {
  const sec = (r.props.security ?? {}) as { flags?: SecurityFlag[]; reasons?: string[]; av?: QuarantineItem['av']; scannedAt?: string };
  return {
    id: r.id,
    name: r.original_name ?? r.title ?? r.id,
    mime: r.mime,
    sizeBytes: r.size_bytes == null ? null : Number(r.size_bytes),
    sha256: r.blob_sha256,
    receivedAt: r.created_at,
    ownerId: r.owner_id,
    owner: r.owner,
    source: sourceKind(r.source),
    parent: r.parent_id ? { id: r.parent_id, type: r.parent_type!, title: r.parent_title, from: r.parent_from } : null,
    flags: sec.flags ?? [],
    // Older nodes have only the error text of the step.
    reasons: sec.reasons ?? (r.error ? r.error.split('; ') : []),
    av: sec.av ?? null,
    scannedAt: sec.scannedAt ?? null,
    canRelease: canRelease(scope, sec.av),
  };
}

export async function listQuarantine(ctx: AppContext, actor: Actor, scope: QuarantineScope): Promise<QuarantineItem[]> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => (await rows(tx, actor, scope)).map((r) => shape(r, scope)));
}

export async function quarantineCount(ctx: AppContext, actor: Actor, scope: QuarantineScope): Promise<number> {
  const r = await withTenant(ctx.db, actor.tenantId, (tx) =>
    sql<{ n: number }>`select count(*)::int as n from node n where n.security = 'quarantined' and n.deleted_at is null and ${visible(actor, scope)}`.execute(tx),
  );
  return r.rows[0]?.n ?? 0;
}

export async function getQuarantined(ctx: AppContext, actor: Actor, scope: QuarantineScope, id: string): Promise<QuarantineItem | undefined> {
  return withTenant(ctx.db, actor.tenantId, async (tx) => {
    const r = (await rows(tx, actor, scope, id))[0];
    return r ? shape(r, scope) : undefined;
  });
}

/**
 * Scans the file again with today's signatures and rules. Still blocked: it stays (with the new
 * findings). Clean now: it leaves the quarantine and runs through the pipeline like a new file.
 */
export async function rescan(ctx: AppContext, actor: Actor, scope: QuarantineScope, id: string): Promise<{ verdict: string } | undefined> {
  const item = await getQuarantined(ctx, actor, scope, id);
  if (!item?.sha256) return undefined;
  const node = await withTenant(ctx.db, actor.tenantId, (tx) => tx.selectFrom('node').select(['original_name', 'mime']).where('id', '=', id).executeTakeFirstOrThrow());
  const bytes = new Uint8Array(await ctx.blobs.get(item.sha256));
  // The node is 'quarantined' here, so the step records the new verdict (only a release is kept).
  const out = await securityStep(ctx, actor.tenantId, { id, blob_sha256: item.sha256, original_name: node.original_name, mime: node.mime, security: 'quarantined' }, bytes, node.mime ?? undefined, true);
  if (out.verdict !== 'quarantined') {
    await withTenant(ctx.db, actor.tenantId, async (tx) => {
      await tx.updateTable('node').set({ status: 'ingesting', error: null, updated_at: new Date() }).where('id', '=', id).execute();
      await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: id });
    });
  }
  return { verdict: out.verdict };
}

/** Admin release: logged, reversible (quarantine again on the file). */
export async function release(ctx: AppContext, actor: Actor, scope: QuarantineScope, id: string): Promise<'ok' | 'not_found' | 'forbidden'> {
  const item = await getQuarantined(ctx, actor, scope, id);
  if (!item) return 'not_found';
  if (!item.canRelease) return 'forbidden';
  await withTenant(ctx.db, actor.tenantId, async (tx) => {
    await tx
      .updateTable('node')
      .set({
        security: 'released',
        status: 'ingesting',
        props: sql`props || jsonb_build_object('securityDecision', jsonb_build_object('action', 'release', 'from', 'quarantined', 'by', ${actor.userId || null}::text, 'at', now()))`,
        updated_at: new Date(),
      })
      .where('id', '=', id)
      .execute();
    await tx
      .insertInto('feedback')
      .values({
        id: newId(),
        tenant_id: actor.tenantId,
        user_id: actor.userId || null,
        target_type: 'node',
        target_id: id,
        verdict: 'released',
        note: `released from quarantine despite: ${[item.av?.signature ? `virus ${item.av.signature}` : '', ...item.flags].filter(Boolean).join(', ')}`.slice(0, 1000),
      })
      .execute();
    await ctx.queue.enqueuePipeline(tx, { tenantId: actor.tenantId, nodeId: id });
  });
  return 'ok';
}

/**
 * Deletes a blocked file for good: the node with its derivations (cascade) and, when nothing else
 * in the tenant uses the bytes, the tenant's blob record — which frees the owner's quota.
 * SPEC-GAP: the bytes stay in the content-addressed store (shared across tenants) until a GC sweep.
 */
export async function purge(ctx: AppContext, actor: Actor, scope: QuarantineScope, id: string): Promise<boolean> {
  const item = await getQuarantined(ctx, actor, scope, id);
  if (!item) return false;
  await withTenant(ctx.db, actor.tenantId, async (tx) => {
    await leaveCases(tx, actor, id);
    await tx.deleteFrom('node').where('id', '=', id).execute();
    if (item.sha256) {
      const used = await tx.selectFrom('node').select('id').where('blob_sha256', '=', item.sha256).executeTakeFirst();
      if (!used) await tx.deleteFrom('blob').where('sha256', '=', item.sha256).execute();
    }
    await tx
      .insertInto('feedback')
      .values({ id: newId(), tenant_id: actor.tenantId, user_id: actor.userId || null, target_type: 'node', target_id: id, verdict: 'purged', note: `deleted from quarantine: ${item.name} (${item.sha256 ?? ''})`.slice(0, 1000) })
      .execute();
  });
  return true;
}

/**
 * Admin export: the blocked file inside a password-protected ZIP, so no scanner, mail filter or
 * double click opens it by accident. The password is random, returned once and not stored; the
 * download is logged (feedback row: who, when, which file).
 */
export async function exportZip(ctx: AppContext, actor: Actor, scope: QuarantineScope, id: string): Promise<{ zip: Buffer; password: string; filename: string } | 'not_found' | 'forbidden'> {
  if (!scope.admin) return 'forbidden';
  const item = await getQuarantined(ctx, actor, scope, id);
  if (!item?.sha256) return 'not_found';
  const password = zipPassword();
  const zip = encryptedZip([{ name: item.name, data: new Uint8Array(await ctx.blobs.get(item.sha256)), date: item.receivedAt }], password);
  await withTenant(ctx.db, actor.tenantId, (tx) =>
    tx
      .insertInto('feedback')
      .values({ id: newId(), tenant_id: actor.tenantId, user_id: actor.userId || null, target_type: 'node', target_id: id, verdict: 'downloaded', note: `downloaded from quarantine as password ZIP: ${item.name} (${item.sha256})`.slice(0, 1000) })
      .execute(),
  );
  return { zip, password, filename: `${item.name.replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 100)}.zip` };
}
