import { useQuery } from '@tanstack/react-query';
import { CalendarDays, FileText, FolderOpen, Hash, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, type SearchFilters } from '../api';
import { useDomain } from '../components/domain';
import { ResultRow } from '../components/ResultRow';
import { useT } from '../i18n';
import { filtersToSegments, folderUrl, rangeLabel, sumsLabel, tagToken, withoutChip } from '../lib/tags';
import { docTypeLabel } from './TagPage';

export function SearchPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  // Bare words the user un-chipped: searched as text, not as a tag.
  const literal = (params.get('text') ?? '').split(',').filter(Boolean);
  const [input, setInput] = useState(q);
  const navigate = useNavigate();
  useEffect(() => setInput(q), [q]);
  const { domain } = useDomain();
  // Ranking internals (timings, signals, ranks) only with ?debug=1.
  const debug = params.has('debug');
  const [more, setMore] = useState({ q, n: 0 });
  const limit = 20 + (more.q === q ? more.n : 0);
  const r = useQuery({ queryKey: ['search', q, domain, literal.join(','), limit], queryFn: () => api.search(q, undefined, domain, literal, limit), enabled: q.length > 0, placeholderData: (prev) => prev });
  const submit = (next: string, text = literal) => setParams({ q: next, ...(text.length ? { text: text.join(',') } : {}) });
  const f = r.data?.filters;

  return (
    <div className="page search-page-pad">
      <form
        className="search-head"
        onSubmit={(e) => {
          e.preventDefault();
          submit(input);
        }}
      >
        <span className="page-icon">
          <Search />
        </span>
        <TagInput value={input} onChange={setInput} onPick={(v) => submit(v)} />
      </form>
      {f && <FilterChips f={f} q={q} onQuery={submit} literal={literal} />}
      {r.data && !debug && (
        <div className="search-summary">
          <p className="meta-line">
            {t('search.hits', { count: r.data.totals?.count ?? r.data.hits.length })}
            {f?.tags.map((x) => ` · ${x.title ?? x.name}`).join('')}
            {f?.types.map((x) => ` · ${docTypeLabel(x)}`).join('')}
            {f?.range && ` · ${rangeLabel(f.range)}`}
            {(r.data.totals?.sums.length ?? 0) > 0 && ` · ${t('tags.sum', { sum: sumsLabel(r.data.totals!.sums) })}`}
          </p>
          {r.data.signals.includes('date-relaxed') && <p className="meta-line">{t('search.relaxed')}</p>}
          {f && filtersToSegments(f).length > 0 && (
            <button type="button" className="btn sm ghost" onClick={() => navigate(folderUrl(filtersToSegments(f)))}>
              <FolderOpen /> {t('search.openAsFolder')}
            </button>
          )}
        </div>
      )}
      {r.data && debug && (
        <p className="meta-line">
          {t('search.summary', { count: r.data.hits.length, ms: r.data.tookMs })} (
          {Object.entries(r.data.timings)
            .map(([k, v]) => `${k} ${v}`)
            .join(' · ')}
          ) · {t('search.signals', { list: r.data.signals.join(', ') })}
          {!r.data.signals.includes('vector') && ` (${t('search.noVector')})`}
        </p>
      )}
      <div className="results search-results" role="listbox">
        {r.data?.hits.map((h) => (
          <ResultRow
            key={h.node.id}
            id={h.node.id}
            type={h.node.type}
            title={h.node.title ?? t('common.untitled')}
            snippet={h.snippet}
            date={h.node.occurredAt ?? null}
            meta={h.meta ?? null}
            facts={h.anchor?.page !== undefined ? <span>{t('search.page', { page: h.anchor.page })}</span> : null}
            onOpen={() => navigate(`/n/${h.node.id}`)}
            tabbable
            aside={
              debug ? (
                <span className="mono" title={t('search.rankTitle')}>
                  {Object.entries(h.ranks)
                    .map(([k, v]) => `${k}#${v}`)
                    .join(' ')}
                </span>
              ) : undefined
            }
          />
        ))}
        {r.data && r.data.hits.length === 0 && <div className="empty">{t('search.none')}</div>}
        {r.data && r.data.hits.length >= limit && limit < 200 && (
          <button type="button" className="btn ghost load-more" onClick={() => setMore({ q, n: limit - 20 + 40 })}>
            {t('common.loadMoreHits')}
          </button>
        )}
      </div>
    </div>
  );
}

