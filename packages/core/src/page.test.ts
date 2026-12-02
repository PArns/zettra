import { describe, expect, it } from 'vitest';
import { pageMentions, pageText, pageTodos, setPageTodo, type PageDoc } from './page.js';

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

describe('pageTodos', () => {
  const item = (text: string, checked: boolean, nested?: unknown) => ({
    type: 'taskItem',
    attrs: { checked },
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }, ...(nested ? [nested] : [])],
  });
  it('lists each to-do once with its checkbox; nested items are their own', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Kein To-do' }] },
        { type: 'taskList', content: [item('Reifen bestellen', false, { type: 'taskList', content: [item('Termin machen', true)] }), item('Rückruf Werkstatt', true), item('reifen bestellen', true)] },
      ],
    };
    expect(pageTodos(doc)).toEqual([
      { text: 'Reifen bestellen', checked: false },
      { text: 'Termin machen', checked: true },
      { text: 'Rückruf Werkstatt', checked: true },
    ]);
  });
});

describe('setPageTodo', () => {
  const item = (text: string, checked: boolean, nested?: unknown) => ({
    type: 'taskItem',
    attrs: { checked },
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }, ...(nested ? [nested] : [])],
  });
  const page = (): PageDoc => ({
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'Vorher' }] },
      { type: 'taskList', content: [item('Reifen  bestellen', false, { type: 'taskList', content: [item('Termin machen', false)] }), item('Rückruf', true)] },
    ],
  });

  it('ticks only the item with that text (nested items are their own), leaving the rest as it was', () => {
    const before = page();
    const next = setPageTodo(before, 'termin machen', true)!;
    expect(pageTodos(next)).toEqual([
      { text: 'Reifen bestellen', checked: false },
      { text: 'Termin machen', checked: true },
      { text: 'Rückruf', checked: true },
    ]);
    expect(pageTodos(before).find((t) => t.text === 'Termin machen')!.checked).toBe(false); // input untouched
    expect(pageTodos(setPageTodo(next, 'rückruf', false)!).find((t) => t.text === 'Rückruf')!.checked).toBe(false);
  });

  it('is undefined for an unknown item or one already in that state', () => {
    expect(setPageTodo(page(), 'gibt es nicht', true)).toBeUndefined();
    expect(setPageTodo(page(), 'rückruf', true)).toBeUndefined();
  });
});
