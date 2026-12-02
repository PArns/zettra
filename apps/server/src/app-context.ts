import { resolve } from 'node:path';
import { ModelRouter } from './ai/model-router.js';
import { FsBlobStore } from './blob/blob-store.js';
import { ensureDefaultTenant } from './bootstrap.js';
import type { Config } from './config.js';
import type { Actor, AppContext } from './context.js';
import { createDb } from './db/db.js';
import { migrate } from './db/migrate.js';
import { provisionAppRole } from './db/provision.js';
import { JobQueue } from './queue.js';
import { SecretBox } from './secrets.js';
import { costUsd, Platform } from './services/platform.js';
import { ClamAv } from './security/clamav.js';

/** Builds the shared context: migrates, bootstraps the default tenant, starts the queue. */
export async function createAppContext(config: Config): Promise<{ ctx: AppContext; actor: Actor; close: () => Promise<void> }> {
  if (config.DATABASE_ADMIN_URL) {
    // Migrations and the runtime role need the admin connection; the server runs without it.
    const admin = createDb(config.DATABASE_ADMIN_URL, 1);
    try {
      await migrate(admin.pool, (m) => console.log(`[db] ${m}`));
      await JobQueue.install(admin.pool);
      await provisionAppRole(admin.pool, config.DATABASE_URL);
    } finally {
      await admin.pool.end(); // (kysely's destroy() only ends a pool it has used itself)
    }
  }
  const { db, pool } = createDb(config.DATABASE_URL);
  if (!config.DATABASE_ADMIN_URL) await migrate(pool, (m) => console.log(`[db] ${m}`));
  const queue = new JobQueue(config.DATABASE_URL);
  await queue.start(db);
  const secrets = await SecretBox.load(config.ZETTRA_SECRET_KEY, config.DATA_DIR);
  const router = new ModelRouter(config);
  const actor = await ensureDefaultTenant(db);
  const platform = new Platform(db, secrets, config);
  await platform.start();
  router.setCloud({
    ready: () => platform.cloudReady(),
    anthropicKey: () => platform.anthropicKey(),
    modelFor: (purpose) => platform.modelFor(purpose),
    checkBudget: (tenantId) => platform.checkBudget(tenantId),
    costUsd,
  });
  const ctx: AppContext = {
    config,
    db,
    blobs: new FsBlobStore(resolve(config.DATA_DIR)),
    router,
    queue,
    secrets,
    platform,
    ...(config.CLAMAV_HOST ? { av: new ClamAv(config.CLAMAV_HOST, config.CLAMAV_PORT) } : {}),
  };
  return {
    ctx,
    actor,
    close: async () => {
      platform.stop();
      await queue.stop();
      await db.destroy();
    },
  };
}
