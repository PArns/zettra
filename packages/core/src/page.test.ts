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
      { text: 'Reifen bestellen', checked: false, mentions: [] },
      { text: 'Termin machen', checked: true, mentions: [] },
      { text: 'Rückruf Werkstatt', checked: true, mentions: [] },
    ]);
  });
});

describe('editor blocks', () => {
  const chipItem = {
    type: 'taskItem',
    attrs: { checked: false },
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Angebot an ' },
          { type: 'mention', attrs: { id: 'p1', label: 'Anna' } },
          { type: 'text', text: ' schicken ' },
          { type: 'date', attrs: { date: '2026-12-04' } },
        ],
      },
    ],
  };
  const page: PageDoc = {
    type: 'doc',
    content: [
      { type: 'toggle', attrs: { open: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Details' }] }, { type: 'paragraph', content: [{ type: 'text', text: 'versteckt' }] }] },
      { type: 'columns', content: [{ type: 'column', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'links' }] }] }, { type: 'column', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'rechts' }] }] }] },
      { type: 'embed', attrs: { id: 'd1' } },
      { type: 'openTasks', attrs: { scope: 'note' } },
      { type: 'taskList', content: [chipItem] },
    ],
  };
  it('reads text inside toggles and columns; embeds and live lists have none; a date chip reads as its date', () => {
    expect(pageText(page)).toBe('Details\nversteckt\nlinks\nrechts\nAngebot an Anna schicken 2026-12-04');
  });
  it('an embedded node counts as a mention (one link edge)', () => {
    expect(pageMentions(page)).toEqual(['d1', 'p1']);
  });
  it("a to-do's chip is its due date, not part of its key; its @mentions are listed", () => {
    expect(pageTodos(page)).toEqual([{ text: 'Angebot an Anna schicken', checked: false, due: '2026-12-04', mentions: ['p1'] }]);
    const moved = structuredClone(page);
    ((moved.content![4]!.content![0]!.content![0]!.content![3]!).attrs = { date: '2026-12-11' });
    expect(pageTodos(moved)[0]).toMatchObject({ text: 'Angebot an Anna schicken', due: '2026-12-11' });
    expect(setPageTodo(page, 'angebot an anna schicken', true)).toBeDefined();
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
      { text: 'Reifen bestellen', checked: false, mentions: [] },
      { text: 'Termin machen', checked: true, mentions: [] },
      { text: 'Rückruf', checked: true, mentions: [] },
    ]);
    expect(pageTodos(before).find((t) => t.text === 'Termin machen')!.checked).toBe(false); // input untouched
    expect(pageTodos(setPageTodo(next, 'rückruf', false)!).find((t) => t.text === 'Rückruf')!.checked).toBe(false);
  });

  it('is undefined for an unknown item or one already in that state', () => {
    expect(setPageTodo(page(), 'gibt es nicht', true)).toBeUndefined();
    expect(setPageTodo(page(), 'rückruf', true)).toBeUndefined();
  });
});
