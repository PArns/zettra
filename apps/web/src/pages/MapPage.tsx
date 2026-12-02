import { useQuery } from '@tanstack/react-query';
import { Network, Search } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useDomain } from '../components/domain';
import { GraphMap } from '../components/GraphMap';
import { NodeIcon, PageHeader } from '../components/ui';
import { roveFocus } from '../lib/keys';
import { useT } from '../i18n';
import { typeLabel } from '../lib/format';

/**
 * The standalone map: starts from `?n=<id>`, else from the selected domain's node, else from the
 * biggest topic. A search field picks another starting point.
 */
export function MapPage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const { domain, domains } = useDomain();
  const topics = useQuery({ queryKey: ['topics'], queryFn: api.topics });
  const [q, setQ] = useState('');
  const [open, setOpen] = useState(false);
  const suggest = useQuery({ queryKey: ['suggest', q], queryFn: () => api.suggest(q), enabled: q.trim().length > 0 });

  const fromDomain = domains.find((d) => d.key === domain)?.id;
  const biggestTopic = [...(topics.data ?? [])].sort((a, b) => b.count - a.count)[0]?.id;
  const root = params.get('n') ?? fromDomain ?? biggestTopic;
  const rootTitle = useQuery({ queryKey: ['node', root], queryFn: () => api.node(root!), enabled: !!root });
  useEffect(() => setOpen(false), [root]);

  return (
    <div className="map-page">
      <header className="map-page-head">
        <PageHeader
          icon={Network}
          title={t('map.title')}
          lead={rootTitle.data ? `${t('map.centredOn', { title: rootTitle.data.node.title ?? t('common.untitled') })} · ${typeLabel(rootTitle.data.node.type)}` : undefined}
        />
        <div className="map-start">
          <Search />
          <input
            className="field"
            value={q}
            onChange={(e) => {
              setQ(e.target.value);
              setOpen(true);
            }}
            onFocus={() => setOpen(true)}
            placeholder={t('map.startFrom')}
            aria-label={t('map.startFrom')}
            onKeyDown={(e) => {
              // Enter starts from the best match; ↓ walks into the list.
              const first = suggest.data?.[0];
              if (e.key === 'Enter' && first && !e.nativeEvent.isComposing) {
                e.preventDefault();
                setParams({ n: first.id });
                setQ('');
              } else if (e.key === 'ArrowDown') {
                e.preventDefault();
                e.currentTarget.parentElement?.querySelector<HTMLElement>('.map-start-list .row')?.focus();
              }
            }}
          />
          {open && q.trim() && (suggest.data?.length ?? 0) > 0 && (
            <div className="map-start-list" role="listbox" onKeyDown={(e) => {
              if (e.key === 'Escape') setOpen(false);
              else roveFocus(e, [...e.currentTarget.querySelectorAll<HTMLElement>('.row')]);
            }}>
              {suggest.data!.slice(0, 8).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  role="option"
                  aria-selected={false}
                  className="row"
                  onClick={() => {
                    setParams({ n: s.id });
                    setQ('');
                  }}
                >
                  <NodeIcon type={s.type} /> <span className="row-title">{s.title}</span> <span className="row-meta">{typeLabel(s.type)}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      </header>
      {root ? <GraphMap rootId={root} mapKey={`page-${root}`} className="map-full" /> : <div className="empty">{t('map.empty')}</div>}
    </div>
  );
}
