import type { PageVersionInfo } from './pageApi';

/** Versions closer together than this, by the same author, read as one editing session. */
export const SESSION_GAP_MS = 5 * 60_000;

export type VersionSession = PageVersionInfo & { changes: number };

/**
 * Folds the autosave stream (newest first) into sessions for the history drawer: consecutive plain
 * edits by the same author less than five minutes apart show as their newest version with a count.
 * Restores and working copies always stand alone. The server keeps every version (append-only).
 */
export function groupSessions(versions: PageVersionInfo[]): VersionSession[] {
  const out: VersionSession[] = [];
  let lastAt = 0;
  for (const v of versions) {
    const at = Date.parse(v.created_at);
    const head = out[out.length - 1];
    if (head && head.origin === 'user' && v.origin === 'user' && head.author === v.author && lastAt - at < SESSION_GAP_MS) head.changes++;
    else out.push({ ...v, changes: 1 });
    lastAt = at;
  }
  return out;
}
