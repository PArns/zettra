import { describe, expect, it } from 'vitest';
import { facetSegment, facetsOf, folderFilter, parseFolderPath } from './folder.js';
import { DOC_TYPE_WORDS, formatSearchQuery, parseSearchQuery, periodRange, periodToken } from './query.js';
import { descriptionHints, matchHints } from './taxonomy.js';

const now = new Date(2026, 11, 2, 10, 0);
const tagNames = ['Arztrechnung', 'Steuer', 'Telekom', 'Steuer 2025'];

describe('search filters', () => {
  it('reads #tags, quoted tags, years and bare tag words', () => {
    expect(parseSearchQuery('Arztrechnungen 2025', now, { tagNames })).toEqual({ terms: [], range: { from: '2025-01-01', to: '2026-01-01' }, tags: ['arztrechnung'], bareTags: ['arztrechnung'] });
    expect(parseSearchQuery('#Arztrechnung #Steuer 2025', now, { tagNames })).toEqual({ terms: [], range: { from: '2025-01-01', to: '2026-01-01' }, tags: ['arztrechnung', 'steuer'] });
    expect(parseSearchQuery('alles für Steuer 2025', now, { tagNames })).toMatchObject({ terms: [], tags: ['steuer'] });
    expect(parseSearchQuery('#"Steuer 2025" Belege', now, { tagNames }).tags).toEqual(['steuer 2025']);
    // Alone or among free words a tag name stays a word: no silent filter.
    expect(parseSearchQuery('Telekom Deutschland', now, { tagNames })).toEqual({ terms: ['telekom', 'deutschland'] });
    expect(parseSearchQuery('Steuer', now, { tagNames })).toEqual({ terms: ['steuer'] });
  });

  it('reads type words only when asked, and typ: always', () => {
    expect(parseSearchQuery('Rechnungen Telekom 2024', now, { tagNames, typeWords: DOC_TYPE_WORDS })).toEqual({
      terms: [],
      range: { from: '2024-01-01', to: '2025-01-01' },
      tags: ['telekom'],
      bareTags: ['telekom'],
      types: ['invoice'],
    });
    expect(parseSearchQuery('Die Rechnung vom Zahnarzt', now)).toEqual({ terms: ['rechnung', 'zahnarzt'] });
    expect(parseSearchQuery('typ:invoice Stadtwerke', now)).toEqual({ terms: ['stadtwerke'], types: ['invoice'] });
    // A type word wins over a tag of the same name.
    expect(parseSearchQuery('Rechnungen 2025', now, { tagNames: ['Rechnungen'], typeWords: DOC_TYPE_WORDS })).toMatchObject({ terms: [], types: ['invoice'] });
  });

  it('reads months and quarters', () => {
    expect(parseSearchQuery('Strom 2024-03', now).range).toEqual({ from: '2024-03-01', to: '2024-04-01' });
    expect(parseSearchQuery('Strom Q1 2025', now)).toEqual({ terms: ['strom'], range: { from: '2025-01-01', to: '2025-04-01' } });
    expect(periodRange('Q4/2024')).toEqual({ from: '2024-10-01', to: '2025-01-01' });
    expect(periodToken({ from: '2025-01-01', to: '2025-04-01' })).toBe('Q1 2025');
    expect(periodToken({ from: '2025-11-01', to: '2025-11-08' })).toBeUndefined();
  });

  it('formats filters back into a query that parses to the same filters', () => {
    const parsed = parseSearchQuery('#"Steuer 2025" #arzt typ:invoice 2025-03 zahn', now);
    const again = parseSearchQuery(formatSearchQuery(parsed), now);
    expect(again).toEqual(parsed);
  });
});

describe('folder paths', () => {
  it('maps both orders to the same filter', () => {
    const a = folderFilter(parseFolderPath(['arzt', '2025']));
    const b = folderFilter(parseFolderPath(['2025', 'Arzt']));
    expect(a).toEqual(b);
    expect(a).toEqual({ tags: ['arzt'], types: [], range: { from: '2025-01-01', to: '2026-01-01' } });
  });

  it('keeps one period, drops duplicates, reads types and quarters', () => {
    const f = parseFolderPath(['2024', 'arzt', 'arzt', 'typ:invoice', 'Q1-2025']);
    expect(f.map(facetSegment)).toEqual(['arzt', 'typ:invoice', 'Q1-2025']);
  });

  it('round-trips with the search filters', () => {
    const parsed = parseSearchQuery('#arzt typ:invoice 2025', now);
    const facets = facetsOf(parsed);
    expect(facets.map(facetSegment)).toEqual(['arzt', 'typ:invoice', '2025']);
    expect(folderFilter(parseFolderPath(facets.map(facetSegment)))).toEqual({ tags: parsed.tags, types: parsed.types, range: parsed.range });
  });
});

describe('description hints', () => {
  it('turns a description into conservative prefix hints', () => {
    const hints = descriptionHints('Arztrechnungen', 'Rechnungen von Ärzten, Zahnärzten, Laboren, Apotheken mit Privatliquidation');
    expect(hints).toContain('zahnärzt');
    expect(hints).not.toContain('von');
    // Type words and other everyday words never count as evidence.
    expect(hints).not.toContain('rechnung');
    const entry = [{ key: 't', hints }];
    expect(matchHints('Privatliquidation Dr. Weber, Zahnärzte am Markt', entry, 2)).toHaveLength(1);
    expect(matchHints('Stromrechnung der Stadtwerke', entry, 2)).toHaveLength(0);
  });
});
