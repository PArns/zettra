/**
 * User-authored pages (design doc §16j): a ProseMirror/TipTap JSON document per node. The server
 * never renders it; it only derives plain text (chunks, full text, embeddings, Ask) and the nodes
 * the page mentions (user `mentions` edges).
 */
export interface PageNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: PageNode[];
  text?: string;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

export interface PageDoc extends PageNode {
  type: 'doc';
}

/** Block nodes whose children are themselves blocks (no own text line). */
const CONTAINERS = new Set(['doc', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'callout', 'listItem', 'taskItem', 'table', 'tableRow', 'tableCell', 'tableHeader']);

/** Plain text of a page: one line per text block, mentions as their label. */
export function pageText(doc: PageNode): string {
  const lines: string[] = [];
  const inline = (n: PageNode): string => {
    if (n.type === 'text') return n.text ?? '';
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'mention') return String(n.attrs?.label ?? n.attrs?.id ?? '');
    return (n.content ?? []).map(inline).join('');
  };
  const walk = (n: PageNode): void => {
    if (n.type === 'horizontalRule') return;
    if (CONTAINERS.has(n.type)) {
      for (const c of n.content ?? []) walk(c);
      return;
    }
    const line = inline(n).trim();
    if (line) lines.push(line);
  };
  walk(doc);
  return lines.join('\n');
}

/** Ids of the nodes a page mentions (`@` / `[[` links), unique, in order. */
export function pageMentions(doc: PageNode): string[] {
  const ids = new Set<string>();
  const walk = (n: PageNode): void => {
    if (n.type === 'mention' && typeof n.attrs?.id === 'string') ids.add(n.attrs.id);
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return [...ids];
}

/** The to-do items of a page (`taskItem`), with their text and checkbox, unique by text. */
export function pageTodos(doc: PageNode): Array<{ text: string; checked: boolean }> {
  const out = new Map<string, { text: string; checked: boolean }>();
  const walk = (n: PageNode): void => {
    if (n.type === 'taskItem') {
      // Only the item's own line; nested items are their own to-dos.
      const own = { type: 'doc', content: (n.content ?? []).filter((c) => c.type !== 'taskList') };
      const text = pageText(own).replace(/\s+/g, ' ').trim();
      if (text && !out.has(text.toLowerCase())) out.set(text.toLowerCase(), { text, checked: n.attrs?.checked === true });
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return [...out.values()];
}
