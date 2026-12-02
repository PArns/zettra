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

/** A to-do item's own text (without nested items), whitespace-normalised. */
const todoText = (n: PageNode) => pageText({ type: 'doc', content: (n.content ?? []).filter((c) => c.type !== 'taskList') }).replace(/\s+/g, ' ').trim();

/**
 * The page with the to-do `key` (its text, lower-cased — the key a task keeps of it) ticked or
 * unticked; nothing else changes. Undefined when the page has no such item or it is already so.
 */
export function setPageTodo(doc: PageDoc, key: string, checked: boolean): PageDoc | undefined {
  const copy = structuredClone(doc);
  const find = (n: PageNode): PageNode | undefined =>
    n.type === 'taskItem' && todoText(n).slice(0, 300).toLowerCase() === key ? n : (n.content ?? []).reduce<PageNode | undefined>((hit, c) => hit ?? find(c), undefined);
  const item = find(copy);
  if (!item || (item.attrs?.checked === true) === checked) return undefined;
  item.attrs = { ...item.attrs, checked };
  return copy;
}

/** The to-do items of a page (`taskItem`), with their text and checkbox, unique by text. */
export function pageTodos(doc: PageNode): Array<{ text: string; checked: boolean }> {
  const out = new Map<string, { text: string; checked: boolean }>();
  const walk = (n: PageNode): void => {
    if (n.type === 'taskItem') {
      // Only the item's own line; nested items are their own to-dos.
      const text = todoText(n);
      if (text && !out.has(text.toLowerCase())) out.set(text.toLowerCase(), { text, checked: n.attrs?.checked === true });
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return [...out.values()];
}
