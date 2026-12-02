import { DOC_TYPE_WORDS, formatSearchQuery, parseSearchQuery, periodToken } from '@zettra/core/query';
import type { SearchFilters } from '../api';
import { intlLocale } from '../i18n';
import { formatMoney } from './format';

/**
 * Tags as chips, folders and search filters on the client: the same mapping in both directions
 * (`@zettra/core` folder/query), so a folder path opens as search chips and back.
 */

/** `/ordner/arzt/2025` for segments ["arzt", "2025"]. */
export const folderUrl = (segments: string[]) => `/ordner${segments.map((s) => `/${encodeURIComponent(s)}`).join('')}`;

export const searchUrl = (q: string) => `/search?q=${encodeURIComponent(q)}`;

/** The token for a tag name: `#arzt`, or `#"steuer 2025"` with spaces. */
export const tagToken = (name: string) => formatSearchQuery({ tags: [name.toLowerCase()] });

/** A period as people say it: "2025", "Dezember 2026", "Q1 2025", else "1. Dez. – 7. Dez. 2026". */
export function rangeLabel(r: { from: string; to: string }): string {
  const token = periodToken(r);
  const at = (iso: string) => new Date(`${iso}T12:00:00Z`);
  if (token && /^\d{4}-\d{2}$/.test(token)) return new Intl.DateTimeFormat(intlLocale(), { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(at(r.from));
  if (token) return token;
  const last = new Date(at(r.to).getTime() - 86_400_000);
  const f = new Intl.DateTimeFormat(intlLocale(), { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
  return f.formatRange ? f.formatRange(at(r.from), last) : `${f.format(at(r.from))} – ${f.format(last)}`;
}

/** Money per currency, never converted: "373,85 € · 12,00 $". */
export function sumsLabel(sums: Array<{ currency: string; amount: number }>): string {
  return sums.map((x) => formatMoney(x.amount, x.currency)).join(' · ');
}

/** Search chips → folder segments (tags by name, types as typ:key, the period when it is one). */
export function filtersToSegments(f: SearchFilters): string[] {
  const token = f.range ? periodToken(f.range) : undefined;
  // A tag whose name would read as a year, a type or a path goes by id.
  const seg = (t: SearchFilters['tags'][number]) => (t.ids.length === 1 && (/\//.test(t.name) || /^(?:typ|type):/i.test(t.name) || /^(?:19|20)\d{2}(?:-\d{2})?$/.test(t.name)) ? t.ids[0]! : t.name);
  return [...f.tags.filter((t) => t.ids.length).map(seg), ...f.types.map((k) => `typ:${k}`), ...(token ? [token.replace(' ', '-')] : [])];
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