/** The active filters as removable chips; a bare word read as a tag becomes text again when removed. */
function FilterChips({ f, q, literal, onQuery }: { f: SearchFilters; q: string; literal: string[]; onQuery: (q: string, text?: string[]) => void }) {
  const t = useT();
  const bare = f.tags.filter((x) => x.bare).map((x) => x.name);
  const chip = (key: string, icon: React.ReactNode, label: string, title: string, onRemove: () => void) => (
    <span key={key} className="chip filter-chip" title={title}>
      {icon} {label}
      <button type="button" className="chip-x" aria-label={t('search.removeFilter', { name: label })} onClick={onRemove}>
        <X />
      </button>
    </span>
  );
  return (
    <div className="chips search-chips" aria-label={t('search.filters')}>
      {f.tags.map((x) =>
        chip(
          `t-${x.name}`,
          <Hash />,
          x.title ?? x.name,
          x.ids.length ? (x.bare ? t('search.bareTag', { word: x.name }) : t('search.tagFilter')) : t('search.unknownTag'),
          () => (x.bare ? onQuery(q, [...literal, x.name]) : onQuery(withoutChip(q, { kind: 'tag', name: x.name }))),
        ),
      )}
      {f.types.map((k) => chip(`y-${k}`, <FileText />, docTypeLabel(k), t('search.typeFilter'), () => onQuery(withoutChip(q, { kind: 'type', key: k }))))}
      {f.range && chip('range', <CalendarDays />, rangeLabel(f.range), t('search.periodFilter'), () => onQuery(withoutChip(q, { kind: 'period' }, bare)))}
    </div>
  );
}

/** The search field; `#` autocompletes tags (↑/↓, Enter or Tab picks, Escape closes). */
function TagInput({ value, onChange, onPick }: { value: string; onChange: (v: string) => void; onPick: (v: string) => void }) {
  const t = useT();
  const ref = useRef<HTMLInputElement>(null);
  const [caret, setCaret] = useState(value.length);
  const [sel, setSel] = useState(0);
  const [closed, setClosed] = useState(false);
  const before = value.slice(0, caret);
  const m = /(^|\s)#([^\s#"]*)$/.exec(before);
  const prefix = m ? m[2]! : null;
  const list = useQuery({ queryKey: ['tags', prefix], queryFn: () => api.tags(prefix ?? '', 8), enabled: prefix !== null && !closed });
  const options = prefix !== null && !closed ? (list.data ?? []) : [];
  const pick = (name: string) => {
    const start = caret - (prefix?.length ?? 0) - 1;
    const next = `${value.slice(0, start)}${tagToken(name)} ${value.slice(caret).trimStart()}`;
    onChange(next);
    setClosed(true);
    requestAnimationFrame(() => ref.current?.focus());
    return next;
  };
  return (
    <div className="tag-input">
      <input
        ref={ref}
        className="title-input"
        value={value}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart ?? e.target.value.length);
          setSel(0);
          setClosed(false);
        }}
        onSelect={(e) => setCaret((e.target as HTMLInputElement).selectionStart ?? value.length)}
        onKeyDown={(e) => {
          if (!options.length) return;
          if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault();
            setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
          } else if (e.key === 'Enter' || e.key === 'Tab') {
            e.preventDefault();
            const next = pick(options[sel]!.title);
            if (e.key === 'Enter' && e.metaKey) onPick(next);
          } else if (e.key === 'Escape') setClosed(true);
        }}
        placeholder={t('search.placeholderTags')}
        aria-label={t('search.placeholder')}
        role="combobox"
        aria-expanded={options.length > 0}
        aria-controls="tag-options"
        aria-autocomplete="list"
        autoFocus
      />
      {options.length > 0 && (
        <div className="tag-options" id="tag-options" role="listbox">
          {options.map((o, i) => (
            <button key={o.id} type="button" role="option" aria-selected={i === sel} className={i === sel ? 'selected' : ''} onMouseDown={(e) => (e.preventDefault(), pick(o.title))}>
              <Hash /> {o.title} <span className="count">{o.count}</span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
