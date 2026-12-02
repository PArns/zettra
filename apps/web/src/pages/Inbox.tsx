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

type ClassFilter = 'all' | MailClass | 'quarantined';
const ALL_TYPES = 'document,note,email';
/** One filter row: what kind of entry, and the mail classes that need a separate look. */
const FILTERS: Array<{ key: string; type: string; cls: ClassFilter; label: MessageKey }> = [
  { key: 'all', type: ALL_TYPES, cls: 'all', label: 'inbox.filters.all' },
  { key: 'document', type: 'document', cls: 'all', label: 'inbox.filters.documents' },
  { key: 'email', type: 'email', cls: 'all', label: 'inbox.filters.emails' },
  { key: 'bulk', type: ALL_TYPES, cls: 'bulk', label: 'mail.filter.bulk' },
  { key: 'spam', type: ALL_TYPES, cls: 'spam', label: 'mail.filter.spam' },
  { key: 'quarantined', type: ALL_TYPES, cls: 'quarantined', label: 'mail.filter.quarantined' },
];

export function Inbox() {
  const t = useT();
  const navigate = useNavigate();
  const [pick, setPick] = useState(FILTERS[0]!);
  const filter = pick.type;
  const cls = pick.cls;
  const counts = useQuery({ queryKey: ['node-counts', ALL_TYPES], queryFn: () => api.nodeCounts(ALL_TYPES) });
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
      <PageHeader icon={InboxIcon} title={t('inbox.title')} actions={<NewNoteButton />} />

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
        <Track className="segmented class-filter" role="group" aria-label={t('mail.filter.label')}>
          {FILTERS.map((f) => (
            <ClassButton key={f.key} value={f.cls} label={t(f.label)} count={f.cls === 'all' ? undefined : counts.data?.[f.cls]} on={pick.key === f.key} onPick={() => setPick(f)} />
          ))}
        </Track>
      </div>

      <div className="table-wrap panel">
        <div className="table-scroll">
          <table className="grid">
            <thead>
              <tr>
                <th>{t('inbox.columns.title')}</th>
                <th>{t('inbox.columns.received')}</th>
                <th className="col-actions">
                  <span className="sr-only">{t('common.moreActions')}</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {(nodes.data ?? []).filter((n) => !gone.has(n.id)).map((n) => (
                <tr key={n.id} className={`clickable ${leaving.has(n.id) ? 'leaving' : ''} ${n.mail_class === 'spam' || n.mail_class === 'bulk' ? 'dim' : ''} ${n.security === 'quarantined' ? 'quarantined' : ''}`} onClick={() => navigate(n.security === 'quarantined' ? `/quarantine?id=${n.id}` : `/n/${n.id}`)} {...nodeDragProps({ id: n.id, type: n.type, title: n.title ?? n.original_name ?? null })}>
                  <td>
                    <span className="cell-title">
                      <NodeIcon type={n.type} kind={n.content_kind ?? null} />
                      <span title={`${typeLabel(n.type)}${n.source ? ` · ${sourceLabel(n.source)}` : ''}${n.occurred_at ? ` · ${formatDate(n.occurred_at)}` : ''}`}>{n.title ?? n.original_name ?? t('common.untitled')}</span>
                      {/* "Fertig" and "in Arbeit" are normal: only an error needs your eye. */}
                      {n.status === 'failed' && (
                        <span title={n.error ?? undefined}>
                          <StatusPill status={n.status} />
                        </span>
                      )}
                      <MailClassChip cls={n.mail_class} />
                      <SecurityChip security={n.security} />
                      {n.case && <CaseChip id={n.case.id} title={n.case.title} />}
                    </span>
                  </td>
                  <td className="faint c-when" style={{ whiteSpace: 'nowrap' }} title={`${formatDate(n.created_at)} ${formatTime(new Date(n.created_at))}`}>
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
      {value !== 'all' && (
        <span className={`seg-count ${count ? '' : 'is-empty'}`} aria-hidden={!count}>
          {count ?? 0}
        </span>
      )}
    </button>
  );
}
