/**
 * Virtual folders (tags as a faceted tree): a folder path such as `/ordner/arzt/2025` is an ordered
 * list of facets whose AND is the same filter the search uses (`#arzt 2025`). The order is only the
 * way the user went; `arzt/2025` and `2025/arzt` are the same set.
 */
import { periodRange, periodToken, type DateRange } from './query.js';

export type FolderFacet = { kind: 'tag'; name: string } | { kind: 'type'; key: string } | { kind: 'period'; range: DateRange; token: string };

export interface FolderFilter {
  tags: string[];
  types: string[];
  range?: DateRange;
}

/** One URL segment → facet: a year / month / quarter, `typ:key`, else a tag name (lower-case). */
export function parseFolderSegment(seg: string): FolderFacet | undefined {
  const s = seg.trim();
  if (!s) return undefined;
  const range = periodRange(s.replace(/^(q[1-4])-/i, '$1 '));
  if (range) return { kind: 'period', range, token: periodToken(range) ?? s };
  const type = /^(?:typ|type):([a-z_]+)$/i.exec(s);
  if (type) return { kind: 'type', key: type[1]!.toLowerCase() };
  return { kind: 'tag', name: s.toLowerCase() };
}

/** Facet → URL segment ("Q1 2025" → "Q1-2025"). */
export function facetSegment(f: FolderFacet): string {
  return f.kind === 'tag' ? f.name : f.kind === 'type' ? `typ:${f.key}` : f.token.replace(' ', '-');
}

/** The facets of a path, duplicates dropped; a later period replaces an earlier one (two years never AND). */
export function parseFolderPath(segs: string[]): FolderFacet[] {
  const out: FolderFacet[] = [];
  for (const seg of segs) {
    const f = parseFolderSegment(seg);
    if (!f) continue;
    if (f.kind === 'period') {
      const i = out.findIndex((x) => x.kind === 'period');
      if (i >= 0) out.splice(i, 1);
    }
    if (!out.some((x) => facetSegment(x) === facetSegment(f))) out.push(f);
  }
  return out;
}

/** The order-free filter of a path. */
export function folderFilter(facets: FolderFacet[]): FolderFilter {
  const range = facets.find((f): f is Extract<FolderFacet, { kind: 'period' }> => f.kind === 'period')?.range;
  return {
    tags: facets.flatMap((f) => (f.kind === 'tag' ? [f.name] : [])),
    types: facets.flatMap((f) => (f.kind === 'type' ? [f.key] : [])),
    ...(range ? { range } : {}),
  };
}

/** Search filters → facets (tags, then types, then the period), for "open as folder". */
export function facetsOf(p: { tags?: string[]; types?: string[]; range?: DateRange }): FolderFacet[] {
  const token = p.range ? periodToken(p.range) : undefined;
  return [
    ...(p.tags ?? []).map((name): FolderFacet => ({ kind: 'tag', name: name.toLowerCase() })),
    ...(p.types ?? []).map((key): FolderFacet => ({ kind: 'type', key })),
    ...(p.range && token ? [{ kind: 'period' as const, range: p.range, token }] : []),
  ];
}
