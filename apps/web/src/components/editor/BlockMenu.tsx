import type { ChainedCommands, Editor, JSONContent } from '@tiptap/core';
import { roveFocus } from '../../lib/keys';
import { TextSelection } from '@tiptap/pm/state';
import { ArrowDown, ArrowUp, Copy, FileInput, LinkHorizontal, Trash2 } from 'lucide-react';
import { useLayoutEffect, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { Portal, useDismiss, useToast } from '../ui';
import { uuid } from './InkBlock';
import { SLASH, TURN_INTO, type SlashHost } from './slash';

/** Undo a wrapper or list, so "Text" turns a list or a box back into plain lines. */
const UNWRAP: Record<string, (c: ChainedCommands) => ChainedCommands> = {
  bulletList: (c) => c.toggleBulletList(),
  orderedList: (c) => c.toggleOrderedList(),
  taskList: (c) => c.toggleTaskList(),
  blockquote: (c) => c.lift('blockquote'),
  callout: (c) => c.lift('callout'),
  toggle: (c) => c.lift('toggle'),
};

/** Selects the whole content of the top-level block at `pos` (so commands apply to all its lines). */
function selectBlock(editor: Editor, pos: number): ChainedCommands {
  return editor.chain().focus().command(({ tr }) => {
    const node = tr.doc.nodeAt(pos);
    if (!node) return false;
    tr.setSelection(TextSelection.between(tr.doc.resolve(pos + 1), tr.doc.resolve(pos + node.nodeSize - 1)));
    return true;
  });
}

export function turnInto(editor: Editor, pos: number, key: string, host: SlashHost): void {
  const node = editor.state.doc.nodeAt(pos);
  const item = SLASH.find((s) => s.key === key);
  if (!node || !item) return;
  const chain = selectBlock(editor, pos);
  const unwrap = UNWRAP[node.type.name];
  void (key === 'text' && unwrap ? unwrap(chain) : item.run(unwrap && key !== node.type.name ? unwrap(chain) : chain, host)).run();
}

const strip = (n: JSONContent): JSONContent => ({ ...n, ...(n.attrs ? { attrs: { ...n.attrs, bid: null } } : {}), ...(n.content ? { content: n.content.map(strip) } : {}) });

/**
 * The ⋮⋮ menu of a block: turn it into another block, duplicate, move, copy a link to it, turn
 * its @-links into cards, delete. Opens next to the handle; Escape or a click outside closes it.
 */
export function BlockMenu({ editor, pos, anchor, noteId, host, onClose }: { editor: Editor; pos: number; anchor: DOMRect; noteId: string; host: SlashHost; onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const ref = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState({ left: anchor.right + 6, top: anchor.top });
  useDismiss(true, onClose, ref);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const vw = document.documentElement.clientWidth;
    const vh = window.innerHeight;
    setAt({ left: Math.max(8, Math.min(anchor.right + 6, vw - el.offsetWidth - 8)), top: Math.max(8, Math.min(anchor.top, vh - el.offsetHeight - 8)) });
    el.querySelector<HTMLElement>('button')?.focus();
  }, [anchor]);
  const node = editor.state.doc.nodeAt(pos);
  if (!node) return null;
  const $pos = editor.state.doc.resolve(pos);
  const index = $pos.index(0);
  // A line of nothing but @-links can become cards (one per link); a sentence around them stays text.
  const mentions: Array<{ id: string; label: string }> = [];
  let onlyLinks = node.type.name === 'paragraph' && node.childCount > 0;
  node.forEach((n) => {
    if (n.type.name === 'mention') mentions.push({ id: String(n.attrs.id), label: String(n.attrs.label ?? '') });
    else if (!(n.isText && !n.text?.trim())) onlyLinks = false;
  });
  const run = (fn: () => void) => () => {
    fn();
    onClose();
  };
  const move = (dir: -1 | 1) => {
    const doc = editor.state.doc;
    const other = doc.child(index + dir);
    const tr = editor.state.tr;
    if (dir === -1) {
      const start = pos - other.nodeSize;
      tr.delete(pos, pos + node.nodeSize).insert(start, node);
      tr.setSelection(TextSelection.near(tr.doc.resolve(start + 1)));
    } else {
      tr.delete(pos, pos + node.nodeSize).insert(pos + other.nodeSize, node);
      tr.setSelection(TextSelection.near(tr.doc.resolve(pos + other.nodeSize + 1)));
    }
    editor.view.dispatch(tr.scrollIntoView());
    editor.commands.focus();
  };
  const copyLink = () => {
    let bid = node.attrs.bid as string | null | undefined;
    if (!bid) {
      bid = uuid().slice(0, 8);
      editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, 'bid', bid));
    }
    const href = `${location.origin}/n/${noteId}#b-${bid}`;
    void navigator.clipboard?.writeText(href).then(
      () => toast(t('editor.blockMenu.linkCopied')),
      () => toast(href),
    );
  };
  return (
    <Portal>
      <div ref={ref} className="menu menu-icons ed-block-menu" role="menu" aria-label={t('editor.blockMenu.title')} onKeyDown={(e) => (e.key === 'Tab' ? onClose() : roveFocus(e, [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')], { orientation: 'both', wrap: true }))} style={{ position: 'fixed', left: at.left, top: at.top }}>
        <div className="ed-block-menu-label">{t('editor.blockMenu.turnInto')}</div>
        <div className="ed-block-menu-grid">
          {TURN_INTO.map((key) => {
            const item = SLASH.find((s) => s.key === key)!;
            return (
              <button key={key} type="button" role="menuitem" title={t(`editor.slash.${key}` as 'editor.slash.text')} onClick={run(() => turnInto(editor, pos, key, host))}>
                {item.icon}
                <span>{t(`editor.slash.${key}` as 'editor.slash.text')}</span>
              </button>
            );
          })}
        </div>
        <hr />
        <button type="button" role="menuitem" onClick={run(() => editor.chain().focus().insertContentAt(pos + node.nodeSize, strip(node.toJSON() as JSONContent)).run())}>
          <Copy /> {t('editor.blockMenu.duplicate')}
        </button>
        {index > 0 && (
          <button type="button" role="menuitem" onClick={run(() => move(-1))}>
            <ArrowUp /> {t('editor.blockMenu.moveUp')}
          </button>
        )}
        {index < editor.state.doc.childCount - 1 && (
          <button type="button" role="menuitem" onClick={run(() => move(1))}>
            <ArrowDown /> {t('editor.blockMenu.moveDown')}
          </button>
        )}
        <button type="button" role="menuitem" onClick={run(copyLink)}>
          <LinkHorizontal /> {t('editor.blockMenu.copyLink')}
        </button>
        {onlyLinks && mentions.length > 0 && (
          <button
            type="button"
            role="menuitem"
            onClick={run(() =>
              editor
                .chain()
                .focus()
                .insertContentAt({ from: pos, to: pos + node.nodeSize }, mentions.map((m) => ({ type: 'embed', attrs: { id: m.id, label: m.label } })))
                .run(),
            )}
          >
            <FileInput /> {t('editor.blockMenu.toCard')}
          </button>
        )}
        <button type="button" role="menuitem" className="danger" onClick={run(() => editor.chain().focus().deleteRange({ from: pos, to: pos + node.nodeSize }).run())}>
          <Trash2 /> {t('editor.blockMenu.delete')}
        </button>
      </div>
    </Portal>
  );
}
