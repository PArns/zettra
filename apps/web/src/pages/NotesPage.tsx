import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Pin, StickyNote } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type RecentItem } from '../api';
import { useDomain } from '../components/domain';
import { useDropActions } from '../components/drop';
import { NewNoteButton } from '../components/editor/NewNote';
import { pageApi } from '../components/editor/pageApi';
import { PageHeader, PageSkeleton, useToast } from '../components/ui';
import { useErrorToast } from '../components/useMe';
import { useT } from '../i18n';
import { nodeDragProps, useDropTarget } from '../lib/dnd';
import { roveFocus } from '../lib/keys';
import { relativeTime } from '../lib/format';

/** The home of notes: by last edit, pinned ones first, one click to a new one. */
export function NotesPage() {
  const t = useT();
  const { domain } = useDomain();
  const q = useQuery({ queryKey: ['notes', domain], queryFn: () => api.notes(domain), placeholderData: (prev) => prev });
  const navigate = useNavigate();
  const qc = useQueryClient();
  const fail = useErrorToast();
  // Files dropped on the page (not on a note) start a new note with them attached.
  const drop = useDropTarget({
    files: {
      label: t('dnd.newNoteFiles'),
      run: (files) =>
        api
          .uploadTo(files, {})
          .then((r) => pageApi.createNote(undefined, undefined, r.results.map((x) => x.nodeId)))
          .then((r) => {
            void qc.invalidateQueries();
            navigate(`/n/${r.nodeId}`);
          }, fail),
    },
  });
  return (
    <div className={`page notes-page drop-target ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      <PageHeader icon={StickyNote} title={t('notes.title')} actions={<NewNoteButton className="btn primary" />} />
      {q.error ? (
        <div className="error-box">{(q.error as Error).message}</div>
      ) : !q.data ? (
        <PageSkeleton />
      ) : q.data.length === 0 ? (
        <div className="empty">{t('notes.empty')}</div>
      ) : (
        <ul
          className="note-list glass"
          aria-label={t('notes.count', { count: q.data.length })}
          // ↑/↓ (and j/k) walk the notes; Tab still reaches each row's pin button.
          onKeyDown={(e) => !e.altKey && !e.metaKey && !e.ctrlKey && roveFocus(e, [...e.currentTarget.querySelectorAll<HTMLElement>('.note-main')], { letters: true })}
        >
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
  // A note takes files (attached) and entries (linked), like the note page itself.
  const actions = useDropActions();
  const drop = useDropTarget(actions.ontoNode({ id: n.id, type: 'note', title: n.title }));
  return (
    <li className={`note-row drop-target ${pinned ? 'pinned' : ''} ${drop.over ? 'drop-over' : ''}`} {...nodeDragProps({ id: n.id, type: 'note', title: n.title })} {...drop.props}>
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
