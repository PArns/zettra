/**
 * Demo data for the first tenant (see services/demo.ts). Runs once; --force adds it again.
 *
 *   pnpm --filter @zettra/server seed
 */
import { createAppContext } from '../app-context.js';
import { loadConfig } from '../config.js';
import { createDb } from '../db/db.js';
import { migrate } from '../db/migrate.js';
import { seedDemo } from '../services/demo.js';

const config = loadConfig();
// (createAppContext migrates as well; kept for the separate migration connection without an admin URL.)
const { db: migrationDb, pool } = createDb(config.DATABASE_ADMIN_URL ?? config.DATABASE_URL, 1);
await migrate(pool, () => {});
await migrationDb.destroy();

const { ctx, actor, close } = await createAppContext(config);
const r = await seedDemo(ctx, actor, { force: process.argv.includes('--force') });
console.log(r.skipped ? '[seed] demo data already present (use --force to add it again)' : `[seed] ${r.items} items ingested and processed`);
await close();
