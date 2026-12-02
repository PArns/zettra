import { describe, expect, it } from 'vitest';
import { slashEntries } from './slash';

const LABELS: Record<string, string> = { ink: 'Handschrift', todo: 'Aufgabe', openTasks: 'Offene Aufgaben', embed: 'Dokument einbetten', h2: 'Überschrift', table: 'Tabelle', toggle: 'Aufklappbar' };
const label = (k: string) => LABELS[k] ?? k;
const keys = (q: string, recent: string[] = []) => slashEntries(q, label, recent).map((e) => e.item.key);

describe('slash menu', () => {
  it('offers the handwriting block, also under its German and English words', () => {
    for (const q of ['hand', 'zeichnen', 'skizze', 'draw']) expect(keys(q)).toContain('ink');
    expect(keys('')).toContain('ink');
  });
  it('empty: recent items first under "recent", then every group with a header on its first row', () => {
    const entries = slashEntries('', label, ['table', 'gone', 'todo']);
    expect(entries.slice(0, 2).map((e) => [e.item.key, e.section])).toEqual([['table', 'recent'], ['todo', undefined]]);
    expect(entries.filter((e) => e.section).map((e) => e.section)).toEqual(['recent', 'basic', 'tasks', 'embed', 'media', 'layout']);
    // A recent item is not listed twice.
    expect(entries.filter((e) => e.item.key === 'table')).toHaveLength(1);
  });
  it('typed: German synonyms, without umlauts too, best match first, no headers', () => {
    expect(keys('aufgabe')[0]).toBe('todo');
    expect(keys('aufgaben-liste')).toEqual(['openTasks']);
    expect(keys('ueber')[0]).toBe('h2');
    expect(keys('einbetten')[0]).toBe('embed');
    expect(keys('tab')[0]).toBe('table');
    expect(keys('warn')).toContain('warn');
    expect(keys('spalten')).toEqual(['columns']);
    expect(slashEntries('tab', label).every((e) => !e.section)).toBe(true);
    expect(keys('xyzzy')).toEqual([]);
  });
});
