import { describe, expect, it } from 'vitest';
import { passwordStrength } from './password';

describe('passwordStrength', () => {
  it('is 0 below the server minimum', () => {
    expect(passwordStrength('')).toBe(0);
    expect(passwordStrength('Ab1!Ab1!a')).toBe(0);
  });
  it('keeps repetitive passwords weak', () => {
    expect(passwordStrength('aaaaaaaaaaaaaaaaaaaaaaaa')).toBe(1);
    expect(passwordStrength('1212121212121212')).toBe(1);
  });
  it('grows with length and variety', () => {
    expect(passwordStrength('lindenbaum')).toBe(1);
    expect(passwordStrength('lindenbaumallee')).toBe(2);
    expect(passwordStrength('Lindenbaum-7')).toBe(2);
    expect(passwordStrength('Lindenbaum-Allee 7')).toBe(3);
    expect(passwordStrength('drei grüne lindenbäume am see')).toBe(3);
    expect(passwordStrength('Drei grüne Lindenbäume, 7 Seen')).toBe(4);
  });
});
