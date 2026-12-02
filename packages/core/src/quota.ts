/**
 * Per-user storage and document limits: the pure part (levels and what still fits). The counters
 * and the authoritative check live in the database (migration 0021); null always means unlimited.
 */

export interface QuotaUsage {
  usedBytes: number;
  usedDocs: number;
  maxBytes: number | null;
  maxDocs: number | null;
}

export type QuotaLevel = 'ok' | 'warn' | 'full';

/** From this share on, the UI warns. */
export const QUOTA_WARN_AT = 0.9;

export function quotaLevel(used: number, max: number | null): QuotaLevel {
  if (max === null) return 'ok';
  if (used >= max) return 'full';
  return used / max >= QUOTA_WARN_AT ? 'warn' : 'ok';
}

/** The worse level of both limits. */
export function quotaWorst(u: QuotaUsage): QuotaLevel {
  const levels = [quotaLevel(u.usedBytes, u.maxBytes), quotaLevel(u.usedDocs, u.maxDocs)];
  return levels.includes('full') ? 'full' : levels.includes('warn') ? 'warn' : 'ok';
}

/** What is left; null = unlimited. */
export function quotaRoom(u: QuotaUsage): { bytes: number | null; docs: number | null } {
  return {
    bytes: u.maxBytes === null ? null : Math.max(0, u.maxBytes - u.usedBytes),
    docs: u.maxDocs === null ? null : Math.max(0, u.maxDocs - u.usedDocs),
  };
}

/**
 * The items (in order) that fit into the room, each counting as one document plus its size. An
 * item too large for the remaining bytes is skipped, a smaller one after it may still fit.
 */
export function takeWithinRoom<T>(items: T[], sizeOf: (item: T) => number, room: { bytes: number | null; docs: number | null }): { take: T[]; dropped: number } {
  let bytes = room.bytes ?? Infinity;
  let docs = room.docs ?? Infinity;
  const take: T[] = [];
  for (const item of items) {
    const size = sizeOf(item);
    if (docs < 1 || size > bytes) continue;
    take.push(item);
    docs -= 1;
    bytes -= size;
  }
  return { take, dropped: items.length - take.length };
}
