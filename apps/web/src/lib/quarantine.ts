import type { QuarantineItem } from '../api';

/** Every reason the quarantine explains (security flags of packages/core plus a scanner hit). */
export const REASONS = [
  'virus',
  'executable',
  'script',
  'double_extension',
  'disguised_name',
  'mime_mismatch',
  'macro_document',
  'disk_image',
  'encrypted_archive',
  'zip_bomb',
  'nested_archive',
  'html_attachment',
  'malformed_archive',
] as const;
export type Reason = (typeof REASONS)[number] | 'other';

/** The reasons of a blocked file, most serious first: a scanner hit, then the flags in catalog order. */
export function reasonsOf(item: Pick<QuarantineItem, 'av' | 'flags'>): Reason[] {
  const out: Reason[] = item.av?.status === 'infected' ? ['virus'] : [];
  for (const r of REASONS) if (r !== 'virus' && item.flags.includes(r)) out.push(r);
  return out.length ? out : ['other'];
}

export interface QuarantineFilter {
  reason: Reason | 'all';
  source: QuarantineItem['source'] | 'all';
  /** Days back from now, or 0 for all time. */
  days: number;
}

export function filterQuarantine(items: QuarantineItem[], f: QuarantineFilter, now = Date.now()): QuarantineItem[] {
  return items.filter(
    (i) =>
      (f.reason === 'all' || reasonsOf(i).includes(f.reason)) &&
      (f.source === 'all' || i.source === f.source) &&
      (!f.days || now - new Date(i.receivedAt).getTime() <= f.days * 86_400_000),
  );
}
