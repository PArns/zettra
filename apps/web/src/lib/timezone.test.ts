import { describe, expect, it } from 'vitest';
import { parseZone, zoneLabel } from './timezone';

const zones = ['Europe/Berlin', 'America/New_York', 'Asia/Tokyo'];

describe('parseZone', () => {
  it('accepts the automatic entry and known zones, forgiving case and spaces', () => {
    expect(parseZone('Automatisch (Browser)', zones, 'Automatisch (Browser)')).toBe('auto');
    expect(parseZone('america/new york', zones)).toBe('America/New_York');
    expect(parseZone(' Europe/Berlin ', zones)).toBe('Europe/Berlin');
  });
  it('rejects anything else (the field then falls back to the previous value)', () => {
    expect(parseZone('Berlin', zones)).toBeUndefined();
    expect(parseZone('Automatisch (Browser)', zones)).toBeUndefined();
  });
});

describe('zoneLabel', () => {
  it('adds the UTC offset', () => {
    expect(zoneLabel('Asia/Tokyo', new Date('2026-12-02T00:00:00Z'))).toBe('Asia/Tokyo (UTC+9)');
    expect(zoneLabel('Not/AZone')).toBe('Not/AZone');
  });
});
