import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarDays, Circle, Mic, NotebookPen, Square } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { InkCanvas, type InkStroke } from '../components/InkCanvas';
import { MeetingActions } from '../components/MeetingActions';
import { SpeakerQuestion } from '../components/SpeakerQuestion';
import { PageHeader, PageSkeleton, useToast } from '../components/ui';
import { useDropActions } from '../components/drop';
import { useT } from '../i18n';
import { useDropTarget } from '../lib/dnd';
import { extensionFor, fmtClock, MarkBatcher, meetingApi, pickRecorderMime, speakerNumbers, type Mark, type MeetingView, type StrokePayload } from '../lib/meeting';

/** /meeting/new — name the meeting (optionally for a calendar event: ?event=<id>), then record. */
export function NewMeetingPage() {
  const t = useT();
  const toast = useToast();
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const eventId = params.get('event') ?? undefined;
  const [title, setTitle] = useState(params.get('title') ?? '');
  const create = useMutation({
    mutationFn: () => meetingApi.create({ ...(title.trim() ? { title: title.trim() } : {}), ...(eventId ? { eventId } : {}) }),
    onSuccess: (r) => navigate(`/meeting/${r.noteId}`, { replace: true }),
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  return (
    <div className="page wide">
      <PageHeader icon={Mic} kicker={t('meeting.kicker')} title={t('meeting.newTitle')} lead={t('meeting.newLead')} />
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          create.mutate();
        }}
      >
        <input className="field" value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('meeting.titlePlaceholder')} aria-label={t('meeting.titleLabel')} maxLength={300} autoFocus />
        <button type="submit" className="btn primary" disabled={create.isPending}>
          <Mic />
          {t('meeting.start')}
        </button>
      </form>
    </div>
  );
}

const PROCESSED = ['ready', 'failed', 'quarantined'];

export function MeetingPage() {
  const { id = '' } = useParams();
  const q = useQuery({
    queryKey: ['meeting', id],
    queryFn: () => meetingApi.get(id),
    refetchInterval: (query) => {
      const d = query.state.data;
      return d?.recording && !PROCESSED.includes(d.recording.status) ? 3000 : false;
    },
  });
  if (q.error) return <div className="page"><div className="error-box">{(q.error as Error).message}</div></div>;
  if (!q.data) return <PageSkeleton />;
  return <MeetingView key={id} m={q.data} />;
}

type RecState = { phase: 'idle' } | { phase: 'recording'; startedAt: number } | { phase: 'uploading'; startedAt: number };

