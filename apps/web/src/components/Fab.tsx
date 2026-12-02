import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Brain, Briefcase, Mic, NotebookPen, Plus, StickyNote, Upload, type LucideIcon } from 'lucide-react';
import { useEffect, useRef, useState, type RefObject } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useT } from '../i18n';
import { NewCaseDialog } from './cases';
import { useNewNote } from './editor/NewNote';
import { pageApi } from './editor/pageApi';
import { StatusPill, useToast } from './ui';
import { useErrorToast, useFeature } from './useMe';

type Mode = 'closed' | 'menu' | 'note' | 'remember' | 'upload';

/** True while the user is typing somewhere or a dialog is open: single-key shortcuts stay quiet. */
function busyElsewhere(e: KeyboardEvent): boolean {
  const el = e.target as HTMLElement | null;
  const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
  return !!typing || !!document.querySelector('[role="dialog"]');
}

/**
 * The floating "+" in the bottom-right corner of every page: a quick note, something for Zia to
 * remember, an upload into the inbox, a new case and (soon) a meeting recording. "n" opens the
 * note, Escape closes.
 */
export function Fab() {
  const t = useT();
  const [mode, setMode] = useState<Mode>('closed');
  const [newCase, setNewCase] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const navigate = useNavigate();
  const newNote = useNewNote();
  const meetings = useFeature('meetings');
  const cases = useFeature('cases');
  const memory = useFeature('memory');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && mode !== 'closed') setMode('closed');
      else if (e.key === 'n' && !e.metaKey && !e.ctrlKey && !e.altKey && mode === 'closed' && !busyElsewhere(e) && !newNote.busy) {
        // "n" starts a real note in the editor.
        e.preventDefault();
        newNote.create();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mode, newNote]);

  useEffect(() => {
    if (mode === 'closed') return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setMode('closed');
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [mode]);

  const open = mode !== 'closed';
  return (
    <div className={`fab-wrap ${open ? 'open' : ''}`} ref={ref}>
      {open && <div className="fab-scrim" aria-hidden="true" />}
      {open && (
        <div className="fab-sheet" role="dialog" aria-label={t('fab.label')}>
          {mode === 'menu' && (
            <div className="fab-menu" role="menu">
              <FabItem
                i={0}
                icon={NotebookPen}
                label={t('fab.newNote')}
                desc={t('fab.newNoteDesc')}
                kbd="n"
                onClick={() => {
                  setMode('closed');
                  newNote.create();
                }}
              />
              <FabItem i={1} icon={StickyNote} label={t('fab.note')} desc={t('fab.noteDesc')} onClick={() => setMode('note')} />
              <FabItem i={2} icon={Upload} label={t('fab.upload')} desc={t('fab.uploadDesc')} onClick={() => setMode('upload')} />
              {/* The recording entry: a red dot and a live timer can go in `.fab-item-aside`. */}
              {meetings && <FabItem
                i={3}
                icon={Mic}
                label={t('fab.meeting')}
                desc={t('fab.meetingDesc')}
                onClick={() => {
                  setMode('closed');
                  navigate('/meeting/new');
                }}
              />}
              {cases && <FabItem
                i={4}
                icon={Briefcase}
                label={t('fab.case')}
                desc={t('fab.caseDesc')}
                onClick={() => {
                  setMode('closed');
                  setNewCase(true);
                }}
              />}
              {memory && <FabItem i={5} icon={Brain} label={t('fab.remember')} desc={t('fab.rememberDesc')} onClick={() => setMode('remember')} />}
            </div>
          )}
          {mode === 'note' && <QuickNote onBack={() => setMode('menu')} onDone={() => setMode('closed')} />}
          {mode === 'remember' && <QuickRemember onBack={() => setMode('menu')} onDone={() => setMode('closed')} />}
          {mode === 'upload' && <QuickUpload onBack={() => setMode('menu')} />}
        </div>
      )}
      <button
        type="button"
        className="fab"
        aria-label={t('fab.label')}
        title={t('fab.label')}
        aria-expanded={open}
        onClick={() => setMode((m) => (m === 'closed' ? 'menu' : 'closed'))}
      >
        <Plus />
      </button>
      {newCase && <NewCaseDialog nodeIds={[]} onClose={() => setNewCase(false)} />}
    </div>
  );
}

function FabItem({ i, icon: Icon, label, desc, kbd, aside, onClick }: { i: number; icon: LucideIcon; label: string; desc: string; kbd?: string; aside?: React.ReactNode; onClick: () => void }) {
  return (
    <button type="button" role="menuitem" className="fab-item" style={{ '--i': i } as React.CSSProperties} onClick={onClick}>
      <span className="fab-item-ico">
        <Icon />
      </span>
      <span className="fab-item-text">
        <b>{label}</b>
        <small>{desc}</small>
      </span>
      <span className="fab-item-aside">{aside ?? (kbd && <span className="kbd">{kbd}</span>)}</span>
    </button>
  );
}

function SheetHead({ title, onBack }: { title: string; onBack: () => void }) {
  const t = useT();
  return (
    <div className="fab-head">
      <button type="button" className="icon-btn" aria-label={t('fab.back')} title={t('fab.back')} onClick={onBack}>
        <ArrowLeft />
      </button>
      <b>{title}</b>
    </div>
  );
}

