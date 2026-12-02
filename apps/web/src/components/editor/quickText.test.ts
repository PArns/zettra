import { describe, expect, it } from 'vitest';
import type { JSONContent } from '@tiptap/core';
import { quickText, textDoc } from './quickText';

const p = (...content: JSONContent[]): JSONContent => ({ type: 'paragraph', content });
const tx = (text: string) => ({ type: 'text', text });

describe('quick note text', () => {
  it('reads like the Markdown a quick note always was: headings, lists, to-dos, mentions, chips', () => {
    const doc = {
      type: 'doc',
      content: [
        { type: 'heading', attrs: { level: 2 }, content: [tx('Messe')] },
        p(tx('Mit '), { type: 'mention', attrs: { id: 'x', label: 'Anna Berg' } }, tx(' sprechen')),
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [p(tx('Angebot schicken '), { type: 'date', attrs: { date: '2026-12-04' } })] }, { type: 'taskItem', attrs: { checked: true }, content: [p(tx('Stand buchen'))] }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [p(tx('eins'))] }] },
        { type: 'embed', attrs: { id: 'd1', label: 'angebot.pdf' } },
      ],
    };
    expect(quickText(doc)).toBe('## Messe\nMit @Anna Berg sprechen\n- [ ] Angebot schicken 2026-12-04\n- [x] Stand buchen\n- eins\n↳ angebot.pdf');
  });
  it('the same words give the same text (duplicate check), empty lines and edges trimmed', () => {
    expect(quickText({ type: 'doc', content: [p(), p(tx('Milch kaufen')), p()] })).toBe('Milch kaufen');
    expect(quickText(textDoc('Milch kaufen'))).toBe(quickText({ type: 'doc', content: [p(tx('Milch kaufen'))] }));
    expect(quickText({ type: 'doc', content: [p()] })).toBe('');
  });
  it('prefilled text stays literal, one paragraph per line', () => {
    expect(textDoc('# kein Titel\nhttps://x.example')).toEqual({
      type: 'doc',
      content: [p(tx('# kein Titel')), p(tx('https://x.example'))],
    });
  });
});
