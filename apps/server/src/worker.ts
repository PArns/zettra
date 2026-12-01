import { mkdir, readdir, readFile, rename, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { Actor, AppContext } from './context.js';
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
  const stopFolder = ctx.config.INBOX_DIR ? startFolderWatcher(ctx, actor, ctx.config.INBOX_DIR) : () => {};
  const stopWatcher = () => {
    stopFolder();
    if (syncTimer) clearInterval(syncTimer);
  };
  console.log(`[worker] processing "${PIPELINE_QUEUE}"${ctx.config.INBOX_DIR ? `, watching ${ctx.config.INBOX_DIR}` : ''}`);
  return stopWatcher;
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
