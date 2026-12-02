import { describe, expect, it } from 'vitest';
import { slashMatches } from './extensions';

describe('slash menu', () => {
  it('offers the handwriting block, also under its German and English words', () => {
    const label = (k: string) => (k === 'ink' ? 'Handschrift' : k);
    for (const q of ['hand', 'zeichnen', 'skizze', 'draw']) expect(slashMatches(q, label).map((s) => s.key)).toContain('ink');
    expect(slashMatches('', label).map((s) => s.key)).toContain('ink');
  });
});
