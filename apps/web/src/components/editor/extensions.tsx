import { Extension, Node, mergeAttributes, type ChainedCommands, type Editor, type Extensions } from '@tiptap/core';
import Mention from '@tiptap/extension-mention';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import StarterKit from '@tiptap/starter-kit';
import Suggestion from '@tiptap/suggestion';
import { typeLabel } from '../../lib/format';
import { NodeIcon } from '../ui';
import {
  AtSign,
  CheckSquare,
  Code,
  Heading1,
  Heading2,
  Heading3,
  Info,
  List,
  ListOrdered,
  Minus,
  PenLine,
  Pilcrow,
  Quote,
  Table,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { api } from '../../api';
import type { t as T } from '../../i18n';
import { InkBlock, uuid } from './InkBlock';
import { menuRender } from './SuggestionMenu';

/** A highlighted box around blocks (Notion's callout). */
export const Callout = Node.create({
  name: 'callout',
  group: 'block',
  content: 'block+',
  defining: true,
  parseHTML: () => [{ tag: 'div[data-callout]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { 'data-callout': '', class: 'ed-callout' }), 0],
});

interface SlashItem {
  key: string;
  icon: ReactNode;
  run: (c: ChainedCommands) => ChainedCommands;
  /** Other words that find it ("aufgabe" → To-do), typed without umlauts too. */
  also: string[];
  /** Only offered once you type a filter. */
  rare?: boolean;
}

/** The six everyday blocks lead; the rest follow, and the rare ones need a filter. */
const SLASH: SlashItem[] = [
  { key: 'h2', icon: <Heading2 />, run: (c) => c.setHeading({ level: 2 }), also: ['ueberschrift', 'überschrift', 'titel', 'heading'] },
  { key: 'bullet', icon: <List />, run: (c) => c.toggleBulletList(), also: ['liste', 'aufzaehlung', 'aufzählung', 'punkte', 'list'] },
  { key: 'todo', icon: <CheckSquare />, run: (c) => c.toggleTaskList(), also: ['aufgabe', 'aufgaben', 'checkbox', 'haken', 'task'] },
  { key: 'mention', icon: <AtSign />, run: (c) => c.insertContent('@'), also: ['verweis', 'link', 'erwaehnen', 'erwähnen', 'person'] },
  { key: 'table', icon: <Table />, run: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }), also: ['tabelle'] },
  { key: 'divider', icon: <Minus />, run: (c) => c.setHorizontalRule(), also: ['trennlinie', 'linie', 'trenner', 'hr'] },
  { key: 'text', icon: <Pilcrow />, run: (c) => c.setParagraph(), also: ['absatz', 'paragraph'] },
  { key: 'h1', icon: <Heading1 />, run: (c) => c.setHeading({ level: 1 }), also: ['ueberschrift', 'überschrift', 'gross', 'groß'] },
  { key: 'numbered', icon: <ListOrdered />, run: (c) => c.toggleOrderedList(), also: ['nummer', 'nummeriert', 'zahlen'] },
  { key: 'quote', icon: <Quote />, run: (c) => c.toggleBlockquote(), also: ['zitat'] },
  { key: 'callout', icon: <Info />, run: (c) => c.wrapIn('callout'), also: ['hinweis', 'box', 'info'] },
  // A drawing sheet, then a fresh line so writing goes on below it.
  { key: 'ink', icon: <PenLine />, run: (c) => c.insertContent([{ type: 'ink', attrs: { id: uuid() } }, { type: 'paragraph' }]), also: ['handschrift', 'zeichnen', 'skizze', 'stift', 'draw', 'pen', 'sketch'] },
  { key: 'h3', icon: <Heading3 />, run: (c) => c.setHeading({ level: 3 }), also: ['ueberschrift', 'überschrift', 'klein'], rare: true },
  { key: 'code', icon: <Code />, run: (c) => c.toggleCodeBlock(), also: ['quelltext'], rare: true },
];

/** Slash items for a filter: by label, key or synonym; everything but the rare ones when empty. */
export function slashMatches(query: string, label: (key: string) => string): SlashItem[] {
  const fold = (x: string) => x.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss');
  const q = fold(query.trim());
  if (!q) return SLASH.filter((s) => !s.rare);
  return SLASH.filter((s) => [label(s.key), s.key, ...s.also].some((w) => fold(w).includes(q)));
}

function slashCommand(t: typeof T) {
  const label = (k: string) => t(`editor.slash.${k}` as Parameters<typeof T>[0]);
  return Extension.create({
    name: 'slashCommand',
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashItem>({
          editor: this.editor,
          pluginKey: new PluginKey('slashCommand'),
          char: '/',
          allow: ({ editor }) => !editor.isActive('codeBlock'),
          items: ({ query }) => slashMatches(query, label),
          command: ({ editor, range, props }) => void props.run(editor.chain().focus().deleteRange(range)).run(),
          render: menuRender<SlashItem>((s) => ({ key: s.key, label: label(s.key), icon: s.icon }), () => t('editor.noCommand')),
        }),
      ];
    },
  });
}

interface MentionItem {
  id: string;
  label: string;
  type: string;
}

/** A mention row: the type's icon and its translated label, never the raw type key. */
const mentionMenuItem = (m: MentionItem) => ({ key: m.id, label: m.label, hint: typeLabel(m.type), icon: <NodeIcon type={m.type} size={15} /> });

