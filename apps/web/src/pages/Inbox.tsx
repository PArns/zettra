import { useQuery } from '@tanstack/react-query';
import { Inbox as InboxIcon } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { NodeIcon, StatusPill } from '../components/ui';
import { useUpload } from '../components/useUpload';
import { formatDate, relativeTime, TYPE_LABELS } from '../lib/format';

const FILTERS: Array<[string, string]> = [
  ['document,note,email', 'Alles'],
  ['document', 'Dokumente'],
  ['email', 'E-Mails'],
  ['note', 'Notizen'],
];

export function Inbox() {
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
      <div className="page-icon">
        <InboxIcon />
      </div>
      <h1 className="page-title">Briefkasten</h1>
      <p className="muted">Alles, was reinkommt – Uploads, Scanner-Ordner, weitergeleitete Mails. Jarvis sortiert automatisch.</p>

      <div
        className={`dropzone ${over ? 'over' : ''}`}
        style={{ margin: '20px 0' }}
        onClick={() => fileInput.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={() => setOver(false)}
      >
        {upload.isPending ? 'Lade hoch …' : 'Dateien hierher ziehen oder klicken'}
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

      <div className="tabs">
        {FILTERS.map(([key, label]) => (
          <button key={key} className={`tab ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>
            {label}
          </button>
        ))}
      </div>

      <table className="grid">
        <thead>
          <tr>
            <th>Titel</th>
            <th>Typ</th>
            <th>Datum</th>
            <th>Quelle</th>
            <th>Status</th>
            <th>Eingang</th>
          </tr>
        </thead>
        <tbody>
          {(nodes.data ?? []).map((n) => (
            <tr key={n.id} style={{ cursor: 'pointer' }} onClick={() => navigate(`/n/${n.id}`)}>
              <td style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <NodeIcon type={n.type} kind={n.content_kind ?? null} />
                <span>{n.title ?? n.original_name ?? 'Ohne Titel'}</span>
              </td>
              <td className="muted">{TYPE_LABELS[n.type] ?? n.type}</td>
              <td className="muted">{formatDate(n.occurred_at)}</td>
              <td className="muted">{n.source}</td>
              <td title={n.error ?? undefined}>
                <StatusPill status={n.status} />
              </td>
              <td className="faint">{relativeTime(n.created_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {nodes.data?.length === 0 && <div className="empty">Noch nichts eingegangen.</div>}
    </div>
  );
}
