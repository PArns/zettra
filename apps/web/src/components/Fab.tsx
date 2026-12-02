import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Brain, Briefcase, Camera, Mic, NotebookPen, Paperclip, Plus, StickyNote, Upload, type LucideIcon } from 'lucide-react';
import { lazy, Suspense, useEffect, useRef, useState, type RefObject } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { captureState } from '../lib/capture';
import { clampHeight, loadHeight, NOTE_HEIGHT, saveHeight } from '../lib/noteHeight';
import { onLaunchFiles, takeShared } from '../lib/pwa';
import { useDropTarget } from '../lib/dnd';
import { roveFocus } from '../lib/keys';
import { useT } from '../i18n';
import { NewCaseDialog } from './cases';
import { CaptureList, useCaptureFiles } from './NoteFiles';
import { useNewNote } from './editor/NewNote';
import { pageApi } from './editor/pageApi';
import type { QuickContent } from './editor/QuickEditor';
import { textDoc } from './editor/quickText';

// The quick note's editor (TipTap) loads when the sheet opens, never with the "+" itself.
const QuickEditor = lazy(() => import('./editor/QuickEditor'));
import { StatusPill, useDialog, useToast } from './ui';
import { useHotkeys } from './Hotkeys';
import { useErrorToast, useFeature } from './useMe';

type Mode = 'closed' | 'menu' | 'note' | 'remember' | 'upload';

