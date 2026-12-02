import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor, AppContext } from './context.js';
import { sql } from 'kysely';
import { withTenant, asSystem } from './db/db.js';
import { quotaError, roomFor } from './services/quota.js';
import { backfillCases } from './services/cases.js';
import { runPipeline } from './pipeline/pipeline.js';
import { MENTIONERS_QUEUE, PIPELINE_QUEUE, TAG_SCAN_QUEUE, type PipelineJob, type TagScanJob } from './queue.js';
import { scanTag } from './services/tags.js';
import { reindexMentioners } from './services/pages.js';
import { ingest } from './services/ingest.js';
import { enqueueAllSyncs, SYNC_QUEUE, syncAccount, type SyncJob } from './connectors/sync.js';

export async function startWorker(ctx: AppContext, actor: Actor): Promise<() => void> {
  await ctx.queue.boss.work<PipelineJob>(PIPELINE_QUEUE, { batchSize: 1, localConcurrency: 2 }, async ([job]) => {
    if (!job) return;
    const outcome = await runPipeline(ctx, job.data.tenantId, job.data.nodeId, job.data.force ?? false);
    return outcome;
  });
  await ctx.queue.boss.work<PipelineJob>(MENTIONERS_QUEUE, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    return { pages: await reindexMentioners(ctx, job.data.tenantId, job.data.nodeId) };
  });
  await ctx.queue.boss.work<TagScanJob>(TAG_SCAN_QUEUE, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    return scanTag(ctx, { tenantId: job.data.tenantId, userId: job.data.userId, spaceId: job.data.spaceId }, job.data.tagId);
  });
  await ctx.queue.boss.work<SyncJob>(SYNC_QUEUE, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    // A system actor of the job's tenant: syncAccount runs as the account's owner (or, shared, as
    // the tenant's first person).
    return syncAccount(ctx, { tenantId: job.data.tenantId, userId: '', spaceId: '' }, job.data.accountId);
  });
  // Mail + calendar: periodic sync of all enabled accounts (pg-boss singleton per account).
  const minutes = ctx.config.SYNC_INTERVAL_MIN;
  const syncTimer = minutes > 0 ? setInterval(() => void enqueueAllSyncs(ctx).catch((e) => console.error('[sync]', e)), minutes * 60_000) : undefined;
  if (minutes > 0) void enqueueAllSyncs(ctx).catch((e) => console.error('[sync]', e));
  void enqueueUnscanned(ctx).catch((e) => console.error('[security]', e));
  // Cases for content that existed before cases did — once per tenant.
  void backfillCases(ctx).catch((e) => console.error('[cases]', e));
  const stopFolder = ctx.config.INBOX_DIR ? startFolderWatcher(ctx, actor, ctx.config.INBOX_DIR) : () => {};
  const stopWatcher = () => {
    stopFolder();
    if (syncTimer) clearInterval(syncTimer);
  };
  console.log(`[worker] processing "${PIPELINE_QUEUE}"${ctx.config.INBOX_DIR ? `, watching ${ctx.config.INBOX_DIR}` : ''}`);
  return stopWatcher;
}

/**
 * Files stored before the security gate existed (or while scanning was off) are run through it
 * once: a normal, non-forced pipeline run reuses their extraction and only adds the scan.
 */
export async function enqueueUnscanned(ctx: AppContext, perTenant = 2000): Promise<number> {
  const tenants = await ctx.db.selectFrom('tenant').select('id').execute();
  let total = 0;
  for (const t of tenants) {
    total += await withTenant(ctx.db, asSystem(t.id), async (tx) => {
      const rows = await tx
        .selectFrom('node')
        .select('id')
        .where('security', '=', 'unscanned')
        .where('status', 'in', ['ready', 'failed'])
        .where('deleted_at', 'is', null)
        .limit(perTenant)
        .execute();
      for (const r of rows) await ctx.queue.enqueuePipeline(tx, { tenantId: t.id, nodeId: r.id });
      return rows.length;
    });
  }
  if (total) console.log(`[security] scanning ${total} earlier file(s)`);
  return total;
}

/** Why a file in the watched folder waits. */
export type WatchState = 'quota_bytes' | 'quota_docs' | 'error';
export interface WatchEntry {
  state: WatchState;
  attempts: number;
  nextAt: number;
}

/**
 * The next try for a file that could not be ingested: exponential back-off (5 s, 10 s, 20 s …,
 * capped at 15 min) per file, restarting when the reason changes. `log` is true only when the
 * file's state changed, so a full quota writes one line per file, not one every 5 seconds.
 */
export function nextRetry(prev: WatchEntry | undefined, state: WatchState, now: number, baseMs = 5000, capMs = 15 * 60_000): { entry: WatchEntry; log: boolean } {
  const attempts = prev?.state === state ? prev.attempts + 1 : 1;
  return { entry: { state, attempts, nextAt: now + Math.min(capMs, baseMs * 2 ** (attempts - 1)) }, log: prev?.state !== state };
}

type Room = { bytes: number | null; docs: number | null };
/** More room than before (a delete/purge, a raised or removed limit); null = unlimited. */
export function roomGrew(before: Room, now: Room): boolean {
  const more = (b: number | null, n: number | null) => (n === null ? b !== null : b !== null && n > b);
  return more(before.bytes, now.bytes) || more(before.docs, now.docs);
}

