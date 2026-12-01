import { useQuery } from '@tanstack/react-query';
import { Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useDomain } from '../components/domain';
import { Highlighted, NodeIcon } from '../components/ui';
import { formatDate, TYPE_LABELS } from '../lib/format';

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const q = params.get('q') ?? '';
  const [input, setInput] = useState(q);
  const navigate = useNavigate();
  useEffect(() => setInput(q), [q]);
  const { domain } = useDomain();
  const r = useQuery({ queryKey: ['search', q, domain], queryFn: () => api.search(q, undefined, domain), enabled: q.length > 0 });

  return (
    <div className="page">
      <div className="page-icon">
        <Search />
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setParams({ q: input });
        }}
      >
        <input className="title-input" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Suchen …" autoFocus />
      </form>
      {r.data && (
        <p className="faint" style={{ fontSize: 12 }}>
          {r.data.hits.length} Treffer · {r.data.tookMs} ms (
          {Object.entries(r.data.timings)
            .map(([k, v]) => `${k} ${v}`)
            .join(' · ')}
          ) · Signale: {r.data.signals.join(', ')}
          {!r.data.signals.includes('vector') && ' (semantische Suche aktiv, sobald ein Embedding-Modell verbunden ist)'}
        </p>
      )}
      <div className="rows" style={{ marginTop: 12 }}>
        {r.data?.hits.map((h) => (
          <div key={h.node.id} className="row" style={{ alignItems: 'flex-start', padding: '10px 8px' }} onClick={() => navigate(`/n/${h.node.id}`)}>
            <NodeIcon type={h.node.type} />
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontWeight: 500 }}>{h.node.title ?? 'Ohne Titel'}</div>
              {h.snippet && (
                <div className="muted" style={{ fontSize: 13, marginTop: 2 }}>
                  <Highlighted text={h.snippet} />
                  {h.anchor?.page !== undefined && <span className="faint"> · S. {h.anchor.page}</span>}
                </div>
              )}
            </div>
            <div className="row-meta" style={{ textAlign: 'right' }}>
              {TYPE_LABELS[h.node.type] ?? h.node.type}
              {h.node.occurredAt && <div>{formatDate(h.node.occurredAt)}</div>}
              <div className="mono" title="Rang je Signal (RRF)">
                {Object.entries(h.ranks)
                  .map(([k, v]) => `${k}#${v}`)
                  .join(' ')}
              </div>
            </div>
          </div>
        ))}
        {r.data && r.data.hits.length === 0 && <div className="empty">Nichts gefunden.</div>}
      </div>
    </div>
  );
}
