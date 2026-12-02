import { mkdtemp, readdir, symlink, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { readRegularFile, startFolderWatcher } from '../src/worker.js';
import { setupTestApp } from './helpers.js';

// Audit M4: the folder watcher followed symlinks, so a link dropped into INBOX_DIR ingested any
// file the server can read (the secret key, /etc/passwd) into the tenant.
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('sec_folder'));
});
afterAll(async () => {
  await close?.();
});

const old = new Date(Date.now() - 60_000);

describe('M4: the folder watcher reads regular files only', () => {
  it('ingests a dropped file but not a symlink to a file outside the inbox', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'zettra-secret-'));
    const inbox = await mkdtemp(join(tmpdir(), 'zettra-inbox-'));
    await writeFile(join(outside, 'secret.key'), 'TOP-SECRET-KEY-MATERIAL');
    await symlink(join(outside, 'secret.key'), join(inbox, 'innocent.txt'));
    await writeFile(join(inbox, 'letter.txt'), 'Ein ganz normaler Brief');
    await utimes(join(inbox, 'letter.txt'), old, old);

    const stop = startFolderWatcher(ctx, actor, inbox, 200);
    await new Promise((r) => setTimeout(r, 1500));
    stop();

    const names = await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('original_name').where('source', '=', 'folder').execute());
    expect(names.map((n) => n.original_name)).toEqual(['letter.txt']);
    expect(await readdir(inbox)).toContain('innocent.txt'); // left alone, not moved or read
  });

  it('readRegularFile refuses a symlink even when it is handed one (O_NOFOLLOW)', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'zettra-nofollow-'));
    await writeFile(join(dir, 'real'), 'x');
    await symlink(join(dir, 'real'), join(dir, 'link'));
    const { ino } = await import('node:fs/promises').then((fs) => fs.stat(join(dir, 'real')));
    expect(await readRegularFile(join(dir, 'link'), ino)).toBeUndefined();
    expect(await readRegularFile(join(dir, 'real'), ino)).toBeDefined();
  });
});