type Quick = 'note' | 'upload' | 'remember' | 'case' | 'menu';
let openFab: ((mode: Quick) => void) | null = null;
/** Opens the "+" in a given state from elsewhere (command palette, shortcuts). */
export function openQuick(mode: Quick) {
  openFab?.(mode);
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
  const toast = useToast();
  // Text and files handed in from outside (share sheet, "open with", app shortcuts).
  const [incoming, setIncoming] = useState<{ text: string; files: File[] } | null>(null);
  const location = useLocation();
  const handled = useRef('');
  useEffect(() => {
    const action = new URLSearchParams(location.search).get('action');
    if (!action || handled.current === location.key) return;
    handled.current = location.key;
    navigate(location.pathname, { replace: true });
    if (action === 'new-note') newNote.create();
    else if (action === 'upload') setMode('upload');
    else if (action === 'share-failed') toast(t('pwa.shareFailed'));
    else if (action === 'share')
      void takeShared().then(
        (s) => s && (setIncoming(s), setMode('note')),
        () => toast(t('pwa.shareFailed')),
      );
  }, [location, navigate, newNote, toast, t]);
  useEffect(() => onLaunchFiles((files) => (setIncoming({ text: '', files }), setMode('note'))), []);

  useEffect(() => {
    openFab = (m) => (m === 'case' ? setNewCase(true) : setMode(m));
    return () => void (openFab = null);
  }, []);
  // "n" starts a real note in the editor, "u" opens the upload (only when nothing else has focus).
  useHotkeys(
    {
      n: () => !newNote.busy && newNote.create(),
      u: () => setMode('upload'),
    },
    'global',
  );

  useEffect(() => {
    if (mode === 'closed') return;
    // A click into the quick note's "/" or "@" menu (on <body>) is still inside the sheet.
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && !(e.target as Element).closest?.('.ed-menu') && setMode('closed');
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [mode]);

  const open = mode !== 'closed';
  return (
    <div className={`fab-wrap ${open ? 'open' : ''}`} ref={ref}>
      {open && <div className="fab-scrim" aria-hidden="true" />}
      {open && (
        <FabSheet label={t('fab.label')} onClose={() => setMode('closed')}>
          {mode === 'menu' && (
            <div className="fab-menu" role="menu" onKeyDown={(e) => roveFocus(e, [...e.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]')], { wrap: true })}>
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
          {mode === 'note' && (
            <QuickNote
              initial={incoming}
              onBack={() => setMode('menu')}
              onDone={() => {
                setIncoming(null);
                setMode('closed');
              }}
            />
          )}
          {mode === 'remember' && <QuickRemember onBack={() => setMode('menu')} onDone={() => setMode('closed')} />}
          {mode === 'upload' && <QuickUpload onBack={() => setMode('menu')} />}
        </FabSheet>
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

/**
 * The sheet is a dialog: focus moves in (first item or field), Tab stays inside, Escape closes the
 * sheet (after any "/" or "@" menu inside it) and focus returns to the "+".
 */
function FabSheet({ label, onClose, children }: { label: string; onClose: () => void; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  return (
    <div ref={ref} className="fab-sheet" role="dialog" aria-label={label} tabIndex={-1}>
      {children}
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

/** Drag (mouse, pen, finger) or arrow keys change the writing box's height; it is remembered. */
function NoteResizer({ height, onChange, label }: { height: number; onChange: (px: number) => void; label: string }) {
  const set = (px: number) => {
    const h = clampHeight(px, window.innerHeight);
    onChange(h);
    saveHeight(h);
  };
  return (
    <div
      className="qn-resize"
      role="separator"
      aria-orientation="horizontal"
      aria-label={label}
      aria-valuenow={height}
      aria-valuemin={NOTE_HEIGHT.min}
      tabIndex={0}
      onPointerDown={(e) => {
        e.preventDefault();
        const startY = e.clientY;
        const start = height;
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const move = (ev: PointerEvent) => set(start + ev.clientY - startY);
        const up = () => {
          el.removeEventListener('pointermove', move);
          el.removeEventListener('pointerup', up);
          el.removeEventListener('pointercancel', up);
        };
        el.addEventListener('pointermove', move);
        el.addEventListener('pointerup', up);
        el.addEventListener('pointercancel', up);
      }}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          set(height + (e.key === 'ArrowDown' ? NOTE_HEIGHT.step : -NOTE_HEIGHT.step));
        }
      }}
    >
      <span aria-hidden="true" />
    </div>
  );
}

/**
 * A quick note: rich text with "@" and "/" (see QuickEditor), files alongside. Saved through the
 * inbox note path (duplicate check on the plain text), with the rich page, so mentions become
 * links and to-dos become tasks. `initial`: text and files handed in from outside (share sheet).
 */
function QuickNote({ initial, onBack, onDone }: { initial?: { text: string; files: File[] } | null; onBack: () => void; onDone: () => void }) {
  const t = useT();
  const [boxHeight, setBoxHeight] = useState(() => clampHeight(loadHeight(), window.innerHeight));
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [content, setContent] = useState<QuickContent>({ doc: textDoc(initial?.text ?? ''), text: initial?.text?.trim() ?? '' });
  const text = content.text;
  // Shared or opened files start uploading right away (once, also under StrictMode).
  const took = useRef(false);
  const fail = useErrorToast();
  const files = useCaptureFiles();
  useEffect(() => {
    if (took.current || !initial?.files.length) return;
    took.current = true;
    files.add(initial.files);
  }, [initial, files]);
  const pickFile = useRef<HTMLInputElement>(null);
  const pickPhoto = useRef<HTMLInputElement>(null);
  const state = captureState(text, files.files);
  // Saving waits for uploads still running; a file that failed meanwhile keeps the sheet open.
  const ready = async () => {
    const after = captureState(text, await files.settled());
    if (after.failed) throw new Error(t('fab.fixFailed'));
    return after.ids;
  };
  const save = useMutation({
    mutationFn: async () => {
      const ids = await ready();
      // Files without text are a capture on their own; an empty note around them adds nothing.
      if (!text.trim()) return { nodeId: ids[0] ?? null, duplicate: false, filesOnly: ids.length };
      return { ...(await api.note(text, ids, content.doc)), filesOnly: 0 };
    },
    onSuccess: (r) => {
      // The same text again is not a second note: say so and offer the existing one.
      const msg = r.filesOnly ? t('fab.uploaded', { count: r.filesOnly }) : r.duplicate ? t('fab.noteDuplicate') : t('fab.noteSaved');
      toast(msg, r.nodeId ? { label: t('fab.openItem'), run: () => navigate(r.filesOnly > 1 ? '/inbox' : `/n/${r.nodeId}`) } : undefined);
      void qc.invalidateQueries();
      onDone();
    },
    onError: (e) => fail(e),
  });
  // What was typed so far (and the files) moves into a real note, opened in the editor.
  const toEditor = useMutation({
    mutationFn: async () =>
      pageApi.createNote(undefined, content.doc, await ready()),
    onSuccess: (r) => {
      void qc.invalidateQueries({ queryKey: ['notes'] });
      onDone();
      navigate(`/n/${r.nodeId}`);
    },
    onError: (e) => fail(e),
  });
  const busy = save.isPending || toEditor.isPending;
  const submit = () => state.canSave && !busy && save.mutate();
  const drop = useDropTarget({ files: { label: t('fab.attachDrop'), run: files.add } });
  const picker = (ref: typeof pickFile, extra: React.InputHTMLAttributes<HTMLInputElement>) => (
    <input
      ref={ref}
      type="file"
      multiple
      hidden
      {...extra}
      onChange={(e) => {
        files.add([...(e.target.files ?? [])]);
        e.target.value = '';
      }}
    />
  );
  return (
    <form
      className={`fab-panel qn ${drop.over ? 'over' : ''}`}
      {...drop.props}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <SheetHead title={t('fab.note')} onBack={onBack} />
      {/* Same box before and after the editor loads: the sheet never changes height. */}
      <div className="field fab-note qn-box" style={{ height: boxHeight }}>
        <Suspense fallback={<div className="ed-content qn-editor qn-fallback">{t('fab.notePlaceholder')}</div>}>
          <QuickEditor
            initialText={initial?.text}
            placeholder={t('fab.notePlaceholder')}
            label={t('fab.note')}
            onChange={setContent}
            onSubmit={submit}
            onFiles={files.add}
            onPickFiles={() => pickFile.current?.click()}
          />
        </Suspense>
      </div>
      <NoteResizer height={boxHeight} onChange={setBoxHeight} label={t('fab.resizeNote')} />
      <CaptureList files={files.files} onRemove={files.remove} />
      {picker(pickFile, {})}
      {picker(pickPhoto, { accept: 'image/*', capture: 'environment' })}
      <div className="fab-foot">
        <span className="qn-tools">
          <button type="button" className="icon-btn" aria-label={t('fab.attach')} title={t('fab.attach')} onClick={() => pickFile.current?.click()}>
            <Paperclip />
          </button>
          <button type="button" className="icon-btn qn-camera" aria-label={t('fab.photo')} title={t('fab.photo')} onClick={() => pickPhoto.current?.click()}>
            <Camera />
          </button>
          <span className="faint key-hint">{state.pending ? t('fab.uploading') : t('fab.saveHint')}</span>
        </span>
        <button type="button" className="btn ghost" disabled={busy || state.failed > 0} onClick={() => toEditor.mutate()}>
          {t('fab.openEditor')}
        </button>
        <button type="submit" className="btn primary" disabled={!state.canSave || busy}>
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