function MeetingView({ m }: { m: MeetingView }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const noteId = m.note.id;
  const refresh = useCallback(() => void qc.invalidateQueries({ queryKey: ['meeting', noteId] }), [qc, noteId]);
  const dropActions = useDropActions();
  const drop = useDropTarget(dropActions.ontoNode({ id: noteId, type: 'note', title: m.note.title ?? null }));
  const fail = useCallback((e: unknown) => toast(t('common.error', { message: (e as Error).message })), [toast, t]);

  // ---- recording -------------------------------------------------------------------------------
  const [rec, setRec] = useState<RecState>({ phase: 'idle' });
  const [, tick] = useState(0);
  const recorder = useRef<MediaRecorder | null>(null);
  const serverStart = m.recording?.startedAt ? Date.parse(m.recording.startedAt) : undefined;
  const startMs = rec.phase !== 'idle' ? rec.startedAt : serverStart;
  /** Seconds since the recording started; 0 before there is one. */
  const now = useCallback(() => (startMs ? Math.max(0, (Date.now() - startMs) / 1000) : 0), [startMs]);

  useEffect(() => {
    if (rec.phase !== 'recording') return;
    const iv = setInterval(() => tick((n) => n + 1), 500);
    return () => clearInterval(iv);
  }, [rec.phase]);

  const startRecording = async () => {
    if (typeof MediaRecorder === 'undefined' || !navigator.mediaDevices?.getUserMedia) return toast(t('meeting.noRecorder'));
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    } catch (e) {
      return toast(t('meeting.micDenied', { message: (e as Error).message }));
    }
    const mime = pickRecorderMime((x) => MediaRecorder.isTypeSupported(x));
    const mr = new MediaRecorder(stream, mime ? { mimeType: mime } : undefined);
    const chunks: Blob[] = [];
    const startedAt = Date.now();
    mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    mr.onstop = () => {
      stream.getTracks().forEach((tr) => tr.stop());
      const type = mr.mimeType || mime || 'audio/webm';
      setRec({ phase: 'uploading', startedAt });
      meetingApi
        .upload(noteId, new Blob(chunks, { type }), `meeting-${new Date(startedAt).toISOString().slice(0, 16).replace(':', '-')}.${extensionFor(type)}`, new Date(startedAt).toISOString())
        .then(refresh, fail)
        .finally(() => setRec({ phase: 'idle' }));
    };
    mr.start(1000);
    recorder.current = mr;
    setRec({ phase: 'recording', startedAt });
  };
  const stopRecording = () => recorder.current?.state === 'recording' && recorder.current.stop();
  useEffect(() => () => void (recorder.current?.state === 'recording' && recorder.current.stop()), []);

  // ---- marks: optimistic locally, posted in batches ----------------------------------------------
  const [pending, setPending] = useState<Mark[]>([]);
  const [erased, setErased] = useState<Set<string>>(new Set());
  const batcher = useRef<MarkBatcher<Mark> | null>(null);
  batcher.current ??= new MarkBatcher<Mark>((batch) => meetingApi.addMarks(noteId, batch).then(refresh));
  useEffect(() => {
    const iv = setInterval(() => void batcher.current!.flush(), 3000);
    const guard = (e: BeforeUnloadEvent) => {
      if (recorder.current?.state === 'recording' || batcher.current!.pending > 0) e.preventDefault();
    };
    window.addEventListener('beforeunload', guard);
    return () => {
      clearInterval(iv);
      window.removeEventListener('beforeunload', guard);
      void batcher.current!.flush();
    };
  }, []);
  const serverIds = useMemo(() => new Set(m.marks.map((x) => x.id)), [m.marks]);
  const marks = useMemo(
    () => [...m.marks, ...pending.filter((p) => !serverIds.has(p.id))].filter((x) => !erased.has(x.id)).sort((a, b) => a.t - b.t),
    [m.marks, pending, serverIds, erased],
  );
  const addMark = (mark: Mark, flushNow = false) => {
    setPending((p) => [...p, mark]);
    batcher.current!.add(mark);
    if (flushNow) void batcher.current!.flush();
  };
  const onStroke = (payload: StrokePayload, at: number) => addMark({ id: crypto.randomUUID(), kind: 'stroke', t: Math.round(at * 10) / 10, page: 1, payload });
  const onErase = (ids: string[]) => {
    setErased((s) => new Set([...s, ...ids]));
    const saved = ids.filter((x) => serverIds.has(x));
    if (saved.length) meetingApi.deleteMarks(noteId, saved).then(refresh, fail);
  };

  // ---- typed paragraphs ----------------------------------------------------------------------
  const [draft, setDraft] = useState('');
  const draftT = useRef<number | null>(null);
  const commitDraft = () => {
    const text = draft.trim();
    if (!text) return;
    addMark({ id: crypto.randomUUID(), kind: 'text', t: Math.round((draftT.current ?? now()) * 10) / 10, page: 1, payload: { text } }, true);
    setDraft('');
    draftT.current = null;
  };

  // ---- playback, highlighting ---------------------------------------------------------------
  const audio = useRef<HTMLAudioElement>(null);
  // A link to a moment (?t=seconds&u=utterance, e.g. from a task) starts the player there.
  const [startAt] = useState(() => Number(params.get('t')) || 0);
  const [active, setActive] = useState<string | null>(() => params.get('u'));
  const utteranceRefs = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (active) utteranceRefs.current.get(active)?.scrollIntoView({ block: 'center' });
    // Only once, on arrival.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const seek = (seconds: number, utteranceId: string | null) => {
    if (audio.current) {
      audio.current.currentTime = seconds;
      void audio.current.play().catch(() => {});
    }
    setActive(utteranceId);
    if (utteranceId) utteranceRefs.current.get(utteranceId)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  const jumpToMark = (id: string) => {
    const mark = marks.find((x) => x.id === id);
    if (!mark) return;
    const u = m.utterances.find((x) => x.id === mark.utteranceId);
    seek(u ? u.start : mark.t, u?.id ?? null);
  };
  const highlight = useMemo(() => new Set(marks.filter((x) => active && x.utteranceId === active).map((x) => x.id)), [marks, active]);
  const strokes: InkStroke[] = useMemo(() => marks.filter((x): x is Extract<Mark, { kind: 'stroke' }> => x.kind === 'stroke'), [marks]);
  const numbers = useMemo(() => speakerNumbers(m.utterances), [m.utterances]);

  const status = rec.phase === 'uploading' ? t('meeting.uploading') : m.recording && !PROCESSED.includes(m.recording.status) ? t('meeting.processing') : null;

  // Files and entries dropped on the meeting hang on its note (attachments, links), as on a note page.
  return (
    <div className={`page meeting drop-target ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      <PageHeader icon={NotebookPen} kicker={t('meeting.kicker')} title={m.note.title ?? t('common.untitled')}>
        {m.event && (
          <Link className="chip" to={`/n/${m.event.id}`}>
            <CalendarDays size={14} />
            {t('meeting.forEvent', { title: m.event.title ?? '' })}
          </Link>
        )}
      </PageHeader>

      <div className="meeting-bar panel">
        {rec.phase === 'recording' ? (
          <>
            <span className="rec-dot" aria-hidden>
              <Circle size={12} />
            </span>
            <span className="rec-clock tabular" role="timer" aria-label={t('meeting.recording')}>
              {fmtClock(now())}
            </span>
            <button type="button" className="btn danger" onClick={stopRecording}>
              <Square />
              {t('meeting.stop')}
            </button>
          </>
        ) : m.recording ? (
          <>
            <audio
              ref={audio}
              className="meeting-audio"
              controls
              preload="metadata"
              src={`/api/nodes/${m.recording.id}/file${startAt ? `#t=${startAt}` : ''}`}
              onTimeUpdate={(e) => {
                const at = e.currentTarget.currentTime;
                const u = m.utterances.find((x) => at >= x.start && at < x.end);
                if (u && u.id !== active) setActive(u.id);
              }}
            />
            {m.recording.startedAt && <span className="faint">{t('meeting.recorded', { time: new Date(m.recording.startedAt).toLocaleString() })}</span>}
          </>
        ) : (
          <button type="button" className="btn primary" disabled={rec.phase !== 'idle'} onClick={() => void startRecording()}>
            <Mic />
            {t('meeting.record')}
          </button>
        )}
        {status && <span className="muted">{status}</span>}
        {m.recording?.status === 'failed' && <span className="tone-danger">{t('meeting.failed', { message: m.recording.error ?? '' })}</span>}
        {pending.filter((p) => !serverIds.has(p.id)).length > 0 && <span className="faint">{t('meeting.unsaved', { count: pending.filter((p) => !serverIds.has(p.id)).length })}</span>}
      </div>

      {m.questions.map((q) => (
        <SpeakerQuestion key={q.id} q={q} onDone={refresh} />
      ))}

      {m.actions && <MeetingActions tasks={m.actions.tasks} suggestions={m.actions.suggestions} onSeek={seek} onChanged={refresh} />}

      <div className="meeting-grid">
        <section>
          <h2>{t('meeting.ink')}</h2>
          <InkCanvas strokes={strokes} highlight={highlight} now={now} onStroke={onStroke} onErase={onErase} onSelect={jumpToMark} />
        </section>
        <section>
          <h2>{t('meeting.typed')}</h2>
          <ol className="meeting-paras">
            {marks
              .filter((x): x is Extract<Mark, { kind: 'text' }> => x.kind === 'text')
              .map((x) => (
                <li key={x.id} className={highlight.has(x.id) ? 'on' : ''}>
                  <button type="button" className="meeting-time tabular" title={t('meeting.jump', { time: fmtClock(x.t) })} onClick={() => jumpToMark(x.id)}>
                    {fmtClock(x.t)}
                  </button>
                  <span>{x.payload.text}</span>
                </li>
              ))}
          </ol>
          <textarea
            className="note-input"
            rows={3}
            value={draft}
            placeholder={t('meeting.typedPlaceholder')}
            aria-label={t('meeting.typed')}
            onChange={(e) => {
              if (draftT.current === null && e.target.value.trim()) draftT.current = now();
              setDraft(e.target.value);
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                commitDraft();
              }
            }}
            onBlur={commitDraft}
          />

          <h2>{t('meeting.transcript')}</h2>
          {m.utterances.length === 0 ? (
            <p className="empty">
              {t('meeting.noTranscript')}
              {m.recording?.status === 'ready' && <span className="small-note"> {t('meeting.noAsr')}</span>}
            </p>
          ) : (
            <ol className="transcript">
              {m.utterances.map((u) => (
                <li
                  key={u.id}
                  ref={(el) => void (el ? utteranceRefs.current.set(u.id, el) : utteranceRefs.current.delete(u.id))}
                  className={u.id === active ? 'on' : ''}
                >
                  <button type="button" className="meeting-time tabular" title={t('meeting.jump', { time: fmtClock(u.start) })} onClick={() => seek(u.start, u.id)}>
                    {fmtClock(u.start)}
                  </button>
                  <div>
                    <div className="transcript-who">
                      {u.personId ? <Link to={`/n/${u.personId}`}>{u.personName}</Link> : u.label ? t('meeting.speakerN', { n: numbers.get(u.label) ?? 0 }) : null}
                      {u.personId && u.review === 'unreviewed' && (
                        <span className="faint" title={t('meeting.unconfirmed')}>
                          {' '}?
                        </span>
                      )}
                    </div>
                    <p>{u.text}</p>
                  </div>
                </li>
              ))}
            </ol>
          )}
        </section>
      </div>
    </div>
  );
}
