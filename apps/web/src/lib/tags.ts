import { DOC_TYPE_WORDS, formatSearchQuery, parseSearchQuery, periodToken } from '@zettra/core/query';
import type { SearchFilters } from '../api';

/**
 * Tags as chips, folders and search filters on the client: the same mapping in both directions
 * (`@zettra/core` folder/query), so a folder path opens as search chips and back.
 */

/** `/ordner/arzt/2025` for segments ["arzt", "2025"]. */
export const folderUrl = (segments: string[]) => `/ordner${segments.map((s) => `/${encodeURIComponent(s)}`).join('')}`;

export const searchUrl = (q: string) => `/search?q=${encodeURIComponent(q)}`;

/** The token for a tag name: `#arzt`, or `#"steuer 2025"` with spaces. */
export const tagToken = (name: string) => formatSearchQuery({ tags: [name.toLowerCase()] });

/** A period as its chip label ("2025", "2025-03", "Q1 2025"), or "from – to" for any other range. */
export function rangeLabel(r: { from: string; to: string }): string {
  return periodToken(r) ?? `${r.from} – ${r.to}`;
}

/** Search chips → folder segments (tags by name, types as typ:key, the period when it is one). */
export function filtersToSegments(f: SearchFilters): string[] {
  const token = f.range ? periodToken(f.range) : undefined;
  return [...f.tags.filter((t) => t.ids.length).map((t) => t.name), ...f.types.map((k) => `typ:${k}`), ...(token ? [token.replace(' ', '-')] : [])];
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The query without one chip: its `#tag` / `typ:` token or type word goes; the period is re-read without it. */
export function withoutChip(q: string, chip: { kind: 'tag'; name: string } | { kind: 'type'; key: string } | { kind: 'period' }, bareTags: string[] = []): string {
  if (chip.kind === 'tag') return q.replace(new RegExp(`(^|\\s)#(?:"${escape(chip.name)}"|${escape(chip.name)})(?=\\s|$)`, 'iu'), '$1').replace(/\s+/g, ' ').trim();
  if (chip.kind === 'type') {
    const words = [`typ:${chip.key}`, `type:${chip.key}`, ...(DOC_TYPE_WORDS[chip.key] ?? [])].map(escape).join('|');
    return q.replace(new RegExp(`(^|\\s)(?:${words})(?=\\s|$)`, 'giu'), '$1').replace(/\s+/g, ' ').trim();
  }
  const p = parseSearchQuery(q, new Date(), { tagNames: bareTags });
  // Bare tag words stay words (they are read as tags again on the server).
  return formatSearchQuery({ terms: [...p.terms, ...(p.bareTags ?? [])], tags: (p.tags ?? []).filter((t) => !(p.bareTags ?? []).includes(t)), types: p.types ?? [] });
}
