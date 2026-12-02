import type { QuotaLevel, Usage } from '../api';

/**
 * Storage and document limits in the UI. Sizes are decimal (1 GB = 10⁹ bytes), like the file
 * managers people compare with. The warning levels come from the server (core `quotaLevel`).
 */

const UNITS = [
  [1e12, 'terabyte'],
  [1e9, 'gigabyte'],
  [1e6, 'megabyte'],
  [1e3, 'kilobyte'],
] as const;

/** "3,2 GB", "850 MB", "12 kB", "0 kB". */
export function formatBytes(n: number, tag: string): string {
  const [size, unit] = UNITS.find(([s]) => n >= s) ?? UNITS[3];
  const value = n / size;
  return new Intl.NumberFormat(tag, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: value < 10 && size > 1e3 ? 1 : 0 }).format(value);
}

/** Share of the limit for the meter bar, 0…1; 0 when unlimited. */
export function usageShare(used: number, max: number | null): number {
  if (max === null) return 0;
  if (max === 0) return 1;
  return Math.min(1, used / max);
}

export function worstLevel(u: Pick<Usage, 'levels'>): QuotaLevel {
  const l = [u.levels.bytes, u.levels.docs];
  return l.includes('full') ? 'full' : l.includes('warn') ? 'warn' : 'ok';
}

/** Admin input in GB ("5", "2,5", "" = unlimited) → bytes; undefined when not a number. */
export function parseGb(input: string): number | null | undefined {
  const s = input.trim().replace(',', '.');
  if (s === '') return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e9) : undefined;
}

/** Bytes as a GB value for the admin field, in the locale's decimal style ("2,5"). */
export function gbOf(bytes: number | null, tag: string): string {
  return bytes === null ? '' : new Intl.NumberFormat(tag, { maximumFractionDigits: 3, useGrouping: false }).format(bytes / 1e9);
}
