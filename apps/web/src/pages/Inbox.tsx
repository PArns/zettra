import { useQuery } from '@tanstack/react-query';
import { Inbox as InboxIcon, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { NodeIcon, PageHeader, StatusPill } from '../components/ui';
import { useUpload } from '../components/useUpload';
import { useT, type MessageKey } from '../i18n';
import { formatDate, relativeTime, typeLabel } from '../lib/format';

const FILTERS: Array<[string, MessageKey]> = [
  ['document,note,email', 'inbox.filters.all'],
  ['document', 'inbox.filters.documents'],
  ['email', 'inbox.filters.emails'],
  ['note', 'inbox.filters.notes'],
];

export function Inbox() {
  const t = useT();
  const navigate = useNavigate();
  const [filter, setFilter] = useState(FILTERS[0]![0]);
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useUpload();
  const nodes = useQuery({
    queryKey: ['nodes', filter],
    queryFn: () => api.nodes({ type: filter, limit: 200 }),
    refetchInterval: (q) => (q.state.data?.some((n) => n.status === 'ingesting') ? 1500 : 10000),
  });

  return (
    <div className="page wide">
      <PageHeader icon={InboxIcon} title={t('inbox.title')} lead={t('inbox.lead')} />

      <div
        className={`dropzone ${over ? 'over' : ''}`}
        style={{ margin: '20px 0' }}
        role="button"
        tabIndex={0}
        onClick={() => fileInput.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && fileInput.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={() => setOver(false)}
      >
        <Upload />
        <b>{upload.isPending ? t('inbox.uploading') : t('inbox.dropzone')}</b>
        <small>{t('inbox.dropzoneHint')}</small>
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) upload.mutate(files);
            e.target.value = '';
          }}
        />
      </div>

      <div className="tabs" role="tablist">
        {FILTERS.map(([key, label]) => (
          <button key={key} role="tab" aria-selected={filter === key} className={`tab ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>
            {t(label)}
          </button>
        ))}
      </div>

      <div className="table-wrap panel">
        <div className="table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>{t('inbox.columns.title')}</th>
                <th>{t('inbox.columns.type')}</th>
                <th>{t('inbox.columns.date')}</th>
                <th>{t('inbox.columns.source')}</th>
                <th>{t('inbox.columns.status')}</th>
                <th>{t('inbox.columns.received')}</th>
              </tr>
            </thead>
            <tbody>
              {(nodes.data ?? []).map((n) => (
                <tr key={n.id} className="clickable" onClick={() => navigate(`/n/${n.id}`)}>
                  <td>
                    <span className="cell-title">
                      <NodeIcon type={n.type} kind={n.content_kind ?? null} />
                      <span>{n.title ?? n.original_name ?? t('common.untitled')}</span>
                    </span>
                  </td>
                  <td className="muted">{typeLabel(n.type)}</td>
                  <td className="muted">{formatDate(n.occurred_at)}</td>
                  <td className="muted">{n.source}</td>
                  <td title={n.error ?? undefined}>
                    <StatusPill status={n.status} />
                  </td>
                  <td className="faint" style={{ whiteSpace: 'nowrap' }}>{relativeTime(n.created_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {nodes.data?.length === 0 && <div className="empty">{t('inbox.empty')}</div>}
      </div>
    </div>
  );
}
