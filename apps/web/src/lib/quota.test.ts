import { describe, expect, it } from 'vitest';
import { formatBytes, gbOf, parseGb, usageShare, worstLevel } from './quota';

describe('quota display', () => {
  it('formats decimal sizes per locale (with a no-break space)', () => {
    const sp = (x: string) => x.replace(/\u00a0/g, ' ');
    expect(sp(formatBytes(3.2e9, 'de-DE'))).toBe('3,2 GB');
    expect(sp(formatBytes(5e9, 'de-DE'))).toBe('5 GB');
    expect(sp(formatBytes(850e6, 'en-GB'))).toBe('850 MB');
    expect(sp(formatBytes(12_345, 'en-GB'))).toBe('12 kB');
    expect(sp(formatBytes(0, 'de-DE'))).toBe('0 kB');
  });

  it('meter share is capped and 0 for unlimited', () => {
    expect(usageShare(50, 100)).toBe(0.5);
    expect(usageShare(150, 100)).toBe(1);
    expect(usageShare(5, null)).toBe(0);
    expect(usageShare(0, 0)).toBe(1);
  });

  it('the worse level wins', () => {
    expect(worstLevel({ levels: { bytes: 'warn', docs: 'ok' } })).toBe('warn');
    expect(worstLevel({ levels: { bytes: 'warn', docs: 'full' } })).toBe('full');
  });

  it('parses GB input, empty is unlimited', () => {
    expect(parseGb('5')).toBe(5e9);
    expect(parseGb('2,5')).toBe(2.5e9);
    expect(parseGb(' ')).toBeNull();
    expect(parseGb('abc')).toBeUndefined();
    expect(gbOf(2.5e9, 'de-DE')).toBe('2,5');
    expect(gbOf(2.5e9, 'en-GB')).toBe('2.5');
    expect(gbOf(null, 'de-DE')).toBe('');
  });
});