function QuickNote({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const fail = useErrorToast();
  const save = useMutation({
    mutationFn: () => api.note(text),
    onSuccess: (r) => {
      // The same text again is not a second note: say so and offer the existing one.
      toast(r.duplicate ? t('fab.noteDuplicate') : t('fab.noteSaved'), { label: t('fab.openItem'), run: () => navigate(`/n/${r.nodeId}`) });
      void qc.invalidateQueries();
      onDone();
    },
    onError: (e) => fail(e),
  });
  // What was typed so far moves into a real note, opened in the editor.
  const toEditor = useMutation({
    mutationFn: () =>
      pageApi.createNote(undefined, {
        type: 'doc',
        content: text.split(/\n{2,}/).map((p) => ({ type: 'paragraph', content: p.trim() ? [{ type: 'text', text: p.trim() }] : [] })),
      }),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['notes'] });
      onDone();
      navigate(`/n/${r.nodeId}`);
    },
    onError: (e) => fail(e),
  });
  const submit = () => text.trim() && !save.isPending && save.mutate();
  return (
    <form
      className="fab-panel"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <SheetHead title={t('fab.note')} onBack={onBack} />
      <textarea
        className="field fab-note"
        autoFocus
        rows={5}
        value={text}
        placeholder={t('fab.notePlaceholder')}
        aria-label={t('fab.note')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="fab-foot">
        <span className="faint key-hint">{t('fab.saveHint')}</span>
        <button type="button" className="btn ghost" disabled={toEditor.isPending} onClick={() => toEditor.mutate()}>
          {t('fab.openEditor')}
        </button>
        <button type="submit" className="btn primary" disabled={!text.trim() || save.isPending}>
          {t('fab.save')}
        </button>
      </div>
    </form>
  );
}

/** "Merk dir …": tells Zia something to remember; the toast says whether it was new. */
function QuickRemember({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const fail = useErrorToast();
  const save = useMutation({
    mutationFn: () => api.remember(text.trim()),
    onSuccess: (r) => {
      toast(t(`memory.status.${r.status}`), { label: t('memory.open'), run: () => navigate('/memory') });
      void qc.invalidateQueries({ queryKey: ['memory'] });
      onDone();
    },
    onError: (e) => fail(e),
  });
  const submit = () => text.trim() && !save.isPending && save.mutate();
  return (
    <form
      className="fab-panel"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <SheetHead title={t('fab.remember')} onBack={onBack} />
      <textarea
        className="field fab-note"
        autoFocus
        rows={3}
        value={text}
        placeholder={t('fab.rememberPlaceholder')}
        aria-label={t('fab.remember')}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
            e.preventDefault();
            submit();
          }
        }}
      />
      <div className="fab-foot">
        <span className="faint key-hint">{t('fab.saveHint')}</span>
        <button type="submit" className="btn primary" disabled={!text.trim() || save.isPending}>
          {t('fab.save')}
        </button>
      </div>
    </form>
  );
}

function QuickUpload({ onBack }: { onBack: () => void }) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="fab-panel">
      <SheetHead title={t('fab.upload')} onBack={onBack} />
      <UploadDrop inputRef={input} />
      <div className="fab-foot">
        <span />
        <button type="button" className="btn" onClick={() => input.current?.click()}>
          {t('fab.pick')}
        </button>
      </div>
    </div>
  );
}

/**
 * Drop zone and live status for files going into the Briefkasten: shared by the "+" sheet and the
 * setup assistant. `inputRef` lets the caller open the file picker from its own button.
 */
export function UploadDrop({ inputRef: input }: { inputRef: RefObject<HTMLInputElement | null> }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [over, setOver] = useState(false);
  const fail = useErrorToast();
  const upload = useMutation({
    mutationFn: (files: File[]) => api.upload(files),
    onSuccess: () => void qc.invalidateQueries(),
    onError: (e) => fail(e),
  });
  const results = upload.data?.results ?? [];
  // Live status of what was just uploaded, polled only while something is still being processed.
  const status = useQuery({
    queryKey: ['fab-upload', results.map((r) => r.nodeId)],
    queryFn: () => Promise.all(results.map((r) => api.node(r.nodeId))),
    enabled: results.length > 0,
    refetchInterval: (q) => (q.state.data?.some((d) => d.node.status === 'ingesting') ? 1200 : false),
  });
  const send = (files: File[]) => files.length && upload.mutate(files);
  return (
    <>
      <div
        className={`fab-drop ${over ? 'over' : ''}`}
        role="button"
        tabIndex={0}
        onClick={() => input.current?.click()}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && input.current?.click()}
        onDragOver={(e) => {
          e.preventDefault();
          e.stopPropagation();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          // The sheet takes the drop itself, so the global inbox drop does not upload it twice.
          e.preventDefault();
          e.stopPropagation();
          setOver(false);
          send([...e.dataTransfer.files]);
        }}
      >
        <Upload />
        <span>{upload.isPending ? t('fab.uploading') : t('fab.uploadDesc')}</span>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            send([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>
      {upload.isPending && <div className="fab-progress" aria-hidden="true" />}
      {results.length > 0 && (
        <div className="fab-results">
          <small className="faint">{t('fab.uploaded', { count: results.length })}</small>
          {results.map((r) => {
            const d = status.data?.find((x) => x.node.id === r.nodeId);
            return (
              <button key={r.nodeId} type="button" className="row" onClick={() => navigate(`/n/${r.nodeId}`)}>
                <span className="row-title">{r.filename}</span>
                {r.duplicate ? <span className="faint">{t('fab.duplicate')}</span> : d && <StatusPill status={d.node.status} />}
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}