const mentionItems = async ({ query }: { query: string }): Promise<MentionItem[]> =>
  query.trim() ? (await api.suggest(query)).slice(0, 8).map((s) => ({ id: s.id, label: s.title, type: s.type })) : [];

/** Drag handle: grab the grip left of a block and drop it elsewhere (ProseMirror moves the node). */
function dragHandle(label: string) {
  return Extension.create({
    name: 'blockDragHandle',
    addProseMirrorPlugins() {
      let current: number | null = null;
      const blockAt = (view: EditorView, y: number): number | null => {
        const box = view.dom.getBoundingClientRect();
        const hit = view.posAtCoords({ left: box.left + 48, top: y });
        if (!hit) return null;
        const p = hit.inside >= 0 ? hit.inside : hit.pos;
        const $p = view.state.doc.resolve(p);
        const start = $p.depth === 0 ? p : $p.before(1);
        return view.state.doc.nodeAt(start) ? start : null;
      };
      return [
        new Plugin({
          key: new PluginKey('blockDragHandle'),
          view: (view) => {
            const handle = document.createElement('div');
            handle.className = 'ed-drag';
            handle.draggable = true;
            handle.title = label;
            handle.setAttribute('aria-hidden', 'true');
            handle.textContent = '⋮⋮';
            view.dom.parentElement?.appendChild(handle);
            const select = () => {
              if (current === null) return;
              view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, current)));
            };
            handle.addEventListener('mousedown', select);
            handle.addEventListener('dragstart', (e) => {
              if (current === null || !e.dataTransfer) return;
              select();
              const slice = view.state.selection.content();
              const dom = view.nodeDOM(current);
              e.dataTransfer.effectAllowed = 'move';
              e.dataTransfer.setData('text/plain', slice.content.textBetween(0, slice.content.size, '\n'));
              if (dom instanceof HTMLElement) e.dataTransfer.setDragImage(dom, 0, 0);
              view.dragging = { slice, move: true };
            });
            const onMove = (e: MouseEvent) => {
              if (!view.editable) return;
              const start = blockAt(view, e.clientY);
              const dom = start === null ? null : view.nodeDOM(start);
              if (start === null || !(dom instanceof HTMLElement)) return;
              current = start;
              const parent = view.dom.parentElement!.getBoundingClientRect();
              const r = dom.getBoundingClientRect();
              handle.style.top = `${r.top - parent.top + Math.min(r.height, 28) / 2 - 10}px`;
              handle.style.left = `${r.left - parent.left - 26}px`;
              handle.classList.add('show');
            };
            const onLeave = (e: MouseEvent) => {
              if (e.relatedTarget !== handle) handle.classList.remove('show');
            };
            view.dom.addEventListener('mousemove', onMove);
            view.dom.addEventListener('mouseleave', onLeave);
            return {
              destroy: () => {
                view.dom.removeEventListener('mousemove', onMove);
                view.dom.removeEventListener('mouseleave', onLeave);
                handle.remove();
              },
            };
          },
        }),
      ];
    },
  });
}

/** Markdown-looking plain text (headings, lists, quotes, fences, tasks) is pasted as blocks. */
const MARKDOWN_HINT = /^(#{1,6}\s|[-*+]\s|\d+\.\s|>\s|```|- \[[ xX]\]\s)|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)/m;

export function pasteMarkdown(editor: Editor, event: ClipboardEvent): boolean {
  const data = event.clipboardData;
  if (!data || data.types.includes('text/html') || editor.isActive('codeBlock')) return false;
  const text = data.getData('text/plain');
  if (!MARKDOWN_HINT.test(text)) return false;
  return editor.commands.insertContent(text, { contentType: 'markdown' });
}

/**
 * Everything the page editor understands — also used to render old versions read-only.
 * `nodeId`: the page's node, where handwriting blocks keep their strokes.
 */
export function pageExtensions(t: typeof T, nodeId: string | null = null): Extensions {
  return [
    StarterKit.configure({ link: { openOnClick: false, autolink: true, defaultProtocol: 'https' } }),
    TaskList,
    // The checkbox's (visually hidden) label is short and in the UI language; the item's text follows it.
    TaskItem.configure({ nested: true, a11y: { checkboxLabel: (_node, checked) => t(checked ? 'editor.todoDone' : 'editor.todoOpen') } }),
    TableKit.configure({ table: { resizable: false } }),
    Callout,
    InkBlock.configure({ nodeId }),
    Markdown,
    Placeholder.configure({
      placeholder: ({ node }) => (node.type.name === 'heading' ? t('editor.placeholderHeading') : t('editor.placeholder')),
    }),
    Mention.configure({
      renderHTML: ({ node }) => ['a', { href: `/n/${node.attrs.id}`, class: 'mention', 'data-mention': node.attrs.id }, `@${node.attrs.label ?? ''}`],
      renderText: ({ node }) => `@${node.attrs.label ?? ''}`,
      suggestions: [
        { char: '@', items: mentionItems, render: menuRender<MentionItem>(mentionMenuItem, () => t('editor.mentionEmpty')) },
        {
          char: '[[',
          allowSpaces: true,
          pluginKey: new PluginKey('pageLink'),
          items: mentionItems,
          render: menuRender<MentionItem>(mentionMenuItem, () => t('editor.mentionEmpty')),
        },
      ],
    }),
    slashCommand(t),
    dragHandle(t('editor.dragHandle')),
  ];
}
