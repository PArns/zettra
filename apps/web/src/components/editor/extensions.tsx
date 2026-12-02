import { Extension, type Editor, type Extensions } from '@tiptap/core';
import Mention from '@tiptap/extension-mention';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';
import { Placeholder } from '@tiptap/extensions';
import { Markdown } from '@tiptap/markdown';
import { NodeSelection, Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';
import { ReactNodeViewRenderer } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import Suggestion from '@tiptap/suggestion';
import { CalendarDays } from 'lucide-react';
import { formatShortDay, typeLabel } from '../../lib/format';
import { NodeIcon } from '../ui';
import { api } from '../../api';
import type { t as T } from '../../i18n';
import { BlockAttrs, Callout, Column, Columns, DateChip, Embed, Highlight, LinkedNodes, OpenTasks, Toggle } from './blocks';
import { MentionView } from './BlockViews';
import { CodeHighlight } from './code';
import { InkBlock } from './InkBlock';
import { dateSuggestions } from './links';
import { SLASH, slashEntries, recentSlash, rememberSlash, type SlashEntry, type SlashHost, type SlashItem } from './slash';
import { menuRender } from './SuggestionMenu';

export { Callout };

/** What the page around the editor offers its blocks: the file picker and the ⋮⋮ menu. */
export interface EditorHost extends SlashHost {
  openBlockMenu: (pos: number, anchor: DOMRect) => void;
}
const NO_HOST: EditorHost = { pickFiles: () => {}, openBlockMenu: () => {} };

/** The "/" menu; `items`: the blocks offered (the quick note offers a few). */
export function slashCommand(t: typeof T, host: SlashHost, items: SlashItem[] = SLASH) {
  const label = (k: string) => t(`editor.slash.${k}` as Parameters<typeof T>[0]);
  return Extension.create({
    name: 'slashCommand',
    addProseMirrorPlugins() {
      return [
        Suggestion<SlashEntry>({
          editor: this.editor,
          pluginKey: new PluginKey('slashCommand'),
          char: '/',
          allow: ({ editor }) => !editor.isActive('codeBlock'),
          items: ({ query }) => slashEntries(query, label, recentSlash(), items),
          command: ({ editor, range, props }) => {
            rememberSlash(props.item.key);
            void props.item.run(editor.chain().focus().deleteRange(range), host).run();
          },
          render: menuRender<SlashEntry>(
            ({ item, section }) => ({
              key: item.key,
              label: label(item.key),
              icon: item.icon,
              desc: t(`editor.slashDesc.${item.key}` as Parameters<typeof T>[0]),
              ...(section ? { section: t(`editor.slashGroup.${section}`) } : {}),
            }),
            () => t('editor.noCommand'),
          ),
        }),
      ];
    },
  });
}

interface MentionItem {
  id: string;
  label: string;
  type: string;
  /** Set for a date chip offered for what was typed ("@morgen"). */
  date?: string;
}

/** A mention row: the type's icon and its translated label, never the raw type key. */
const mentionMenuItem = (m: MentionItem) =>
  m.date
    ? { key: m.id, label: formatShortDay(m.date), hint: m.label, icon: <CalendarDays size={15} /> }
    : { key: m.id, label: m.label, hint: typeLabel(m.type), icon: <NodeIcon type={m.type} size={15} /> };

/** Nodes first; a date the text reads as ("morgen", "Freitag", "15.12.") follows as a chip. */
const mentionItems = async ({ query }: { query: string }): Promise<MentionItem[]> => {
  if (!query.trim()) return [];
  const dates = dateSuggestions(query, new Date().toLocaleDateString('en-CA')).map((d) => ({ id: `date:${d.date}`, label: d.phrase, type: 'date', date: d.date }));
  const nodes = (await api.suggest(query)).slice(0, 8 - dates.length).map((s) => ({ id: s.id, label: s.title, type: s.type }));
  return [...nodes, ...dates];
};

/** Inserts the picked node as a mention, or a picked date as a chip, then a space. */
const mentionCommand = ({ editor, range, props: attrs }: { editor: Editor; range: { from: number; to: number }; props: object }) => {
  const props = attrs as MentionItem; // the picked row (Suggestion passes the item through)
  if (editor.state.selection.$to.nodeAfter?.text?.startsWith(' ')) range.to += 1;
  const node = props.date ? { type: 'date', attrs: { date: props.date } } : { type: 'mention', attrs: { id: props.id, label: props.label } };
  editor.chain().focus().insertContentAt(range, [node, { type: 'text', text: ' ' }]).run();
};

/** Drag handle: grab the grip left of a block and drop it elsewhere (ProseMirror moves the node). */
function dragHandle(label: string, host: EditorHost) {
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
            // A click (no drag) opens the block menu: turn into, duplicate, move, link, delete.
            handle.addEventListener('click', () => current !== null && host.openBlockMenu(current, handle.getBoundingClientRect()));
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

/** `@` and `[[`: entries as mentions (showing the node's live title), dates as chips. */
export function mentions(t: typeof T) {
  return Mention.extend({ addNodeView: () => ReactNodeViewRenderer(MentionView, { as: 'span' }) }).configure({
    renderHTML: ({ node }) => ['a', { href: `/n/${node.attrs.id}`, class: 'mention', 'data-mention': node.attrs.id }, `@${node.attrs.label ?? ''}`],
    renderText: ({ node }) => `@${node.attrs.label ?? ''}`,
    suggestions: [
      { char: '@', items: mentionItems, command: mentionCommand, render: menuRender<MentionItem>(mentionMenuItem, () => t('editor.mentionEmpty')) },
      {
        char: '[[',
        allowSpaces: true,
        pluginKey: new PluginKey('pageLink'),
        items: mentionItems,
        command: mentionCommand,
        render: menuRender<MentionItem>(mentionMenuItem, () => t('editor.mentionEmpty')),
      },
    ],
  });
}

/**
 * Everything the page editor understands — also used to render old versions read-only.
 * `nodeId`: the page's node, where handwriting blocks keep their strokes and live blocks query.
 * `host`: the page around the editor (file picker, block menu); absent for read-only rendering.
 */
export function pageExtensions(t: typeof T, nodeId: string | null = null, host: EditorHost = NO_HOST): Extensions {
  return [
    StarterKit.configure({ link: { openOnClick: false, autolink: true, defaultProtocol: 'https' } }),
    TaskList,
    // The checkbox's (visually hidden) label is short and in the UI language; the item's text follows it.
    TaskItem.configure({ nested: true, a11y: { checkboxLabel: (_node, checked) => t(checked ? 'editor.todoDone' : 'editor.todoOpen') } }),
    TableKit.configure({ table: { resizable: true, cellMinWidth: 72, lastColumnResizable: false } }),
    Callout,
    Toggle.configure({ openLabel: t('editor.toggleOpen'), closeLabel: t('editor.toggleClose') }),
    Columns,
    Column,
    DateChip,
    Highlight,
    Embed.configure({ nodeId }),
    OpenTasks.configure({ nodeId }),
    LinkedNodes.configure({ nodeId }),
    BlockAttrs,
    CodeHighlight,
    InkBlock.configure({ nodeId }),
    Markdown,
    Placeholder.configure({
      placeholder: ({ node }) => (node.type.name === 'heading' ? t('editor.placeholderHeading') : t('editor.placeholder')),
    }),
    mentions(t),
    slashCommand(t, host),
    dragHandle(t('editor.dragHandle'), host),
  ];
}
