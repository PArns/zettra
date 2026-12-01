/** Pure helpers for the document viewer: zoom, paging, search hits, CSV. No DOM. */

export const MIN_ZOOM = 0.25;
export const MAX_ZOOM = 5;
const STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2, 2.5, 3, 4, 5];

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
export const clampZoom = (z: number) => clamp(z, MIN_ZOOM, MAX_ZOOM);

/** The next zoom step above (dir 1) or below (dir -1) the current scale; off-step scales snap to the neighbour. */
export function nextZoom(scale: number, dir: 1 | -1): number {
  const eps = 1e-3;
  if (dir > 0) return STEPS.find((s) => s > scale + eps) ?? MAX_ZOOM;
  return [...STEPS].reverse().find((s) => s < scale - eps) ?? MIN_ZOOM;
}

/** A page number typed or stepped into a document of `total` pages, kept within 1…total. */
export function clampPage(n: number, total: number): number {
  if (total < 1) return 1;
  if (!Number.isFinite(n)) return 1;
  return clamp(Math.round(n), 1, total);
}

export type FitMode = 'width' | 'page';

/** Scale that fits a page (in PDF points at scale 1) into the box, leaving `pad` px around it. */
export function fitScale(mode: FitMode, box: { w: number; h: number }, page: { w: number; h: number }, pad = 24): number {
  if (page.w <= 0 || page.h <= 0 || box.w <= 0) return 1;
  const byWidth = (box.w - pad * 2) / page.w;
  if (mode === 'width') return clampZoom(byWidth);
  const byHeight = (box.h - pad * 2) / page.h;
  return clampZoom(Math.min(byWidth, byHeight > 0 ? byHeight : byWidth));
}

/** Canvas pixel ratio: the device ratio, lowered so one page never exceeds `maxPixels` (memory on phones). */
export function outputScale(cssW: number, cssH: number, dpr: number, maxPixels = 16_777_216): number {
  const want = Math.max(1, dpr);
  const area = cssW * cssH * want * want;
  return area > maxPixels ? Math.sqrt(maxPixels / (cssW * cssH)) : want;
}

/** Step through `total` hits with wrap-around; -1 means "no current hit". */
export function stepHit(current: number, total: number, dir: 1 | -1): number {
  if (total <= 0) return -1;
  if (current < 0) return dir > 0 ? 0 : total - 1;
  return (current + dir + total) % total;
}

/** Regex for a query: words in order, any (or no) whitespace between them, case-insensitive. */
export function queryRegex(query: string): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return null;
  return new RegExp(words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('\\s*'), 'giu');
}

/** A page's text as pdf.js items; an item with `hasEOL` is followed by a space so lines don't glue together. */
export function joinItems(items: Array<{ str: string; hasEOL?: boolean }>): { text: string; starts: number[] } {
  let text = '';
  const starts: number[] = [];
  for (const it of items) {
    starts.push(text.length);
    text += it.str + (it.hasEOL ? ' ' : '');
  }
  return { text, starts };
}

/** All [start, end) matches of the query in a text. */
export function findMatches(text: string, query: string): Array<[number, number]> {
  const re = queryRegex(query);
  if (!re) return [];
  const out: Array<[number, number]> = [];
  for (const m of text.matchAll(re)) if (m[0].length > 0) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** Cuts a [start, end) range of the joined text into per-item slices (item index, from, to within the item). */
export function splitRange(starts: number[], lengths: number[], start: number, end: number): Array<{ item: number; from: number; to: number }> {
  const out: Array<{ item: number; from: number; to: number }> = [];
  for (let i = 0; i < starts.length; i++) {
    const s = starts[i]!;
    const e = s + lengths[i]!;
    const from = Math.max(start, s);
    const to = Math.min(end, e);
    if (to > from) out.push({ item: i, from: from - s, to: to - s });
  }
  return out;
}

/** A `?hl=` citation quote (up to 120 chars) cut to a search probe that fits within a line or two. */
export function hlProbe(hl: string | null): string {
  if (!hl) return '';
  const flat = hl.replace(/\s+/g, ' ').trim();
  if (flat.length <= 40) return flat;
  let probe = '';
  for (const w of flat.split(' ')) {
    if ((probe + ' ' + w).trim().length > 32) break;
    probe = (probe + ' ' + w).trim();
  }
  return probe || flat.slice(0, 32);
}

/** Lightbox zoom about a point: keeps the image point under `at` (relative to the box centre) fixed. */
export function zoomAt(view: { scale: number; x: number; y: number }, nextScale: number, at: { x: number; y: number }) {
  const scale = clamp(nextScale, 1, 8);
  if (scale === 1) return { scale, x: 0, y: 0 };
  const k = scale / view.scale;
  return { scale, x: at.x - (at.x - view.x) * k, y: at.y - (at.y - view.y) * k };
}

/** Minimal RFC 4180 CSV (quotes, escaped quotes, `,` or `;` separator), at most `maxRows` rows. */
export function parseCsv(text: string, maxRows = 500): string[][] {
  const firstLine = text.split('\n', 1)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) > (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < maxRows; i++) {
    const c = text[i]!;
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"' && cell === '') quoted = true;
    else if (c === sep) {
      row.push(cell);
      cell = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else cell += c;
  }
  if ((cell !== '' || row.length > 0) && rows.length < maxRows) rows.push([...row, cell]);
  return rows;
}
