import { ImapFlow } from 'imapflow';
import type { Actor, AppContext } from '../context.js';
import { withTenant } from '../db/db.js';
import { ingest } from '../services/ingest.js';
import { quotaError } from '../services/quota.js';
import { imapConfig, saveSyncState, type AccountRow } from './accounts.js';
import { imapTarget } from '../security/net-guard.js';

interface FolderCursor {
  uidValidity: string;
  lastUid: number;
}

export interface ImapSyncResult {
  imported: number;
  skipped: number;
  folders: Record<string, { imported: number; lastUid: number }>;
  /** Set when the owner's storage or document limit stopped the import (a warning, not an error). */
  quotaBlocked?: 'bytes' | 'docs';
}

/**
 * Incremental IMAP sync (read-only, invariant 11): per folder we remember UIDVALIDITY and the last
 * imported UID. The first run imports `sinceDays` back; later runs fetch only new UIDs. Every
 * message goes through the Briefkasten like an uploaded .eml (attachments, people, threads,
 * tasks, domain) and is deduplicated by Message-ID across folders and accounts.
 */
export async function syncImap(ctx: AppContext, actor: Actor, account: AccountRow, opts: { maxMessages?: number } = {}): Promise<ImapSyncResult> {
  const cfg = imapConfig.parse(account.config);
  if (!account.secret_ref) throw new Error('no password stored for this account');
  const client = new ImapFlow({
    ...(await imapTarget(cfg.host, cfg.port)),
    secure: cfg.secure,
    auth: { user: cfg.user, pass: ctx.secrets.decrypt(account.secret_ref, `account:${account.id}`) },
    logger: false,
    // Self-signed certificates are common on home servers; still encrypted, just not verified.
    tls: { rejectUnauthorized: process.env.ZETTRA_IMAP_INSECURE_TLS === '1' ? false : true },
  });
  const cursor = { ...(account.cursor as { folders?: Record<string, FolderCursor> }) };
  const folders: Record<string, FolderCursor> = { ...(cursor.folders ?? {}) };
  const result: ImapSyncResult = { imported: 0, skipped: 0, folders: {} };
  const budget = opts.maxMessages ?? 500;

  await client.connect();
  try {
    for (const folder of cfg.folders) {
      if (result.quotaBlocked) break;
      const lock = await client.getMailboxLock(folder);
      try {
        const box = client.mailbox;
        if (!box) continue;
        const validity = String(box.uidValidity);
        let state = folders[folder];
        if (!state || state.uidValidity !== validity) state = { uidValidity: validity, lastUid: 0 };

        let uids: number[];
        if (state.lastUid === 0) {
          const since = new Date(Date.now() - cfg.sinceDays * 86400000);
          uids = ((await client.search({ since }, { uid: true })) || []) as number[];
        } else {
          uids = ((await client.search({ uid: `${state.lastUid + 1}:*` }, { uid: true })) || []) as number[];
          uids = uids.filter((u) => u > state!.lastUid);
        }
        uids.sort((a, b) => a - b);
        let imported = 0;
        for (const uid of uids) {
          if (result.imported + result.skipped >= budget) break;
          const msg = await client.fetchOne(String(uid), { uid: true, source: true, envelope: true }, { uid: true });
          if (!msg || !msg.source) continue;
          const messageId = msg.envelope?.messageId?.trim();
          const known = messageId
            ? await withTenant(ctx.db, actor, (tx) =>
                tx.selectFrom('node').select('id').where('type', '=', 'email').where('source_ref', '=', messageId).where('deleted_at', 'is', null).executeTakeFirst(),
              )
            : undefined;
          if (known) {
            result.skipped++;
          } else {
            try {
              await ingest(ctx, actor, {
                bytes: new Uint8Array(msg.source),
                filename: `${(msg.envelope?.subject ?? 'mail').slice(0, 80).replace(/[\\/:*?"<>|]/g, '_')}.eml`,
                mime: 'message/rfc822',
                source: `imap:${account.id}`,
                ...(messageId ? { sourceRef: messageId } : {}),
                type: 'email',
                props: { accountId: account.id, folder },
              });
            } catch (err) {
              const q = quotaError(err);
              if (!q) throw err;
              // Limit reached: stop here without moving the cursor, so these mails come in once there is room.
              result.quotaBlocked = q.limit;
              break;
            }
            result.imported++;
            imported++;
          }
          state.lastUid = Math.max(state.lastUid, uid);
          folders[folder] = state;
        }
        folders[folder] = state;
        result.folders[folder] = { imported, lastUid: state.lastUid };
      } finally {
        lock.release();
      }
    }
  } finally {
    await client.logout().catch(() => {});
    await saveSyncState(ctx, actor, account.id, { ...cursor, folders, stats: { lastImported: result.imported, lastSkipped: result.skipped, ...(result.quotaBlocked ? { quotaBlocked: result.quotaBlocked } : {}) } }, null);
  }
  return result;
}
