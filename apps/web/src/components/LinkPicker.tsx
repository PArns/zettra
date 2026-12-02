import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { useT } from '../i18n';
import { useDropActions, type TargetNode } from './drop';
import { ResultRow } from './ResultRow';
import { Portal } from './ui';

/**
 * The keyboard and click alternative to dragging one node onto another: search a node and link
 * it to `source`. The kind follows the target (an event gets notes, a topic membership, …).
 * One big search field, rich result rows and a quiet key footer, like the "/" palette.
 */
export function LinkPicker({
  source,
  onClose,
  onPick,
  placeholder,
  confirmLabel,
  types,
}: {
  source: TargetNode;
  onClose: () => void;
  /** Replaces the default "link source → target", e.g. "add target to this case". */
  onPick?: (target: { id: string; type: string; title: string }) => void;
  /** The context line above the field, e.g. "„X“ verknüpfen mit …". */
  placeholder?: string;
  /** What Enter does, shown in the footer ("verknüpfen", "hinzufügen"). */
  confirmLabel?: string;
  /** Only these node types (e.g. ['person'] for an assignee). */
  types?: string[];
}) {
  const t = useT();
  const actions = useDropActions();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dq = q.trim();
  const suggest = useQuery({ queryKey: ['suggest', dq], queryFn: () => api.suggest(dq), enabled: dq.length > 0, placeholderData: keepPreviousData });
  // With an empty query, the last few entries are the likely candidates.
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, staleTime: 30_000 });
  const fits = (n: { id: string; type: string }) => n.id !== source.id && (!types || types.includes(n.type));
  const recent = (dash.data?.recent ?? [])
    .filter(fits)
    .slice(0, 5)
    .map((n) => ({ id: n.id, type: n.type, title: n.title ?? t('common.untitled'), occurredAt: n.occurred_at ?? null, meta: null }));
  const items = dq ? (suggest.data ?? []).filter(fits).slice(0, 10) : recent;
  useEffect(() => input.current?.focus(), []);
  useEffect(() => setSel(0), [dq]);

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
    <Portal>
      <div className="palette-backdrop" onMouseDown={onClose}>
        <div
          className="palette picker"
          role="dialog"
          aria-labelledby="picker-title"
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
          <div className="picker-head">
            <h2 id="picker-title" className="picker-context">
              {placeholder ?? t('linker.placeholder', { title: source.title ?? t('common.untitled') })}
            </h2>
            <label className="picker-field">
              <Search />
              <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('linker.search')} aria-label={t('linker.search')} />
            </label>
          </div>
          {(dq || items.length > 0) && (
            <div className={`palette-list ${suggest.isFetching ? 'is-fetching' : ''}`} role="listbox" aria-label={t('linker.search')}>
              {!dq && <div className="palette-group">{t('linker.recent')}</div>}
              {items.map((s, i) => (
                <ResultRow
                  key={s.id}
                  id={s.id}
                  type={s.type}
                  title={s.title}
                  date={s.occurredAt ?? null}
                  meta={s.meta ?? null}
                  selected={i === sel}
                  onHover={() => setSel(i)}
                  onOpen={() => pick(s)}
                  draggable={false}
                />
              ))}
              {dq && suggest.isSuccess && items.length === 0 && <div className="empty">{t('linker.empty')}</div>}
            </div>
          )}
          <div className="palette-foot">
            <span>
              <span className="kbd">↑↓</span> {t('linker.move')}
            </span>
            <span>
              <span className="kbd">↵</span> {confirmLabel ?? t('linker.link')}
            </span>
            <span>
              <span className="kbd">esc</span> {t('linker.close')}
            </span>
          </div>
        </div>
      </div>
    </Portal>
  );
}
