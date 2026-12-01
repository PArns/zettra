import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useDomain } from '../components/domain';
import { Highlighted, NodeIcon } from '../components/ui';
import { useT } from '../i18n';
import { formatDate, typeLabel } from '../lib/format';

export function SearchPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [input, setInput] = useState(q);
  const navigate = useNavigate();
  useEffect(() => setInput(q), [q]);
  const { domain } = useDomain();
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
      {r.data && (
        <p className="meta-line">
          {t('search.summary', { count: r.data.hits.length, ms: r.data.tookMs })} (
          {Object.entries(r.data.timings)
            .map(([k, v]) => `${k} ${v}`)
            .join(' · ')}
          ) · {t('search.signals', { list: r.data.signals.join(', ') })}
          {!r.data.signals.includes('vector') && ` (${t('search.noVector')})`}
        </p>
      )}
      <div className={`rows search-results ${r.data ? 'panel' : ''}`}>
        {r.data?.hits.map((h) => (
          <div key={h.node.id} className="row" style={{ alignItems: 'flex-start', padding: '10px 8px' }} onClick={() => navigate(`/n/${h.node.id}`)}>
            <NodeIcon type={h.node.type} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 500 }}>{h.node.title ?? t('common.untitled')}</div>
              {h.snippet && (
                <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                  <Highlighted text={h.snippet} />
                  {h.anchor?.page !== undefined && <span className="faint"> · {t('search.page', { page: h.anchor.page })}</span>}
                </div>
              )}
            </div>
            <div className="row-meta" style={{ textAlign: 'right' }}>
              {typeLabel(h.node.type)}
              {h.node.occurredAt && <div>{formatDate(h.node.occurredAt)}</div>}
              <div className="mono" title={t('search.rankTitle')}>
                {Object.entries(h.ranks)
                  .map(([k, v]) => `${k}#${v}`)
                  .join(' ')}
              </div>
            </div>
          </div>
        ))}
        {r.data && r.data.hits.length === 0 && <div className="empty">{t('search.none')}</div>}
      </div>
    </div>
  );
}
