import { describe, expect, it } from 'vitest';
import { clampPage, findMatches, fitScale, hlProbe, joinItems, nextZoom, outputScale, parseCsv, splitRange, stepHit, zoomAt } from './math';

describe('zoom', () => {
  it('steps to the neighbouring zoom level and stops at the ends', () => {
    expect(nextZoom(1, 1)).toBe(1.1);
    expect(nextZoom(1, -1)).toBe(0.9);
    expect(nextZoom(1.17, 1)).toBe(1.25);
    expect(nextZoom(1.17, -1)).toBe(1.1);
    expect(nextZoom(5, 1)).toBe(5);
    expect(nextZoom(0.25, -1)).toBe(0.25);
  });
  it('fits width and whole page', () => {
    const page = { w: 600, h: 800 };
    expect(fitScale('width', { w: 648, h: 400 }, page)).toBe(1);
    expect(fitScale('page', { w: 648, h: 448 }, page)).toBe(0.5);
    expect(fitScale('width', { w: 0, h: 0 }, page)).toBe(1);
  });
  it('caps the canvas pixel ratio for huge pages', () => {
    expect(outputScale(100, 100, 2)).toBe(2);
    expect(outputScale(4000, 4000, 2)).toBeCloseTo(1.024, 3);
    expect(outputScale(100, 100, 0.5)).toBe(1);
  });
  it('zooms the lightbox about a point', () => {
    expect(zoomAt({ scale: 1, x: 0, y: 0 }, 2, { x: 100, y: 0 })).toEqual({ scale: 2, x: -100, y: 0 });
    expect(zoomAt({ scale: 2, x: -100, y: 0 }, 0.5, { x: 100, y: 0 })).toEqual({ scale: 1, x: 0, y: 0 });
  });
});

describe('paging', () => {
  it('clamps typed page numbers', () => {
    expect(clampPage(0, 5)).toBe(1);
    expect(clampPage(9, 5)).toBe(5);
    expect(clampPage(2.6, 5)).toBe(3);
    expect(clampPage(Number.NaN, 5)).toBe(1);
    expect(clampPage(3, 0)).toBe(1);
  });
});

describe('search', () => {
  it('steps through hits with wrap-around', () => {
    expect(stepHit(-1, 3, 1)).toBe(0);
    expect(stepHit(-1, 3, -1)).toBe(2);
    expect(stepHit(2, 3, 1)).toBe(0);
    expect(stepHit(0, 3, -1)).toBe(2);
    expect(stepHit(0, 0, 1)).toBe(-1);
  });
  it('finds matches across items and maps them back to item slices', () => {
    const items = [{ str: 'Deutsche', hasEOL: true }, { str: 'Telekom GmbH' }, { str: ', telekom' }];
    const { text, starts } = joinItems(items);
    expect(text).toBe('Deutsche Telekom GmbH, telekom');
    const hits = findMatches(text, 'deutsche  telekom');
    expect(hits).toEqual([[0, 16]]);
    expect(splitRange(starts, items.map((i) => i.str.length), 0, 16)).toEqual([
      { item: 0, from: 0, to: 8 },
      { item: 1, from: 0, to: 7 },
    ]);
    expect(findMatches(text, 'telekom')).toHaveLength(2);
    expect(findMatches(text, 'a.b')).toEqual([]);
    expect(findMatches(text, '   ')).toEqual([]);
  });
  it('cuts long citation quotes to a short probe', () => {
    expect(hlProbe(null)).toBe('');
    expect(hlProbe('  Kurz  und gut ')).toBe('Kurz und gut');
    expect(hlProbe('Ihre Rechnung für den Monat November 2026 über den Betrag von 39,95 Euro')).toBe('Ihre Rechnung für den Monat');
  });
});

describe('csv', () => {
  it('parses quotes, separators and row limits', () => {
    expect(parseCsv('a,b\n"x, y","say ""hi"""\n')).toEqual([['a', 'b'], ['x, y', 'say "hi"']]);
    expect(parseCsv('a;b;c\r\n1;2;3')).toEqual([['a', 'b', 'c'], ['1', '2', '3']]);
    expect(parseCsv('1\n2\n3\n', 2)).toEqual([['1'], ['2']]);
  });
});