/** The folder inbox's warning as the Verbindungen page shows it (like a connector's quota block). */
export interface FolderWatchStatus {
  blocked: 'bytes' | 'docs' | null;
  /** Files waiting for room (quota) or failing (error). */
  waiting: number;
  failing: number;
}

export function watchStatus(entries: Iterable<WatchEntry>): FolderWatchStatus {
  const list = [...entries];
  const quota = list.filter((e) => e.state !== 'error');
  return {
    blocked: quota.some((e) => e.state === 'quota_bytes') ? 'bytes' : quota.length ? 'docs' : null,
    waiting: quota.length,
    failing: list.length - quota.length,
  };
}

/**
 * Watched drop-box folder (scanner scan-to-folder, synced folders). Files are ingested once they
 * stopped changing and are then moved to `.processed/YYYY-MM-DD/`. A file that cannot be stored
 * (quota, error) stays and is retried with back-off; the reason is kept in the tenant settings
 * (`folderWatch`) for the Verbindungen page, written only when it changes.
 */
/**
 * Reads a dropped file without following symlinks: O_NOFOLLOW on open, and the opened file must
 * be the regular file lstat saw (same inode), so a swap between lstat and open is caught.
 */
export async function readRegularFile(path: string, ino: number): Promise<Uint8Array | undefined> {
  const fh = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW).catch(() => undefined);
  if (!fh) return undefined;
  try {
    const st = await fh.stat();
    if (!st.isFile() || st.ino !== ino) return undefined;
    return new Uint8Array(await fh.readFile());
  } finally {
    await fh.close();
  }
}

/** `.processed/YYYY-MM-DD` below the inbox — refused when any part of it is a symlink (no writes outside INBOX_DIR). */
async function processedDir(dir: string): Promise<string> {
  const parts = ['.processed', new Date().toISOString().slice(0, 10)];
  let at = dir;
  for (const part of parts) {
    at = join(at, part);
    await mkdir(at).catch((err: NodeJS.ErrnoException) => {
      if (err.code !== 'EEXIST') throw err;
    });
    if (!(await lstat(at)).isDirectory()) throw new Error(`${at} is not a directory (symlink?)`);
  }
  return at;
}

export function startFolderWatcher(ctx: AppContext, actor: Actor, dir: string, intervalMs = 5000, backoffMs = intervalMs): () => void {
  let running = false;
  const pending = new Map<string, WatchEntry>();
  let published = '';
  const publish = async () => {
    const status = JSON.stringify(watchStatus(pending.values()));
    if (status === published) return;
    published = status;
    await ctx.db
      .updateTable('tenant')
      .set({ settings: sql`settings || jsonb_build_object('folderWatch', ${status}::jsonb)` })
      .where('id', '=', actor.tenantId)
      .execute();
  };
  // Room when a file last hit the quota: once it grows, waiting files are tried right away instead
  // of after their back-off (up to 15 min). One small query per tick, only while files wait.
  let room: Room | undefined;
  const checkRoom = async () => {
    const waiting = [...pending.values()].filter((e) => e.state !== 'error');
    if (!waiting.length) return void (room = undefined);
    const now = await roomFor(ctx, actor);
    if (room && roomGrew(room, now)) for (const e of waiting) e.nextAt = 0;
    room = now;
  };
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await mkdir(dir, { recursive: true });
      await checkRoom();
      const names = await readdir(dir);
      for (const name of pending.keys()) if (!names.includes(name)) pending.delete(name); // removed by hand
      for (const name of names) {
        if (name.startsWith('.') || name.endsWith('.tmp') || name.endsWith('.part')) continue;
        if ((pending.get(name)?.nextAt ?? 0) > Date.now()) continue;
        const path = join(dir, name);
        // lstat: a symlink is not a file here (it could point at /etc/passwd or the secret key).
        const info = await lstat(path).catch(() => undefined);
        if (!info?.isFile() || Date.now() - info.mtimeMs < 3000) continue;
        try {
          const bytes = await readRegularFile(path, info.ino);
          if (!bytes) continue;
          await ingest(ctx, actor, { bytes, filename: name, source: 'folder', sourceRef: undefined });
          const target = await processedDir(dir);
          await rename(path, join(target, `${Date.now()}-${name}`));
          pending.delete(name);
          console.log(`[watcher] ingested ${name}`);
        } catch (err) {
          const q = quotaError(err);
          const { entry, log } = nextRetry(pending.get(name), q ? (q.limit === 'bytes' ? 'quota_bytes' : 'quota_docs') : 'error', Date.now(), backoffMs);
          pending.set(name, entry);
          if (q) room = await roomFor(ctx, actor);
          if (log) console.warn(`[watcher] ${name} waits (${entry.state}${q ? '' : `: ${(err as Error).message}`}); retrying with back-off`);
        }
      }
      await publish();
    } catch (err) {
      console.error('[watcher]', err);
    } finally {
      running = false;
    }
  };
  const timer = setInterval(tick, intervalMs);
  void tick();
  return () => clearInterval(timer);
}
