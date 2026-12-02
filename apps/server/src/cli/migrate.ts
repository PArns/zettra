import { loadConfig } from '../config.js';
import { createDb } from '../db/db.js';
import { migrate } from '../db/migrate.js';

const config = loadConfig();
const { db, pool } = createDb(config.DATABASE_ADMIN_URL ?? config.DATABASE_URL, 1);
const applied = await migrate(pool, console.log);
console.log(applied.length ? `applied ${applied.length} migration(s)` : 'database is up to date');
await db.destroy();
