import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type ReactNodeViewProps } from '@tiptap/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../../api';
import { useT } from '../../i18n';
import type { StrokePayload } from '../../lib/meeting';
import { InkCanvas, type InkStroke } from '../InkCanvas';
import { useToast } from '../ui';

/** Sheet height in page units (width 1000): a landscape block, not a whole page. */
const SHEET_H = 560;

/** randomUUID only exists in secure contexts; a phone on the LAN over http still draws. */
export const uuid = (): string =>
  crypto.randomUUID?.() ??
  '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, (c) => (Number(c) ^ (crypto.getRandomValues(new Uint8Array(1))[0]! & (15 >> (Number(c) / 4)))).toString(16));

/**
 * "Handschrift": a block in a page that holds a drawing sheet. The page JSON keeps only the block's
 * id; the strokes live per note and block on the server (`ink_stroke`), so typing never rewrites them.
 */
export const InkBlock = Node.create<{ nodeId: string | null }>({
  name: 'ink',
  group: 'block',
  atom: true,
  selectable: true,
  addOptions: () => ({ nodeId: null }),
  addAttributes: () => ({
    id: { default: null, parseHTML: (el) => el.getAttribute('data-ink'), renderHTML: (a) => ({ 'data-ink': a.id as string }) },
  }),
  parseHTML: () => [{ tag: 'div[data-ink]' }],
  renderHTML: ({ HTMLAttributes }) => ['div', mergeAttributes(HTMLAttributes, { class: 'ed-ink' })],
  addNodeView() {
    // Pointer events on the sheet belong to the pen, not to ProseMirror's selection.
    return ReactNodeViewRenderer(InkView, { stopEvent: ({ event }) => (event.target as HTMLElement | null)?.tagName === 'CANVAS' });
  },
});

function InkView({ node, editor, extension }: ReactNodeViewProps) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const nodeId = (extension.options as { nodeId: string | null }).nodeId;
  const blockId = node.attrs.id as string | null;
  const key = ['ink', nodeId, blockId];
  const strokes = useQuery({ queryKey: key, queryFn: () => api.inkStrokes(nodeId!, blockId!), enabled: !!nodeId && !!blockId });
  const failed = (e: Error) => {
    toast(t('common.error', { message: e.message }));
    void qc.invalidateQueries({ queryKey: key });
  };
  const onStroke = (payload: StrokePayload) => {
    const s = { id: uuid(), payload };
    qc.setQueryData<InkStroke[]>(key, (old = []) => [...old, s]);
    api.addInk(nodeId!, blockId!, [s]).catch(failed);
  };
  const onErase = (ids: string[]) => {
    qc.setQueryData<InkStroke[]>(key, (old = []) => old.filter((s) => !ids.includes(s.id)));
    api.deleteInk(nodeId!, ids).catch(failed);
  };
  return (
    <NodeViewWrapper className="ed-ink" contentEditable={false}>
      <InkCanvas
        strokes={strokes.data ?? []}
        onStroke={onStroke}
        onErase={onErase}
        readOnly={!editor.isEditable || !nodeId || !blockId}
        sheetHeight={SHEET_H}
        label={t('editor.slash.ink')}
      />
    </NodeViewWrapper>
  );
}
