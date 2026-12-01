import { describe, expect, it } from 'vitest';
import { pageMentions, pageText, type PageDoc } from './page.js';

const doc: PageDoc = {
  type: 'doc',
  content: [
    { type: 'heading', attrs: { level: 1 }, content: [{ type: 'text', text: 'Umzug' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'Kündigung an ' }, { type: 'mention', attrs: { id: 'a1', label: 'Stadtwerke' } }, { type: 'text', text: ' schicken', marks: [{ type: 'bold' }] }] },
    { type: 'horizontalRule' },
    { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Zähler ablesen' }] }] }] },
    { type: 'callout', content: [{ type: 'paragraph', content: [{ type: 'mention', attrs: { id: 'a1', label: 'Stadtwerke' } }, { type: 'mention', attrs: { id: 'b2', label: 'Vermieter' } }] }] },
    { type: 'paragraph' },
  ],
};

describe('pages', () => {
  it('derives one text line per block, mentions as labels', () => {
    expect(pageText(doc)).toBe('Umzug\nKündigung an Stadtwerke schicken\nZähler ablesen\nStadtwerkeVermieter');
  });
  it('lists mentioned node ids once', () => {
    expect(pageMentions(doc)).toEqual(['a1', 'b2']);
    expect(pageMentions({ type: 'doc' })).toEqual([]);
  });
});
