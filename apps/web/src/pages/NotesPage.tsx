import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pin, StickyNote } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, type RecentItem } from '../api';
import { useDomain } from '../components/domain';
import { NewNoteButton } from '../components/editor/NewNote';
import { PageHeader, PageSkeleton, useToast } from '../components/ui';
import { useT } from '../i18n';
import { nodeDragProps } from '../lib/dnd';
import { relativeTime } from '../lib/format';

/** The home of notes: by last edit, pinned ones first, one click to a new one. */
export function NotesPage() {
  const t = useT();
  const { domain } = useDomain();
  const q = useQuery({ queryKey: ['notes', domain], queryFn: () => api.notes(domain), placeholderData: (prev) => prev });
  return (
    <div className="page notes-page">
      <PageHeader icon={StickyNote} title={t('notes.title')} actions={<NewNoteButton className="btn primary" />} />
      {q.error ? (
        <div className="error-box">{(q.error as Error).message}</div>
      ) : !q.data ? (
        <PageSkeleton />
      ) : q.data.length === 0 ? (
        <div className="empty">{t('notes.empty')}</div>
      ) : (
        <ul className="note-list glass" aria-label={t('notes.count', { count: q.data.length })}>
          {q.data.map((n) => (
            <NoteRow key={n.id} n={n} />
          ))}
        </ul>
      )}
    </div>
  );
}

function NoteRow({ n }: { n: RecentItem }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const pin = useMutation({
    mutationFn: () => api.setNodeState(n.id, { pinned: !n.pinned }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['notes'] }),
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const pinned = pin.isPending ? !n.pinned : n.pinned;
  const label = pinned ? t('notes.unpin') : t('notes.pin');
  return (
    <li className={`note-row ${pinned ? 'pinned' : ''}`} {...nodeDragProps({ id: n.id, type: 'note', title: n.title })}>
      <Link to={`/n/${n.id}`} className="note-main">
        <span className="t">{n.title || t('common.untitled')}</span>
        {n.excerpt && n.excerpt !== n.title && <span className="m">{n.excerpt}</span>}
      </Link>
      <time className="note-when" dateTime={n.editedAt} title={new Date(n.editedAt).toLocaleString()}>
        {relativeTime(n.editedAt)}
      </time>
      <button type="button" className={`icon-btn note-pin ${pinned ? 'on' : ''}`} aria-pressed={pinned} aria-label={label} title={label} onClick={() => pin.mutate()}>
        <Pin />
      </button>
    </li>
  );
}
