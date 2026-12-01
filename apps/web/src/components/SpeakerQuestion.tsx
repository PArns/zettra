import { useMutation } from '@tanstack/react-query';
import { Check, SkipForward, UserPlus, Volume2 } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../i18n';
import { fmtClock, meetingApi, snippetUrl, type SpeakerQuestionView } from '../lib/meeting';
import { useToast } from './ui';

/**
 * "Who is speaking?" — plays the voice snippet (a media fragment; the server answers Range
 * requests) and offers the candidates, a new name, or skip. Answers train the voiceprint.
 */
export function SpeakerQuestion({ q, onDone }: { q: SpeakerQuestionView; onDone?: () => void }) {
  const t = useT();
  const toast = useToast();
  const [name, setName] = useState('');
  const answer = useMutation({
    mutationFn: (a: Parameters<typeof meetingApi.answer>[1]) => meetingApi.answer(q.id, a),
    onSuccess: (r, a) => {
      if ('skip' in a) toast(t('meeting.question.skipped'));
      else {
        const who = 'newPerson' in a ? a.newPerson.name : (q.candidates.find((c) => c.personId === a.personId)?.name ?? '');
        toast(t('meeting.question.answered', { name: who }));
        if (r.autoResolved.length) toast(t('meeting.question.autoResolved', { count: r.autoResolved.length }));
      }
      onDone?.();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });

  return (
    <section className="panel speaker-q" aria-label={t('meeting.question.title')}>
      <div className="speaker-q-head">
        <Volume2 size={18} />
        <strong>{t('meeting.question.title')}</strong>
        <span className="faint tabular">
          {fmtClock(q.snippet.start)}–{fmtClock(q.snippet.end)}
          {q.note?.title ? ` · ${q.note.title}` : ''}
        </span>
      </div>
      <p className="small-note">{t('meeting.question.lead')}</p>
      <audio className="speaker-q-audio" controls preload="none" src={snippetUrl(q.recordingId, q.snippet.start, q.snippet.end)} aria-label={t('meeting.question.play')} />
      {q.candidates.length > 0 && (
        <div className="chips">
          {q.candidates.map((c) => (
            <button key={c.personId} type="button" className="btn sm" disabled={answer.isPending} onClick={() => answer.mutate({ personId: c.personId })}>
              <Check />
              {t('meeting.question.maybe', { name: c.name })}
            </button>
          ))}
        </div>
      )}
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) answer.mutate({ newPerson: { name: name.trim() } });
        }}
      >
        <UserPlus size={16} aria-hidden />
        <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={t('meeting.question.namePlaceholder')} aria-label={t('meeting.question.newPerson')} maxLength={200} />
        <button type="submit" className="btn sm primary" disabled={!name.trim() || answer.isPending}>
          {t('meeting.question.save')}
        </button>
        <button type="button" className="btn sm ghost" disabled={answer.isPending} onClick={() => answer.mutate({ skip: true })}>
          <SkipForward />
          {t('meeting.question.skip')}
        </button>
      </form>
    </section>
  );
}
