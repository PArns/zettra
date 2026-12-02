import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useDomain } from '../components/domain';
import { ResultRow } from '../components/ResultRow';
import { useT } from '../i18n';

export function SearchPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [input, setInput] = useState(q);
  const navigate = useNavigate();
  useEffect(() => setInput(q), [q]);
  const { domain } = useDomain();
  // Ranking internals (timings, signals, ranks) only with ?debug=1.
  const debug = params.has('debug');
  const r = useQuery({ queryKey: ['search', q, domain], queryFn: () => api.search(q, undefined, domain), enabled: q.length > 0 });

  return (
    <div className="page">
      <form
        className="search-head"
        onSubmit={(e) => {
          e.preventDefault();
          setParams({ q: input });
        }}
      >
        <span className="page-icon">
          <Search />
        </span>
        <input className="title-input" value={input} onChange={(e) => setInput(e.target.value)} placeholder={t('search.placeholder')} aria-label={t('search.placeholder')} autoFocus />
      </form>
      {r.data && !debug && <p className="meta-line">{t('search.hits', { count: r.data.hits.length })}</p>}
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
      </div>
    </div>
  );
}
