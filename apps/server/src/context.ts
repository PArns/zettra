import type { BlobStore } from './blob/blob-store.js';
import type { ModelRouter } from './ai/model-router.js';
import type { Config } from './config.js';
import type { Db } from './db/db.js';
import type { JobQueue } from './queue.js';
import type { SecretBox } from './secrets.js';
import type { Platform } from './services/platform.js';
import type { ClamAv } from './security/clamav.js';

/** Everything a service needs; built once in main.ts and passed down explicitly. */
export interface AppContext {
  config: Config;
  db: Db;
  blobs: BlobStore;
  router: ModelRouter;
  queue: JobQueue;
  secrets: SecretBox;
  platform: Platform;
  /** Virus scanner, when CLAMAV_HOST is set. */
  av?: ClamAv;
}

/** The tenant/user/space a request or job acts for. */
export interface Actor {
  tenantId: string;
  userId: string;
  spaceId: string;
}
