import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor, AppContext } from './context.js';
import { withTenant } from './db/db.js';
import { rebuildCases } from './services/cases.js';

async function firstActor(ctx: AppContext, tenantId: string): Promise<Actor> {
  return withTenant(ctx.db, tenantId, async (tx) => {
    const user = await tx.selectFrom('app_user').select('id').orderBy('created_at').limit(1).executeTakeFirstOrThrow();
    const space = await tx.selectFrom('space').select('id').orderBy('created_at').limit(1).executeTakeFirstOrThrow();
    return { tenantId, userId: user.id, spaceId: space.id };
  });
}
import { runPipeline } from './pipeline/pipeline.js';
import { PIPELINE_QUEUE, type PipelineJob } from './queue.js';
import { ingest } from './services/ingest.js';
import { enqueueAllSyncs, SYNC_QUEUE, syncAccount, type SyncJob } from './connectors/sync.js';

export async function startWorker(ctx: AppContext, actor: Actor): Promise<() => void> {
  await ctx.queue.boss.work<PipelineJob>(PIPELINE_QUEUE, { batchSize: 1, localConcurrency: 2 }, async ([job]) => {
    if (!job) return;
    const outcome = await runPipeline(ctx, job.data.tenantId, job.data.nodeId, job.data.force ?? false);
    return outcome;
  });
  await ctx.queue.boss.work<SyncJob>(SYNC_QUEUE, { batchSize: 1 }, async ([job]) => {
    if (!job) return;
    return syncAccount(ctx, { ...actor, tenantId: job.data.tenantId }, job.data.accountId);
  });
  // Mail + calendar: periodic sync of all enabled accounts (pg-boss singleton per account).
  const minutes = ctx.config.SYNC_INTERVAL_MIN;
  const syncTimer = minutes > 0 ? setInterval(() => void enqueueAllSyncs(ctx, actor).catch((e) => console.error('[sync]', e)), minutes * 60_000) : undefined;
  if (minutes > 0) void enqueueAllSyncs(ctx, actor).catch((e) => console.error('[sync]', e));
  void enqueueUnscanned(ctx).catch((e) => console.error('[security]', e));
  // Cases for content that existed before cases did (cheap when nothing is missing).
  void (async () => {
    for (const t of await ctx.db.selectFrom('tenant').select('id').execute()) {
      const n = await rebuildCases(ctx, { ...actor, tenantId: t.id, ...(t.id === actor.tenantId ? {} : await firstActor(ctx, t.id)) });
      if (n) console.log(`[cases] assembled ${n} case(s) for tenant ${t.id}`);
    }
  })().catch((e) => console.error('[cases]', e));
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
    total += await withTenant(ctx.db, t.id, async (tx) => {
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

/**
 * Watched drop-box folder (scanner scan-to-folder, synced folders). Files are ingested once they
 * stopped changing and are then moved to `.processed/YYYY-MM-DD/`.
 */
export function startFolderWatcher(ctx: AppContext, actor: Actor, dir: string, intervalMs = 5000): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await mkdir(dir, { recursive: true });
      for (const name of await readdir(dir)) {
        if (name.startsWith('.') || name.endsWith('.tmp') || name.endsWith('.part')) continue;
        const path = join(dir, name);
        const info = await stat(path).catch(() => undefined);
        if (!info?.isFile() || Date.now() - info.mtimeMs < 3000) continue;
        const bytes = new Uint8Array(await readFile(path));
        await ingest(ctx, actor, { bytes, filename: name, source: 'folder', sourceRef: undefined });
        const target = join(dir, '.processed', new Date().toISOString().slice(0, 10));
        await mkdir(target, { recursive: true });
        await rename(path, join(target, `${Date.now()}-${name}`));
        console.log(`[watcher] ingested ${name}`);
      }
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
