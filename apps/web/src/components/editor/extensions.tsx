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
  Pilcrow,
  Quote,
  Table,
} from 'lucide-react';
import type { ReactNode } from 'react';
import { api } from '../../api';
import type { t as T } from '../../i18n';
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
}

const SLASH: SlashItem[] = [
  { key: 'text', icon: <Pilcrow />, run: (c) => c.setParagraph() },
  { key: 'h1', icon: <Heading1 />, run: (c) => c.setHeading({ level: 1 }) },
  { key: 'h2', icon: <Heading2 />, run: (c) => c.setHeading({ level: 2 }) },
  { key: 'h3', icon: <Heading3 />, run: (c) => c.setHeading({ level: 3 }) },
  { key: 'bullet', icon: <List />, run: (c) => c.toggleBulletList() },
  { key: 'numbered', icon: <ListOrdered />, run: (c) => c.toggleOrderedList() },
  { key: 'todo', icon: <CheckSquare />, run: (c) => c.toggleTaskList() },
  { key: 'quote', icon: <Quote />, run: (c) => c.toggleBlockquote() },
  { key: 'callout', icon: <Info />, run: (c) => c.wrapIn('callout') },
  { key: 'divider', icon: <Minus />, run: (c) => c.setHorizontalRule() },
  { key: 'code', icon: <Code />, run: (c) => c.toggleCodeBlock() },
  { key: 'table', icon: <Table />, run: (c) => c.insertTable({ rows: 3, cols: 3, withHeaderRow: true }) },
  { key: 'mention', icon: <AtSign />, run: (c) => c.insertContent('@') },
];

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
          items: ({ query }) => {
            const q = query.toLowerCase();
            return SLASH.filter((s) => !q || label(s.key).toLowerCase().includes(q) || s.key.startsWith(q));
          },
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

/** Everything the page editor understands — also used to render old versions read-only. */
export function pageExtensions(t: typeof T): Extensions {
  return [
    StarterKit.configure({ link: { openOnClick: false, autolink: true, defaultProtocol: 'https' } }),
    TaskList,
    TaskItem.configure({ nested: true }),
    TableKit.configure({ table: { resizable: false } }),
    Callout,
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
