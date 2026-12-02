import { useMutation } from '@tanstack/react-query';
import { Check, Pencil, Sparkles, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { DueChip } from '../dash/due';
import { useT } from '../i18n';
import { fmtClock, meetingApi, type ActionSuggestion, type MeetingTask } from '../lib/meeting';
import { useToast } from './ui';

/**
 * The meeting's action items: its tasks (typed to-dos, accepted suggestions) with a done box, and
 * the recording's suggestions to accept (optionally edited) or reject. Every item jumps to the
 * moment it was said or written.
 */
export function MeetingActions({
  tasks,
  suggestions,
  onSeek,
  onChanged,
}: {
  tasks: MeetingTask[];
  suggestions: ActionSuggestion[];
  onSeek: (seconds: number, utteranceId: string | null) => void;
  onChanged: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const fail = (e: unknown) => toast(t('common.error', { message: (e as Error).message }));
  // Optimistic done state, so the box answers at once.
  const [done, setDone] = useState<Record<string, boolean>>({});
  const toggle = useMutation({
    mutationFn: ({ id, value }: { id: string; value: boolean }) => api.updateTask(id, { done: value }),
    onMutate: ({ id, value }) => setDone((d) => ({ ...d, [id]: value })),
    onError: (e, { id }) => {
      setDone(({ [id]: _, ...rest }) => rest);
      fail(e);
    },
    onSettled: onChanged,
  });
  if (tasks.length === 0 && suggestions.length === 0) return null;
  return (
    <section className="meeting-actions panel" aria-labelledby="meeting-actions-h">
      <h2 id="meeting-actions-h">{t('meeting.actions.title')}</h2>
      {tasks.length > 0 && (
        <ul className="action-list">
          {tasks.map((x) => {
            const isDone = done[x.id] ?? x.done;
            return (
              <li key={x.id} className={`action-row ${isDone ? 'done' : ''}`}>
                <input type="checkbox" checked={isDone} aria-label={t('meeting.actions.done', { title: x.title })} onChange={(e) => toggle.mutate({ id: x.id, value: e.target.checked })} />
                <span className="action-title" title={x.fromRecording ? t('meeting.actions.fromRecording') : undefined}>
                  {x.title}
                </span>
                <span className="action-meta">
                  <Who id={x.assigneeId} name={x.assigneeName} />
                  {x.due && <DueChip iso={x.due} kind="other" />}
                  {x.at !== null && <Jump at={x.at} onClick={() => onSeek(x.at!, x.utteranceId)} />}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {suggestions.length > 0 && (
        <>
          <h3>{t('meeting.actions.suggestions')}</h3>
          <ul className="action-list">
            {suggestions.map((s) => (
              <Suggestion key={s.id} s={s} onSeek={onSeek} onChanged={onChanged} />
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

function Who({ id, name }: { id: string | null; name: string | null }) {
  if (!name) return null;
  return id ? (
    <Link className="action-who" to={`/n/${id}`}>
      {name}
    </Link>
  ) : (
    <span className="action-who">{name}</span>
  );
}

function Jump({ at, onClick }: { at: number; onClick: () => void }) {
  const t = useT();
  return (
    <button type="button" className="meeting-time tabular" title={t('meeting.jump', { time: fmtClock(at) })} aria-label={t('meeting.jump', { time: fmtClock(at) })} onClick={onClick}>
      {fmtClock(at)}
    </button>
  );
}

function Suggestion({ s, onSeek, onChanged }: { s: ActionSuggestion; onSeek: (seconds: number, utteranceId: string | null) => void; onChanged: () => void }) {
  const t = useT();
  const toast = useToast();
  const [edit, setEdit] = useState<{ title: string; due: string } | null>(null);
  const review = useMutation({
    mutationFn: (r: Parameters<typeof meetingApi.reviewAction>[1]) => meetingApi.reviewAction(s.id, r),
    onSuccess: (_r, r) => {
      toast(r.accept ? t('meeting.actions.accepted') : t('meeting.actions.rejected'));
      onChanged();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const save = () => edit && review.mutate({ accept: true, title: edit.title.trim() || s.title, due: edit.due || null });
  const time = fmtClock(s.at);
  return (
    <li className="action-row suggestion">
      <span className="action-spark" title={t('meeting.actions.fromZia', { pct: Math.round(s.confidence * 100) })}>
        <Sparkles size={15} />
      </span>
      {edit ? (
        <form
          className="action-edit"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <input className="field" value={edit.title} maxLength={300} aria-label={t('meeting.actions.titleLabel')} autoFocus onChange={(e) => setEdit({ ...edit, title: e.target.value })} />
          <input className="field" type="date" value={edit.due} aria-label={t('meeting.actions.dueLabel')} onChange={(e) => setEdit({ ...edit, due: e.target.value })} />
          <button type="submit" className="btn sm primary" disabled={review.isPending}>
            <Check /> {t('meeting.actions.accept')}
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setEdit(null)}>
            {t('common.cancel')}
          </button>
        </form>
      ) : (
        <>
          <span className="action-body">
            <span className="action-title">{s.title}</span>
            <button type="button" className="action-quote" title={t('meeting.actions.said', { speaker: s.speaker ?? '?', time })} onClick={() => onSeek(s.at, s.utteranceId)}>
              {s.speaker ? <b>{s.speaker}: </b> : null}
              {t('common.quote', { text: s.quote })}
            </button>
          </span>
          <span className="action-meta">
            <Who id={s.assigneeId} name={s.assigneeName} />
            {s.due && <DueChip iso={s.due} kind="other" />}
            <Jump at={s.at} onClick={() => onSeek(s.at, s.utteranceId)} />
          </span>
          <span className="action-btns">
            <button type="button" className="icon-btn ok" disabled={review.isPending} title={t('meeting.actions.accept')} aria-label={t('meeting.actions.accept')} onClick={() => review.mutate({ accept: true })}>
              <Check />
            </button>
            <button type="button" className="icon-btn" disabled={review.isPending} title={t('meeting.actions.edit')} aria-label={t('meeting.actions.edit')} onClick={() => setEdit({ title: s.title, due: s.due ?? '' })}>
              <Pencil />
            </button>
            <button type="button" className="icon-btn no" disabled={review.isPending} title={t('meeting.actions.reject')} aria-label={t('meeting.actions.reject')} onClick={() => review.mutate({ accept: false })}>
              <X />
            </button>
          </span>
        </>
      )}
    </li>
  );
}
