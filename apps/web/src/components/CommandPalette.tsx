import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { ArrowRight, Link2, NotebookPen, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type SearchMeta } from '../api';
import { useT } from '../i18n';
import { fieldLabel, fieldValue, formatDate, typeLabel } from '../lib/format';
import { useDomain } from './domain';
import { useNewNote } from './editor/NewNote';
import { ResultRow } from './ResultRow';
import { Portal, StatusPill } from './ui';
import { Thumb } from './Thumb';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

type Item = { key: string; id: string; type: string; title: string; snippet?: string | null; date?: string | null; group: string; meta?: SearchMeta | null; summary?: string | null };

/**
 * Quick search (`/` or ⌘K): title typeahead plus full hybrid search as rich rows, with a preview of
 * the focused result. ↑↓ move, Enter opens, Tab or → moves into the preview.
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const dq = useDebounced(q.trim(), 140);
  const { domain } = useDomain();
  const newNote = useNewNote();

  const suggest = useQuery({ queryKey: ['suggest', dq], queryFn: () => api.suggest(dq), enabled: dq.length > 0, placeholderData: keepPreviousData });
  const search = useQuery({ queryKey: ['search', dq, domain], queryFn: () => api.search(dq, undefined, domain), enabled: dq.length > 1, placeholderData: keepPreviousData });

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const hits = new Map((search.data?.hits ?? []).map((h) => [h.node.id, h]));
    const seen = new Set<string>();
    for (const s of suggest.data ?? []) {
      seen.add(s.id);
      const h = hits.get(s.id);
      out.push({
        key: `s${s.id}`,
        id: s.id,
        type: s.type,
        title: s.title,
        snippet: h?.snippet ?? null,
        date: h?.node.occurredAt ?? s.occurredAt ?? null,
        group: t('palette.groupTitle'),
        meta: h?.meta ?? s.meta ?? null,
        summary: s.summary ?? h?.node.summary ?? null,
      });
    }
    for (const h of search.data?.hits ?? []) {
      if (seen.has(h.node.id)) continue;
      out.push({
        key: `h${h.node.id}`,
        id: h.node.id,
        type: h.node.type,
        title: h.node.title ?? t('common.untitled'),
        snippet: h.snippet,
        date: h.node.occurredAt ?? null,
        group: t('palette.groupContent'),
        meta: h.meta ?? null,
        summary: h.node.summary,
      });
    }
    return out.slice(0, 20);
  }, [suggest.data, search.data, t]);

  useEffect(() => input.current?.focus(), []);
  // Keep the focused row while results refresh: follow its id, else fall back to the first row.
  const selId = useRef<string | null>(null);
  useEffect(() => {
    const i = items.findIndex((it) => it.id === selId.current);
    setSel(i >= 0 ? i : 0);
  }, [items]);
  useEffect(() => {
    selId.current = items[sel]?.id ?? null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel]);
  const focused = items[sel];
  // Key fields and the summary come from the node itself; the card facts from the hit's meta.
  const preview = useQuery({ queryKey: ['node', focused?.id], queryFn: () => api.node(focused!.id), enabled: !!focused, staleTime: 30_000, placeholderData: keepPreviousData });
  const refreshing = (suggest.isFetching || search.isFetching) && items.length > 0;

  const go = (item?: Item) => {
    if (item) navigate(item.type === 'supertag' ? `/types/${item.id}` : `/n/${item.id}`);
    else if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
    // Empty query: the one action offered is a new note.
    else newNote.create();
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, items.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(items[sel]);
    } else if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && (e.target as HTMLInputElement).selectionStart === q.length)) {
      if (focused && previewRef.current) {
        e.preventDefault();
        previewRef.current.focus();
      }
    } else if (e.key === 'ArrowLeft' && e.target === previewRef.current) input.current?.focus();
  };

  let lastGroup = '';
  const d = preview.data;
  return (
    <Portal>
      <div className="palette-backdrop" onMouseDown={onClose}>
        <div className="palette quick" role="dialog" aria-label={t('palette.placeholder')} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
          <div className="palette-input">
            <Search />
            <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('palette.placeholder')} aria-label={t('palette.placeholder')} />
            <span className="kbd">esc</span>
          </div>
          <div className="palette-body">
            <div className={`palette-list ${refreshing ? 'is-fetching' : ''}`} role="listbox" aria-busy={refreshing}>
              {items.map((item, i) => {
                const header = item.group !== lastGroup ? <div className="palette-group">{item.group}</div> : null;
                lastGroup = item.group;
                return (
                  <div key={item.key}>
                    {header}
                    <ResultRow
                      id={item.id}
                      type={item.type}
                      title={item.title}
                      snippet={item.snippet}
                      date={item.date}
                      meta={item.meta}
                      selected={i === sel}
                      onHover={() => setSel(i)}
                      onOpen={() => go(item)}
                      draggable={false}
                    />
                  </div>
                );
              })}
              {q.trim() && (
                <div className={`row all-results ${sel === items.length ? 'selected' : ''}`} onMouseEnter={() => setSel(items.length)} onClick={() => go()}>
                  <ArrowRight />
                  <div className="row-title">{t('palette.allResults', { q: q.trim() })}</div>
                </div>
              )}
              {!q.trim() && (
                <>
                  <div className="row all-results selected" onClick={() => go()}>
                    <NotebookPen />
                    <div className="row-title">{t('notes.new')}</div>
                    <span className="kbd">↵</span>
                  </div>
                  <div className="empty">{t('palette.empty')}</div>
                </>
              )}
            </div>
            {focused && (
              <aside className="palette-preview" ref={previewRef} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && go(focused)} aria-label={t('palette.preview')}>
                {d ? (
                  <div className={`preview-inner ${d.node.id === focused.id ? '' : 'is-stale'}`}>
                    <Thumb
                      key={d.node.id}
                      id={d.node.id}
                      type={d.node.type}
                      kind={d.node.content_kind}
                      available={!!items.find((it) => it.id === d.node.id)?.meta?.thumb}
                      className="preview-thumb"
                      sheet={{
                        text: d.pages.map((pg) => pg.text).join('\n'),
                        ...(d.node.type === 'email'
                          ? { from: d.edges.find((e) => e.kind === 'sender' && e.direction === 'out')?.other_title ?? null, subject: d.node.title }
                          : {}),
                      }}
                    />
                    <div className="preview-kicker">
                      {typeLabel(d.node.type)} · {formatDate(d.node.occurred_at)}
                    </div>
                    <h3 className="preview-title">{d.node.title ?? t('common.untitled')}</h3>
                    {d.node.summary && <p className="preview-summary">{d.node.summary}</p>}
                    <dl className="preview-facts">
                      {d.fields
                        .filter((f) => f.review !== 'rejected')
                        .slice(0, 5)
                        .map((f) => (
                          <div key={f.id}>
                            <dt>{fieldLabel(f.key)}</dt>
                            <dd>{fieldValue(f)}</dd>
                          </div>
                        ))}
                    </dl>
                    <div className="preview-foot">
                      <StatusPill status={d.node.status} />
                      <span className="chip-tone muted">
                        <Link2 size={12} /> {t('palette.links', { count: d.connections ?? d.edges.length })}
                      </span>
                    </div>
                    <button type="button" className="btn primary preview-open" onClick={() => go(items.find((it) => it.id === d.node.id) ?? focused)}>
                      {t('palette.openItem')} <ArrowRight />
                    </button>
                  </div>
                ) : (
                  <div className="empty">{t('common.loading')}</div>
                )}
              </aside>
            )}
          </div>
          <div className="palette-foot">
            <span>
              <span className="kbd">↑↓</span> {t('palette.move')}
            </span>
            <span>
              <span className="kbd">↵</span> {t('palette.open')}
            </span>
            <span>
              <span className="kbd">⇥</span> {t('palette.toPreview')}
            </span>
            <span>
              <span className="kbd">esc</span> {t('palette.close')}
            </span>
            {search.data && <span style={{ marginLeft: 'auto' }}>{t('palette.took', { ms: search.data.tookMs })}</span>}
          </div>
        </div>
      </div>
    </Portal>
  );
}
