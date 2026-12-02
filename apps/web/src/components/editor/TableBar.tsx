import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { TableMap, selectionCell } from '@tiptap/pm/tables';
import { BetweenHorizontalEnd, BetweenVerticalEnd, PanelTop, TextAlignCenter, TextAlignEnd, TextAlignStart, Trash2 } from 'lucide-react';
import { useEffect, useState, type RefObject } from 'react';
import { useT } from '../../i18n';
import { MoreMenu } from '../ui';

const ALIGNS = [null, 'center', 'right'] as const;
const ALIGN_ICON = { left: TextAlignStart, center: TextAlignCenter, right: TextAlignEnd };

/** Where the table around the cursor is, relative to the editor surface (or null outside a table). */
function tableBox(editor: Editor, surface: HTMLElement | null): { left: number; top: number; width: number } | null {
  if (!surface || !editor.isEditable) return null;
  const { $from } = editor.state.selection;
  for (let d = $from.depth; d > 0; d--) {
    if ($from.node(d).type.name !== 'table') continue;
    const dom = editor.view.nodeDOM($from.before(d));
    if (!(dom instanceof HTMLElement)) return null;
    const r = dom.getBoundingClientRect();
    const s = surface.getBoundingClientRect();
    return { left: r.left - s.left, top: r.top - s.top, width: r.width };
  }
  return null;
}

/** Puts the cursor `dRow` rows down and `dCol` columns right of the current cell (`null`: first column). */
function moveCell(editor: Editor, dRow: number, dCol: number | null): void {
  const { state } = editor;
  const $cell = selectionCell(state);
  const table = $cell.node(-1);
  const start = $cell.start(-1);
  const map = TableMap.get(table);
  const rect = map.findCell($cell.pos - start);
  const row = rect.top + dRow;
  const col = dCol === null ? 0 : rect.left + dCol;
  if (row >= map.height || col >= map.width) return;
  const pos = start + map.map[row * map.width + col]!;
  editor.view.dispatch(state.tr.setSelection(TextSelection.near(state.doc.resolve(pos + 1))));
}

/**
 * The table's own toolbar, floating above it while the cursor is in a cell: add a row or a
 * column, header row on/off, cell alignment, and the deletes behind "…". An overlay — the table
 * never moves. Tab / Shift-Tab walk the cells (Tab in the last cell adds a row).
 */
export function TableBar({ editor, surface }: { editor: Editor; surface: RefObject<HTMLElement | null> }) {
  const t = useT();
  const [box, setBox] = useState<ReturnType<typeof tableBox>>(null);
  useEffect(() => {
    const update = () => setBox(tableBox(editor, surface.current));
    editor.on('transaction', update);
    window.addEventListener('resize', update);
    return () => {
      editor.off('transaction', update);
      window.removeEventListener('resize', update);
    };
  }, [editor, surface]);
  if (!box) return null;
  const align = (editor.getAttributes('tableCell').align ?? editor.getAttributes('tableHeader').align ?? null) as (typeof ALIGNS)[number];
  const next = ALIGNS[(ALIGNS.indexOf(align) + 1) % ALIGNS.length]!;
  const AlignIcon = ALIGN_ICON[align ?? 'left'];
  const chain = () => editor.chain().focus();
  const btn = (label: string, run: () => void, icon: React.ReactNode, on = false) => (
    <button type="button" className={`icon-btn ${on ? 'on' : ''}`} aria-label={label} title={label} aria-pressed={on || undefined} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      {icon}
    </button>
  );
  return (
    <div className="ed-table-bar" role="toolbar" aria-label={t('editor.table.title')} style={{ left: box.left + box.width, top: box.top }}>
      {btn(t('editor.table.addRow'), () => chain().addRowAfter().run() && moveCell(editor, 1, null), <BetweenHorizontalEnd />)}
      {btn(t('editor.table.addColumn'), () => chain().addColumnAfter().run() && moveCell(editor, 0, 1), <BetweenVerticalEnd />)}
      {btn(t('editor.table.headerRow'), () => chain().toggleHeaderRow().run(), <PanelTop />, editor.isActive('tableHeader'))}
      {btn(t('editor.table.align', { align: t(`editor.table.aligns.${align ?? 'left'}`) }), () => chain().setCellAttribute('align', next).run(), <AlignIcon />)}
      <MoreMenu
        items={[
          { icon: Trash2, label: t('editor.table.deleteRow'), onSelect: () => chain().deleteRow().run() },
          { icon: Trash2, label: t('editor.table.deleteColumn'), onSelect: () => chain().deleteColumn().run() },
          { icon: Trash2, label: t('editor.table.deleteTable'), onSelect: () => chain().deleteTable().run(), danger: true },
        ]}
      />
    </div>
  );
}
