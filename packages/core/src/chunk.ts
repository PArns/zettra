/**
 * Splits extracted text into searchable chunks with a source anchor.
 * Paragraph-aware: prefers to cut at blank lines, then sentence ends, then whitespace.
 */

export interface PageText {
  /** 1-based page number; omit for sources without pages (mail, notes). */
  page?: number;
  text: string;
}

export interface ChunkAnchor {
  page?: number;
  /** Character offsets inside the page text. */
  from: number;
  to: number;
}

export interface Chunk {
  ord: number;
  text: string;
  anchor: ChunkAnchor;
}

export interface ChunkOptions {
  maxChars?: number;
  overlapChars?: number;
  minChars?: number;
}

const DEFAULTS: Required<ChunkOptions> = { maxChars: 1200, overlapChars: 150, minChars: 20 };

export function normalizeWhitespace(text: string): string {
  return text
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t\f\v ]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Finds the best cut position in `text` at or before `limit`, never before `floor`. */
function findCut(text: string, floor: number, limit: number): number {
  const window = text.slice(floor, limit);
  const candidates = [/\n\n(?![\s\S]*\n\n)/, /[.!?:;]\s(?![\s\S]*[.!?:;]\s)/, /\s(?![\s\S]*\s)/];
  for (const re of candidates) {
    const m = re.exec(window);
    if (m && m.index > 0) return floor + m.index + m[0].length;
  }
  return limit;
}

export function chunkText(text: string, options: ChunkOptions = {}): Array<Omit<Chunk, 'ord'>> {
  const { maxChars, overlapChars, minChars } = { ...DEFAULTS, ...options };
  if (overlapChars >= maxChars) throw new Error('overlapChars must be smaller than maxChars');
  const clean = normalizeWhitespace(text);
  if (clean.length === 0) return [];
  if (clean.length <= maxChars) return [{ text: clean, anchor: { from: 0, to: clean.length } }];

  const out: Array<Omit<Chunk, 'ord'>> = [];
  let start = 0;
  while (start < clean.length) {
    const limit = Math.min(start + maxChars, clean.length);
    const end = limit === clean.length ? limit : findCut(clean, start + Math.floor(maxChars / 2), limit);
    const piece = clean.slice(start, end).trim();
    if (piece.length >= minChars || out.length === 0) {
      out.push({ text: piece, anchor: { from: start, to: end } });
    } else if (out.length > 0) {
      // Fold a tiny tail into the previous chunk instead of emitting noise.
      const prev = out[out.length - 1]!;
      prev.text = `${prev.text} ${piece}`.trim();
      prev.anchor.to = end;
    }
    if (end >= clean.length) break;
    // Step back for overlap, but always make progress.
    const next = end - overlapChars;
    start = next > start ? next : end;
    // Align the overlap start to a word boundary.
    const ws = clean.indexOf(' ', start);
    if (ws !== -1 && ws < end) start = ws + 1;
  }
  return out;
}

/** Chunks a multi-page document; ordinals are global, anchors keep the page. */
export function chunkPages(pages: PageText[], options: ChunkOptions = {}): Chunk[] {
  const out: Chunk[] = [];
  for (const p of pages) {
    for (const c of chunkText(p.text, options)) {
      out.push({
        ord: out.length,
        text: c.text,
        anchor: p.page === undefined ? c.anchor : { ...c.anchor, page: p.page },
      });
    }
  }
  return out;
}
