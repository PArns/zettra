import { useQuery } from '@tanstack/react-query';
import { Inbox as InboxIcon, Trash2, Upload } from 'lucide-react';
import { useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type MailClass } from '../api';
import { NodeIcon, PageHeader, StatusPill, Track, useLeaving } from '../components/ui';
import { useDeleteNode } from '../components/useDeleteNode';
import { useUpload } from '../components/useUpload';
import { useT, type MessageKey } from '../i18n';
import { nodeDragProps, useDropTarget } from '../lib/dnd';
import { MailClassChip, SecurityChip } from '../components/MailSecurity';
import { useQueryClient } from '@tanstack/react-query';
import { useToast } from '../components/ui';
import { formatDate, formatTime, relativeTime, sourceLabel, typeLabel } from '../lib/format';
import { NewNoteButton } from '../components/editor/NewNote';
import { CaseChip } from '../components/cases';

const FILTERS: Array<[string, MessageKey]> = [
  ['document,note,email', 'inbox.filters.all'],
  ['document', 'inbox.filters.documents'],
  ['email', 'inbox.filters.emails'],
  ['note', 'inbox.filters.notes'],
];

type ClassFilter = 'all' | MailClass | 'quarantined';
const CLASS_FILTERS: Array<[ClassFilter, MessageKey]> = [
  ['all', 'mail.filter.all'],
  ['normal', 'mail.filter.normal'],
  ['bulk', 'mail.filter.bulk'],
  ['spam', 'mail.filter.spam'],
  ['quarantined', 'mail.filter.quarantined'],
];

export function Inbox() {
  const t = useT();
  const navigate = useNavigate();
  const [filter, setFilter] = useState(FILTERS[0]![0]);
  const counts = useQuery({ queryKey: ['node-counts', filter], queryFn: () => api.nodeCounts(filter) });
  const [cls, setCls] = useState<ClassFilter>('all');
  const [over, setOver] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const upload = useUpload();
  const touch = typeof window !== 'undefined' && window.matchMedia('(hover: none)').matches;
  // Deleted rows slide away at once; undo (in the toast) or an error brings them back.
  const { leaving, gone, remove, restore } = useLeaving();
  const del = useDeleteNode({ onMutate: remove, onError: restore });
  const nodes = useQuery({
    queryKey: ['nodes', filter, cls],
    queryFn: () =>
      api.nodes({
        type: filter,
        limit: 200,
        ...(cls === 'quarantined' ? { security: 'quarantined', includeSpam: true } : cls === 'all' ? {} : { mailClass: cls, ...(cls === 'spam' ? { includeSpam: true } : {}) }),
      }),
    refetchInterval: (q) => (q.state.data?.some((n) => n.status === 'ingesting') ? 1500 : 10000),
  });

  // When every row says "vor 34 Minuten", the relative time tells nothing: show the real time.
  const rows = nodes.data ?? [];
  const sameReceived = rows.length > 1 && new Set(rows.map((n) => relativeTime(n.created_at))).size === 1;
  return (
    <div className="page wide">
      <PageHeader icon={InboxIcon} kicker={t('nav.workspace')} title={t('inbox.title')} lead={t('inbox.lead')}>
        <NewNoteButton />
      </PageHeader>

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
        <b>{upload.isPending ? t('inbox.uploading') : touch ? t('inbox.dropzoneTouch') : t('inbox.dropzone')}</b>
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

      <div className="inbox-filters">
        <Track className="tabs" role="tablist">
          {FILTERS.map(([key, label]) => (
            <button key={key} role="tab" aria-selected={filter === key} className={`tab ${filter === key ? 'active' : ''}`} onClick={() => setFilter(key)}>
              {t(label)}
            </button>
          ))}
        </Track>
        <Track className="segmented class-filter" role="group" aria-label={t('mail.filter.label')}>
          {CLASS_FILTERS.map(([key, label]) => (
            <ClassButton key={key} value={key} label={t(label)} count={counts.data?.[key]} on={cls === key} onPick={() => setCls(key)} />
          ))}
        </Track>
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
                <th className="col-actions">
                  <span className="sr-only">{t('common.moreActions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {(nodes.data ?? []).filter((n) => !gone.has(n.id)).map((n) => (
                <tr key={n.id} className={`clickable ${leaving.has(n.id) ? 'leaving' : ''} ${n.mail_class === 'spam' || n.mail_class === 'bulk' ? 'dim' : ''} ${n.security === 'quarantined' ? 'quarantined' : ''}`} onClick={() => navigate(`/n/${n.id}`)} {...nodeDragProps({ id: n.id, type: n.type, title: n.title ?? n.original_name ?? null })}>
                  <td>
                    <span className="cell-title">
                      <NodeIcon type={n.type} kind={n.content_kind ?? null} />
                      <span>{n.title ?? n.original_name ?? t('common.untitled')}</span>
                      <MailClassChip cls={n.mail_class} />
                      <SecurityChip security={n.security} />
                      {n.case && <CaseChip id={n.case.id} title={n.case.title} />}
                    </span>
                  </td>
                  <td className="muted c-type">{typeLabel(n.type)}</td>
                  <td className="muted c-date">{formatDate(n.occurred_at)}</td>
                  <td className="muted c-source">{n.source ? sourceLabel(n.source) : '—'}</td>
                  {/* "Fertig" is the normal case: only other states get a badge. */}
                  <td className="c-status" title={n.error ?? undefined}>
                    {n.status !== 'ready' && n.status !== 'quarantined' && <StatusPill status={n.status} />}
                  </td>
                  <td className="faint c-received" style={{ whiteSpace: 'nowrap' }} title={`${formatDate(n.created_at)} ${formatTime(new Date(n.created_at))}`}>
                    {sameReceived ? `${formatDate(n.created_at)} ${formatTime(new Date(n.created_at))}` : relativeTime(n.created_at)}
                  </td>
                  <td className="col-actions">
                    <button
                      type="button"
                      className="icon-btn no row-action"
                      aria-label={t('node.delete')}
                      title={t('node.delete')}
                      onClick={(e) => {
                        e.stopPropagation();
                        del.mutate(n.id);
                      }}
                    >
                      <Trash2 />
                    </button>
                  </td>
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

/** A class filter that is also a drop target: an e-mail dropped on "Spam" becomes spam. */
function ClassButton({ value, label, count, on, onPick }: { value: ClassFilter; label: string; count?: number; on: boolean; onPick: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const mailClass = value === 'normal' || value === 'bulk' || value === 'spam' ? value : null;
  const drop = useDropTarget(
    mailClass
      ? {
          node: (n) =>
            n.type === 'email'
              ? {
                  label: t('mail.dropAs', { cls: label }),
                  run: () =>
                    api.setMailClass(n.id, mailClass).then(
                      () => {
                        toast(t('mail.saved', { cls: label }));
                        void qc.invalidateQueries();
                      },
                      (e: Error) => toast(t('common.error', { message: e.message })),
                    ),
                }
              : null,
        }
      : null,
  );
  return (
    <button type="button" className={`${on ? 'on' : ''} ${mailClass ? 'drop-target' : ''} ${drop.over ? 'drop-over' : ''}`} aria-pressed={on} onClick={onPick} {...drop.props}>
      {label}
      {/* The count's space is always reserved, so the filter never changes width. */}
      <span className={`seg-count ${count ? '' : 'is-empty'}`} aria-hidden={!count}>
        {count ?? 0}
      </span>
    </button>
  );
}
