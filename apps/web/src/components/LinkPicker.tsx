import { useQuery } from '@tanstack/react-query';
import { Link2, Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useT } from '../i18n';
import { typeLabel } from '../lib/format';
import { useDropActions, type TargetNode } from './drop';
import { NodeIcon } from './ui';

/**
 * The keyboard and click alternative to dragging one node onto another: search a node and link
 * it to `source`. The kind follows the target (an event gets notes, a topic membership, …).
 */
export function LinkPicker({
  source,
  onClose,
  onPick,
  placeholder,
}: {
  source: TargetNode;
  onClose: () => void;
  /** Replaces the default "link source → target", e.g. "add target to this case". */
  onPick?: (target: { id: string; type: string; title: string }) => void;
  placeholder?: string;
}) {
  const t = useT();
  const actions = useDropActions();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const suggest = useQuery({ queryKey: ['suggest', q.trim()], queryFn: () => api.suggest(q.trim()), enabled: q.trim().length > 0 });
  const items = (suggest.data ?? []).filter((s) => s.id !== source.id).slice(0, 10);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => setSel(0), [q]);

  const pick = (target: { id: string; type: string; title: string }) => {
    if (onPick) {
      onPick(target);
      onClose();
      return;
    }
    // Linking source → target is what dropping the source on the target does.
    const action = actions.ontoNode(target).node?.({ id: source.id, type: source.type, title: source.title });
    void action?.run();
    onClose();
  };

  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div
        className="palette"
        role="dialog"
        aria-label={t('linker.title')}
        onMouseDown={(e) => e.stopPropagation()}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onClose();
          else if (e.key === 'ArrowDown') {
            e.preventDefault();
            setSel((s) => Math.min(s + 1, items.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setSel((s) => Math.max(s - 1, 0));
          } else if (e.key === 'Enter' && items[sel]) {
            e.preventDefault();
            pick(items[sel]!);
          }
        }}
      >
        <div className="palette-input">
          <Link2 />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder ?? t('linker.placeholder', { title: source.title ?? t('common.untitled') })} aria-label={t('linker.title')} />
        </div>
        <div className="palette-list">
          {items.map((s, i) => (
            <div key={s.id} className={`row ${i === sel ? 'selected' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => pick(s)}>
              <NodeIcon type={s.type} />
              <span className="row-title">{s.title}</span>
              <span className="row-meta">{typeLabel(s.type)}</span>
            </div>
          ))}
          {!q.trim() && (
            <div className="empty">
              <Search size={14} style={{ verticalAlign: -2 }} /> {t('linker.hint')}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
