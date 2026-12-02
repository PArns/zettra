import type { JSONContent } from '@tiptap/core';

/**
 * The plain text of a quick note (Markdown-like: "## ", "- ", "- [ ] ", "1. "): what the note's
 * file holds, what the duplicate check compares, and what shows while Zia processes it. The rich
 * page (mentions, to-dos, chips) is saved alongside.
 */
export function quickText(doc: JSONContent): string {
  const inline = (n: JSONContent): string => {
    if (n.type === 'text') return n.text ?? '';
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'mention') return `@${String(n.attrs?.label ?? '')}`;
    if (n.type === 'date') return String(n.attrs?.date ?? '');
    return (n.content ?? []).map(inline).join('');
  };
  const block = (n: JSONContent, prefix = ''): string[] => {
    switch (n.type) {
      case 'heading':
        return [`${'#'.repeat(Number(n.attrs?.level ?? 2))} ${inline(n)}`];
      case 'bulletList':
      case 'orderedList':
      case 'taskList':
        return (n.content ?? []).flatMap((item, i) => {
          const mark = n.type === 'taskList' ? `- [${item.attrs?.checked ? 'x' : ' '}] ` : n.type === 'orderedList' ? `${i + 1}. ` : '- ';
          const [first, ...rest] = item.content ?? [];
          return [`${prefix}${mark}${first ? inline(first) : ''}`, ...rest.flatMap((c) => block(c, `${prefix}  `))];
        });
      case 'embed':
        return [`${prefix}↳ ${String(n.attrs?.label ?? n.attrs?.id ?? '')}`];
      case 'horizontalRule':
        return ['---'];
      case 'paragraph':
        return [`${prefix}${inline(n)}`];
      default:
        return (n.content ?? []).flatMap((c) => block(c, prefix));
    }
  };
  return block(doc)
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/** Shared or prefilled plain text as paragraphs (one per line), never parsed as Markdown. */
export function textDoc(text: string): JSONContent {
  return { type: 'doc', content: text.split('\n').map((l) => ({ type: 'paragraph', ...(l ? { content: [{ type: 'text', text: l }] } : {}) })) };
}
