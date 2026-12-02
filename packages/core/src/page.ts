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
const CONTAINERS = new Set([
  'doc', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'callout', 'listItem', 'taskItem', 'table', 'tableRow', 'tableCell', 'tableHeader',
  'toggle', 'columns', 'column',
]);
/** Blocks without text of their own: rules, drawings, embedded nodes and live lists. */
const NO_TEXT = new Set(['horizontalRule', 'ink', 'embed', 'openTasks', 'linkedNodes']);

/** Plain text of a page: one line per text block, mentions as their label, date chips as ISO dates. */
export function pageText(doc: PageNode): string {
  const lines: string[] = [];
  const inline = (n: PageNode): string => {
    if (n.type === 'text') return n.text ?? '';
    if (n.type === 'hardBreak') return '\n';
    if (n.type === 'mention') return String(n.attrs?.label ?? n.attrs?.id ?? '');
    if (n.type === 'date') return String(n.attrs?.date ?? '');
    return (n.content ?? []).map(inline).join('');
  };
  const walk = (n: PageNode): void => {
    if (NO_TEXT.has(n.type)) return;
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

/** Ids of the nodes a page mentions (`@` / `[[` links) or embeds (cards), unique, in order. */
export function pageMentions(doc: PageNode): string[] {
  const ids = new Set<string>();
  const walk = (n: PageNode): void => {
    if ((n.type === 'mention' || n.type === 'embed') && typeof n.attrs?.id === 'string') ids.add(n.attrs.id);
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return [...ids];
}

/** A to-do item's own lines (without nested items). */
const ownLines = (n: PageNode) => (n.content ?? []).filter((c) => c.type !== 'taskList');
/** Drops date chips: the due date is the task's, not part of the key, so moving it keeps the task. */
const withoutDates = (n: PageNode): PageNode => ({ ...n, content: (n.content ?? []).filter((c) => c.type !== 'date').map(withoutDates) });
/** A to-do item's own text (without nested items and date chips), whitespace-normalised. */
const todoText = (n: PageNode) => pageText(withoutDates({ type: 'doc', content: ownLines(n) })).replace(/\s+/g, ' ').trim();
/** Inline nodes of a given type on the item's own lines. */
const own = (n: PageNode, type: string): PageNode[] => {
  const out: PageNode[] = [];
  const walk = (x: PageNode) => (x.type === type ? out.push(x) : (x.content ?? []).forEach(walk));
  ownLines(n).forEach(walk);
  return out;
};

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

export interface PageTodo {
  text: string;
  checked: boolean;
  /** The first date chip on the item's line (YYYY-MM-DD): the due date the user picked. */
  due?: string;
  /** Nodes `@`-mentioned on the item's line (an assignee when one is a person). */
  mentions: string[];
}

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The to-do items of a page (`taskItem`), with their text, checkbox, chip date and mentions, unique by text. */
export function pageTodos(doc: PageNode): PageTodo[] {
  const out = new Map<string, PageTodo>();
  const walk = (n: PageNode): void => {
    if (n.type === 'taskItem') {
      // Only the item's own line; nested items are their own to-dos.
      const text = todoText(n);
      const due = own(n, 'date').map((d) => String(d.attrs?.date ?? '')).find((d) => ISO_DAY.test(d));
      const mentions = own(n, 'mention').map((m) => m.attrs?.id).filter((id): id is string => typeof id === 'string');
      if (text && !out.has(text.toLowerCase())) out.set(text.toLowerCase(), { text, checked: n.attrs?.checked === true, ...(due ? { due } : {}), mentions });
    }
    for (const c of n.content ?? []) walk(c);
  };
  walk(doc);
  return [...out.values()];
}
