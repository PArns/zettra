import { describe, expect, it } from 'vitest';
import { clampHeight, NOTE_HEIGHT } from './noteHeight';

describe('clampHeight', () => {
  it('keeps the box between its minimum and 60 % of the viewport', () => {
    expect(clampHeight(40, 900)).toBe(NOTE_HEIGHT.min);
    expect(clampHeight(300, 900)).toBe(300);
    expect(clampHeight(2000, 900)).toBe(540);
  });
  it('never goes below the minimum on a tiny viewport', () => {
    expect(clampHeight(500, 150)).toBe(NOTE_HEIGHT.min);
  });
});
