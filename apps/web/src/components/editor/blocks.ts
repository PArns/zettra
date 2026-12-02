import { Extension, Mark, Node, markInputRule, markPasteRule, mergeAttributes, type Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { ReactNodeViewRenderer } from '@tiptap/react';
import { DateView, EmbedView, LinkedView, OpenTasksView } from './BlockViews';

/**
 * The page editor's own blocks (design doc §16j, docs/ui-design.md "Editor"). Each one renders
 * plain HTML too (`renderHTML`), so history previews and copied HTML read without the live views.
 */

/** A highlighted box around blocks; `variant` is info (default), warn or success. */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  addAttributes: () => ({
    variant: { default: 'info', parseHTML: (el) => el.getAttribute('data-variant') ?? 'info', renderHTML: (a) => ({ 'data-variant': a.variant as string }) },
  }),
  parseHTML: () => [{ tag: 'div[data-callout]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-callout': '', class: 'ed-callout' }), 0],
});

const CHEVRON = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m9 18 6-6-6-6"/></svg>';

/**
 * "Aufklappbar": the first line is the summary, everything after it folds away. The open state is
 * part of the page (like Notion), so a reader sees it the way it was left.
 */
export const Toggle = Node.create<{ openLabel: string; closeLabel: string }>({
  name: 'toggle',
  group: 'block',
  content: 'paragraph block*',
  defining: true,
  addOptions: () => ({ openLabel: 'Aufklappen', closeLabel: 'Zuklappen' }),
  addAttributes: () => ({
    open: { default: true, parseHTML: (el) => el.getAttribute('data-open') !== 'false', renderHTML: (a) => ({ 'data-open': String(a.open) }) },
  }),
  parseHTML: () => [{ tag: 'div[data-toggle]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-toggle': '', class: 'ed-toggle' }), ['div', { class: 'ed-toggle-body' }, 0]],
  addNodeView() {
    const { openLabel, closeLabel } = this.options;
    return ({ node, getPos, editor }) => {
      let current = node;
      const dom = document.createElement('div');
      dom.className = 'ed-toggle';
      dom.setAttribute('data-toggle', '');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'ed-toggle-btn';
      btn.contentEditable = 'false';
      btn.innerHTML = CHEVRON;
      const body = document.createElement('div');
      body.className = 'ed-toggle-body';
      dom.append(btn, body);
      const sync = () => {
        const open = current.attrs.open !== false;
        dom.dataset.open = String(open);
        btn.setAttribute('aria-expanded', String(open));
        btn.setAttribute('aria-label', open ? closeLabel : openLabel);
        btn.title = open ? closeLabel : openLabel;
      };
      btn.addEventListener('mousedown', (e) => e.preventDefault());
      btn.addEventListener('click', () => {
        const pos = getPos();
        if (typeof pos === 'number') editor.view.dispatch(editor.view.state.tr.setNodeAttribute(pos, 'open', current.attrs.open === false));
      });
      sync();
      return {
        dom,
        contentDOM: body,
        update: (n) => {
          if (n.type !== current.type) return false;
          current = n;
          sync();
          return true;
        },
        ignoreMutation: (m) => btn.contains(m.target as globalThis.Node) || (m.type === 'attributes' && m.target === dom),
        stopEvent: (e) => btn.contains(e.target as globalThis.Node),
      };
    };
  },
});

/** Tab / Shift-Tab jump between columns (lists and tables inside a column keep their own Tab). */
function jumpColumn(editor: Editor, dir: 1 | -1): boolean {
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    const name = $from.node(d).type.name;
    if (name === 'listItem' || name === 'taskItem' || name === 'tableCell' || name === 'tableHeader') return false;
    if (name !== 'column') continue;
    const index = $from.index(d - 1) + dir;
    const row = $from.node(d - 1);
    if (index < 0 || index >= row.childCount) return false;
    let pos = $from.start(d - 1);
    for (let i = 0; i < index; i++) pos += row.child(i).nodeSize;
    const tr = editor.state.tr;
    editor.view.dispatch(tr.setSelection(TextSelection.near(tr.doc.resolve(pos + 1))));
    return true;
  }
  return false;
}

/** Two (or three) columns side by side; they stack on phones (CSS). */
export const Columns = Node.create({
  name: 'columns',
  group: 'block',
  content: 'column{2,3}',
  defining: true,
  isolating: true,
  addKeyboardShortcuts() {
    return { Tab: () => jumpColumn(this.editor, 1), 'Shift-Tab': () => jumpColumn(this.editor, -1) };
  },
  parseHTML: () => [{ tag: 'div[data-columns]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-columns': '', class: 'ed-columns' }), 0],
});
export const Column = Node.create({
  name: 'column',
  content: 'block+',
  isolating: true,
  parseHTML: () => [{ tag: 'div[data-column]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-column': '', class: 'ed-column' }), 0],
});

