import { describe, expect, it } from 'vitest';
import { sharedText } from './pwa';

describe('sharedText', () => {
  it('joins title, text and link', () => {
    expect(sharedText({ title: 'Artikel', text: 'Lesenswert', url: 'https://example.org/a' })).toBe('Artikel\n\nLesenswert\n\nhttps://example.org/a');
  });
  it('does not repeat a link the text already carries', () => {
    expect(sharedText({ text: 'Schau mal https://example.org/a', url: 'https://example.org/a' })).toBe('Schau mal https://example.org/a');
  });
  it('is empty for files only', () => {
    expect(sharedText({})).toBe('');
  });
});
