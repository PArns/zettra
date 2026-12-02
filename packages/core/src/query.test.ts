import { describe, expect, it } from 'vitest';
import { parseSearchQuery } from './query.js';

// Wednesday, 2 December 2026
const now = new Date(2026, 11, 2, 10, 0);

describe('parseSearchQuery', () => {
  it('drops German filler words', () => {
    expect(parseSearchQuery('was habe ich zum Auto notiert', now)).toEqual({ terms: ['auto'] });
    expect(parseSearchQuery('Die Rechnung vom Zahnarzt', now)).toEqual({ terms: ['rechnung', 'zahnarzt'] });
  });

  it('keeps the words when there is nothing but filler', () => {
    expect(parseSearchQuery('was ist das', now)).toEqual({ terms: ['was', 'ist', 'das'] });
  });

  it('maps relative dates to a range', () => {
    expect(parseSearchQuery('Stadtwerke Rechnung letzten Monat', now)).toEqual({ terms: ['stadtwerke', 'rechnung'], range: { from: '2026-11-01', to: '2026-12-01' } });
    expect(parseSearchQuery('gestern notiert', now)).toEqual({ terms: [], range: { from: '2026-12-01', to: '2026-12-02' } });
    expect(parseSearchQuery('heute', now).range).toEqual({ from: '2026-12-02', to: '2026-12-03' });
    expect(parseSearchQuery('Mails letzte Woche', now)).toEqual({ terms: ['mails'], range: { from: '2026-11-23', to: '2026-11-30' } });
    expect(parseSearchQuery('Steuer letztes Jahr', now)).toEqual({ terms: ['steuer'], range: { from: '2025-01-01', to: '2026-01-01' } });
  });

  it('maps month names to the last such month, or the given year', () => {
    expect(parseSearchQuery('Telekom November', now)).toEqual({ terms: ['telekom'], range: { from: '2026-11-01', to: '2026-12-01' } });
    expect(parseSearchQuery('Rechnung im Mai', now).range).toEqual({ from: '2026-05-01', to: '2026-06-01' });
    expect(parseSearchQuery('Versicherung Dezember 2024', now)).toEqual({ terms: ['versicherung'], range: { from: '2024-12-01', to: '2025-01-01' } });
    // A month still ahead this year means last year's.
    expect(parseSearchQuery('Urlaub Juli', new Date(2026, 2, 5)).range).toEqual({ from: '2025-07-01', to: '2025-08-01' });
    // Short forms only count after "im".
    expect(parseSearchQuery('mai tai rezept', now)).toEqual({ terms: ['mai', 'tai', 'rezept'] });
  });

  it('leaves quoted queries alone', () => {
    expect(parseSearchQuery('"die Hard"', now)).toEqual({ terms: ['"die Hard"'] });
  });
});
