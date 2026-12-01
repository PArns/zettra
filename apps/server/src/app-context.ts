import { resolve } from 'node:path';
import { ModelRouter } from './ai/model-router.js';
import { FsBlobStore } from './blob/blob-store.js';
import { ensureDefaultTenant } from './bootstrap.js';
import type { Config } from './config.js';
import type { Actor, AppContext } from './context.js';
import { createDb } from './db/db.js';
import { migrate } from './db/migrate.js';
import { JobQueue } from './queue.js';
import { SecretBox } from './secrets.js';

/** Builds the shared context: migrates, bootstraps the default tenant, starts the queue. */
export async function createAppContext(config: Config): Promise<{ ctx: AppContext; actor: Actor; close: () => Promise<void> }> {
  const { db, pool } = createDb(config.DATABASE_URL);
  await migrate(pool, (m) => console.log(`[db] ${m}`));
  const queue = new JobQueue(config.DATABASE_URL);
  await queue.start(db);
  const ctx: AppContext = {
    config,
    db,
    blobs: new FsBlobStore(resolve(config.DATA_DIR)),
    router: new ModelRouter(config),
    queue,
    secrets: await SecretBox.load(config.ZETTRA_SECRET_KEY, config.DATA_DIR),
  };
  const actor = await ensureDefaultTenant(db);
  return {
    ctx,
    actor,
    close: async () => {
      await queue.stop();
      await db.destroy();
    },
  };
}
