/**
 * Reciprocal Rank Fusion (Cormack et al.) — merges ranked lists from different retrievers
 * (BM25 / full-text, vector, title) without having to normalise their scores.
 */

export interface RankedHit {
  id: string;
}

export interface FusedHit {
  id: string;
  score: number;
  /** 1-based rank per signal; missing when the signal did not return the id. */
  ranks: Record<string, number>;
}

export function reciprocalRankFusion(
  lists: Record<string, RankedHit[]>,
  options: { k?: number; weights?: Record<string, number> } = {},
): FusedHit[] {
  const k = options.k ?? 60;
  const byId = new Map<string, FusedHit>();
  for (const [signal, hits] of Object.entries(lists)) {
    const weight = options.weights?.[signal] ?? 1;
    const seen = new Set<string>();
    let rank = 0;
    for (const hit of hits) {
      // Lists may contain duplicates (e.g. several chunks of one node); count the best only.
      if (seen.has(hit.id)) continue;
      seen.add(hit.id);
      rank += 1;
      const entry = byId.get(hit.id) ?? { id: hit.id, score: 0, ranks: {} };
      entry.score += weight / (k + rank);
      entry.ranks[signal] = rank;
      byId.set(hit.id, entry);
    }
  }
  return [...byId.values()].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}
