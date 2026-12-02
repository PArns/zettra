import { describe, expect, it } from 'vitest';
import { dateSuggestions, parseNodeLink } from './links';

const ID = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const HOST = 'https://zettra.example';

describe('pasted Zettra links → embeds', () => {
  it('reads node and case links of this host, absolute or as a path', () => {
    expect(parseNodeLink(`${HOST}/n/${ID}`, HOST)).toBe(ID);
    expect(parseNodeLink(`  ${HOST}/n/${ID.toUpperCase()}?tab=links#b-x \n`, HOST)).toBe(ID);
    expect(parseNodeLink(`/case/${ID}`, HOST)).toBe(ID);
  });
  it('ignores other hosts, other paths and text around the link', () => {
    expect(parseNodeLink(`https://evil.example/n/${ID}`, HOST)).toBeUndefined();
    expect(parseNodeLink(`${HOST}/notes`, HOST)).toBeUndefined();
    expect(parseNodeLink(`siehe ${HOST}/n/${ID}`, HOST)).toBeUndefined();
    expect(parseNodeLink(`${HOST}/n/not-a-uuid`, HOST)).toBeUndefined();
    expect(parseNodeLink('', HOST)).toBeUndefined();
  });
});

describe('date chips from "@…" (same rules as due phrases on the server)', () => {
  const WED = '2026-12-02';
  it('resolves full phrases and completes words', () => {
    expect(dateSuggestions('morgen', WED)).toEqual([{ phrase: 'morgen', date: '2026-12-03' }]);
    expect(dateSuggestions('fr', WED)).toEqual([{ phrase: 'freitag', date: '2026-12-04' }]);
    expect(dateSuggestions('15.12.', WED)[0]).toEqual({ phrase: '15.12.', date: '2026-12-15' });
    expect(dateSuggestions('in 3 tagen', WED)[0]!.date).toBe('2026-12-05');
    expect(dateSuggestions('heu', WED)[0]!.date).toBe(WED);
  });
  it('offers nothing for names and one-letter queries; at most two', () => {
    expect(dateSuggestions('anna', WED)).toEqual([]);
    expect(dateSuggestions('m', WED)).toEqual([]);
    expect(dateSuggestions('mo', WED).length).toBeLessThanOrEqual(2);
  });
});