/** A date chip in the text (YYYY-MM-DD). On a to-do line it is the task's due date. */
export const DateChip = Node.create({
  name: 'date',
  group: 'inline',
  inline: true,
  atom: true,
  selectable: true,
  addAttributes: () => ({
    date: { default: null, parseHTML: (el) => el.getAttribute('datetime'), renderHTML: (a) => ({ datetime: a.date as string }) },
  }),
  parseHTML: () => [{ tag: 'time[datetime].ed-date' }],
  renderHTML: ({ HTMLAttributes, node }) => ['time', mergeAttributes(HTMLAttributes, { class: 'ed-date' }), String(node.attrs.date ?? '')],
  renderText: ({ node }) => String(node.attrs.date ?? ''),
  addNodeView: () => ReactNodeViewRenderer(DateView, { as: 'span', className: 'ed-date-wrap' }),
});

/** Text marker ("==text==", ⌘⇧H). */
export const Highlight = Mark.create({
  name: 'highlight',
  parseHTML: () => [{ tag: 'mark' }],
  renderHTML: ({ HTMLAttributes }) => ['mark', HTMLAttributes, 0],
  addInputRules() {
    return [markInputRule({ find: /(?:^|\s)(==(?!\s)([^=]+)(?<!\s)==)$/, type: this.type })];
  },
  addPasteRules() {
    return [markPasteRule({ find: /(?:^|\s)(==(?!\s)([^=]+)(?<!\s)==)/g, type: this.type })];
  },
  addKeyboardShortcuts() {
    return { 'Mod-Shift-h': () => this.editor.commands.toggleMark(this.name) };
  },
});

/** Live blocks need the page they sit on (its id) for their queries. */
interface PageOptions {
  nodeId: string | null;
}

/**
 * Another node shown as a live card (title, type, amount, due date, sender, thumbnail). The page
 * keeps only its id (and the title it had, for plain HTML); the server turns it into a `mentions`
 * edge. Without an id it is a picker.
 */
export const Embed = Node.create<PageOptions>({
  name: 'embed',
  group: 'block',
  atom: true,
  selectable: true,
  addOptions: () => ({ nodeId: null }),
  addAttributes: () => ({
    id: { default: null, parseHTML: (el) => el.getAttribute('data-embed') || null, renderHTML: (a) => (a.id ? { 'data-embed': a.id as string } : {}) },
    label: { default: null, parseHTML: (el) => el.getAttribute('data-label'), renderHTML: (a) => (a.label ? { 'data-label': a.label as string } : {}) },
  }),
  parseHTML: () => [{ tag: 'div[data-embed]' }],
  renderHTML: ({ HTMLAttributes, node }) => [
    'div',
    mergeAttributes(HTMLAttributes, { class: 'ed-embed-static' }),
    ['a', { href: `/n/${String(node.attrs.id ?? '')}`, class: 'mention' }, `↳ ${String(node.attrs.label ?? node.attrs.id ?? '')}`],
  ],
  addNodeView: () => ReactNodeViewRenderer(EmbedView),
});

/** "Offene Aufgaben": a live list of open tasks — this note's, also those of its links, or all. */
export const OpenTasks = Node.create<PageOptions>({
  name: 'openTasks',
  group: 'block',
  atom: true,
  selectable: true,
  addOptions: () => ({ nodeId: null }),
  addAttributes: () => ({
    scope: { default: 'note', parseHTML: (el) => el.getAttribute('data-scope') ?? 'note', renderHTML: (a) => ({ 'data-scope': a.scope as string }) },
  }),
  parseHTML: () => [{ tag: 'div[data-open-tasks]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-open-tasks': '', class: 'ed-live-static' }), '☑'],
  addNodeView: () => ReactNodeViewRenderer(OpenTasksView),
});

/** "Verknüpfte Dokumente": what this note is linked to, live. */
export const LinkedNodes = Node.create<PageOptions>({
  name: 'linkedNodes',
  group: 'block',
  atom: true,
  selectable: true,
  addOptions: () => ({ nodeId: null }),
  parseHTML: () => [{ tag: 'div[data-linked]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-linked': '', class: 'ed-live-static' }), '↔'],
  addNodeView: () => ReactNodeViewRenderer(LinkedView),
});

/** Blocks that can carry an anchor id (`#b-…`), set only when someone copies a link to them. */
export const BLOCK_TYPES = [
  'paragraph', 'heading', 'bulletList', 'orderedList', 'taskList', 'blockquote', 'callout', 'codeBlock', 'table', 'toggle', 'columns',
  'embed', 'openTasks', 'linkedNodes', 'ink', 'horizontalRule',
];

/** Anchor ids for "Link zum Block kopieren", and the alignment of table cells. */
export const BlockAttrs = Extension.create({
  name: 'blockAttrs',
  addGlobalAttributes: () => [
    {
      types: BLOCK_TYPES,
      attributes: {
        bid: { default: null, keepOnSplit: false, parseHTML: (el) => el.getAttribute('data-bid'), renderHTML: (a) => (a.bid ? { 'data-bid': a.bid as string } : {}) },
      },
    },
    {
      types: ['tableCell', 'tableHeader'],
      attributes: {
        align: {
          default: null,
          parseHTML: (el) => el.style.textAlign || null,
          renderHTML: (a) => (a.align ? { style: `text-align: ${a.align as string}` } : {}),
        },
      },
    },
  ],
});
