import { generateHTML, type Editor, type JSONContent } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import { BubbleMenu } from '@tiptap/react/menus';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bold, Code, Ellipsis, FileText, Heading2, Highlighter, History, Italic, Link as LinkIcon, PenLine, Strikethrough, Type, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useT } from '../../i18n';
import { relativeTime } from '../../lib/format';
import { seedRefs } from '../../lib/refs';
import { api } from '../../api';
import { NODE_MIME, type DragNode } from '../../lib/dnd';
import { Portal, useDialog, useToast } from '../ui';
import { BlockMenu, turnInto } from './BlockMenu';
import { pasteMarkdown, pageExtensions, type EditorHost } from './extensions';
import { parseNodeLink } from './links';
import { PageConflict, pageApi, type PageState } from './pageApi';
import { groupSessions } from './sessions';
import { SLASH, TURN_INTO } from './slash';
import { TableBar } from './TableBar';
import './editor.css';

type Status = 'saved' | 'dirty' | 'saving' | 'conflict' | 'error';
// Each save is a version (append-only), so wait for a real pause; the drawer groups bursts.
const SAVE_DELAY_MS = 1500;

/**
 * The page of a node (design doc §16j). A note's page is its content; a document's page is the
 * user's layer on top of the untouched original — notes, or a working copy of its text.
 */
export function PageEditor({ nodeId, mode, workingCopy }: { nodeId: string; mode: 'note' | 'document'; workingCopy?: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const q = useQuery({
    queryKey: ['page', nodeId],
    queryFn: async () => {
      const page = await pageApi.get(nodeId);
      if (page.doc) seedRefs(qc, page.doc);
      return page;
    },
    staleTime: Infinity,
    gcTime: 0,
  });
  const [open, setOpen] = useState(false);
  const [seedCopy, setSeedCopy] = useState(false);
  if (q.error) return <div className="error-box">{(q.error as Error).message}</div>;
  if (!q.data) return <div className="ed-loading faint">…</div>;
  const page = q.data;
  // A document without a page yet: offer to start one instead of showing an empty editor.
  if (mode === 'document' && page.version === 0 && !open)
    return (
      <div className="ed-start">
        <button type="button" className="btn ghost" title={t('editor.pageHint')} onClick={() => setOpen(true)}>
          <PenLine /> {t('editor.editPage')}
        </button>
        {workingCopy && page.seed && (
          <button
            type="button"
            className="btn ghost"
            title={t('editor.workingCopyHint')}
            onClick={() => {
              setSeedCopy(true);
              setOpen(true);
            }}
          >
            <FileText /> {t('editor.workingCopy')}
          </button>
        )}
      </div>
    );
  return <LoadedEditor page={page} mode={mode} seedCopy={seedCopy} autofocus={open || (mode === 'note' && page.version === 0 && !page.seed)} />;
}

function LoadedEditor({ page, mode, seedCopy, autofocus }: { page: PageState; mode: 'note' | 'document'; seedCopy: boolean; autofocus: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const toast = useToast();
  const id = page.nodeId;
  const version = useRef(page.version);
  const [status, setStatus] = useState<Status>('saved');
  const [conflict, setConflict] = useState<PageState | null>(null);
  const [history, setHistory] = useState(false);
  const [linking, setLinking] = useState(false);
  const [moreFormats, setMoreFormats] = useState(false);
  const [turning, setTurning] = useState(false);
  const [blockMenu, setBlockMenu] = useState<{ pos: number; anchor: DOMRect } | null>(null);
  const [words, setWords] = useState(0);
  const files = useRef<HTMLInputElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const inflight = useRef(false);
  const again = useRef(false);
  const dirty = useRef(false);
  const blocked = useRef(false); // while a conflict is open nothing is saved
  // The first save of a working copy records where its text came from.
  const provenance = useRef(seedCopy && page.seed?.extractionId ? { origin: 'working_copy' as const, basedOn: page.seed.extractionId } : {});
  const editorRef = useRef<Editor | null>(null);

  const save = useCallback(
    async (keepalive = false) => {
      const editor = editorRef.current;
      if (!editor || blocked.current || !dirty.current) return;
      if (inflight.current) {
        again.current = true;
        return;
      }
      inflight.current = true;
      dirty.current = false;
      setStatus('saving');
      try {
        const r = await pageApi.save(id, editor.getJSON(), version.current, { ...provenance.current, keepalive });
        version.current = r.version;
        provenance.current = {};
        setStatus(dirty.current ? 'dirty' : 'saved');
        void qc.invalidateQueries({ queryKey: ['node', id] });
        // A saved to-do (or a new link) changes what the live blocks list.
        void qc.invalidateQueries({ queryKey: ['tasks-block'] });
      } catch (e) {
        dirty.current = true;
        if (e instanceof PageConflict) {
          blocked.current = true;
          setConflict(e.current);
          setStatus('conflict');
        } else setStatus('error');
      } finally {
        inflight.current = false;
        if (again.current) {
          again.current = false;
          void save();
        }
      }
    },
    [id, qc],
  );

  // A page's files hang on it (`attachment_of`); each lands as a card where it was dropped.
  const attach = (list: File[], at?: number) =>
    void api.uploadTo(list, { linkTo: id, linkKind: 'attachment_of' }).then(
      ({ results }) => {
        if (editorRef.current) insertBlocks(editorRef.current, results.map((r) => ({ type: 'embed', attrs: { id: r.nodeId, label: r.filename } })), at);
        void qc.invalidateQueries({ queryKey: ['node', id] });
      },
      (e: Error) => toast(t('upload.failed', { message: e.message })),
    );

  // Callbacks for the blocks (stable object; the extensions are built once per page).
  const host = useRef<EditorHost>({ pickFiles: () => files.current?.click(), openBlockMenu: (pos, anchor) => setBlockMenu({ pos, anchor }) }).current;
  const extensions = useMemo(() => pageExtensions(t, id, host), [t, id, host]);
  const editor = useEditor({
    extensions,
    ...(page.doc
      ? { content: page.doc }
      : page.seed && (mode === 'note' || seedCopy)
        ? { content: page.seed.text, contentType: 'markdown' as const }
        : {}),
    autofocus: autofocus ? 'end' : false,
    editorProps: {
      attributes: { class: 'ed-content', 'aria-label': t('editor.page') },
      handlePaste: (_view, event) => {
        const pasted = [...(event.clipboardData?.files ?? [])];
        if (mode === 'note' && pasted.length) {
          attach(pasted);
          return true;
        }
        // A Zettra link on its own becomes a card of that entry.
        const linked = parseNodeLink(event.clipboardData?.getData('text/plain') ?? '', location.origin);
        if (linked && linked !== id && editorRef.current) {
          insertBlocks(editorRef.current, [{ type: 'embed', attrs: { id: linked } }]);
          return true;
        }
        return editorRef.current ? pasteMarkdown(editorRef.current, event) : false;
      },
      // Files dropped into a note's text are attached where they land; an entry dragged from the
      // sidebar, search or a list becomes a card there (instead of the page-wide "link" drop).
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
        const raw = event.dataTransfer?.getData(NODE_MIME);
        if (raw) {
          event.stopPropagation();
          try {
            const n = JSON.parse(raw) as DragNode;
            if (n.id === id) return true;
            if (editorRef.current) insertBlocks(editorRef.current, [{ type: 'embed', attrs: { id: n.id, label: n.title } }], at);
          } catch {
            // Not ours: ignore.
          }
          return true;
        }
        const dropped = [...(event.dataTransfer?.files ?? [])];
        if (mode !== 'note' || dropped.length === 0) return false;
        event.stopPropagation();
        attach(dropped, at);
        return true;
      },
    },
    onCreate: ({ editor: e }) => setWords(countWords(e)),
    onUpdate: ({ editor: e }) => {
      setWords(countWords(e));
      dirty.current = true;
      if (!blocked.current) setStatus('dirty');
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void save(), SAVE_DELAY_MS);
    },
  });
  editorRef.current = editor;

  // A working copy is a real version right away, so it shows up in search and history.
  useEffect(() => {
    if (editor && seedCopy && page.version === 0) {
      dirty.current = true;
      void save();
    }
  }, [editor, seedCopy, page.version, save]);

  // "#b-…" (a copied block link) scrolls to that block and marks it briefly.
  useEffect(() => {
    const m = /^#b-([\w-]+)$/.exec(location.hash);
    const el = m && editor?.view.dom.querySelector<HTMLElement>(`[data-bid="${m[1]}"]`);
    if (!el) return;
    el.scrollIntoView({ block: 'center' });
    el.classList.add('ed-flash');
    const h = setTimeout(() => el.classList.remove('ed-flash'), 1600);
    return () => clearTimeout(h);
  }, [editor]);

  // Leaving the page (route change or tab close) still stores the last keystrokes.
  useEffect(() => {
    const flush = () => {
      clearTimeout(timer.current);
      if (dirty.current) void save(true);
    };
    window.addEventListener('beforeunload', flush);
    return () => {
      window.removeEventListener('beforeunload', flush);
      flush();
    };
  }, [save]);

  const load = (state: { version: number; doc: JSONContent | null }) => {
    version.current = state.version;
    editor?.commands.setContent(state.doc ?? '', { emitUpdate: false });
    dirty.current = false;
    blocked.current = false;
    setConflict(null);
    setStatus('saved');
  };

  if (!editor) return null;
  const statusLabel = t(`editor.status.${status}`);
  return (
    <div className={`ed ${mode}`}>
      <div className="ed-bar">
        {mode === 'document' && <span className="ed-title">{t('editor.page')}</span>}
        <span className="ed-words num">{t('editor.words', { count: words })}</span>
        <span className={`ed-status ${status}`} role="status" aria-live="polite">
          {statusLabel}
        </span>
        <button type="button" className="btn ghost ed-history-btn" onClick={() => setHistory(true)}>
          <History /> {t('editor.history')}
        </button>
      </div>
      {conflict && (
        <div className="ed-conflict" role="alert">
          <div>
            <b>{t('editor.conflictTitle')}</b> {t('editor.conflictLead', { version: conflict.version })}
          </div>
          <button type="button" className="btn ghost" onClick={() => load(conflict)}>
            {t('editor.takeServer')}
          </button>
          <button
            type="button"
            className="btn"
            onClick={() => {
              // Rebase: my content becomes the next version on top of theirs (theirs stays in history).
              version.current = conflict.version;
              blocked.current = false;
              setConflict(null);
              dirty.current = true;
              void save();
            }}
          >
            {t('editor.keepMine')}
          </button>
        </div>
      )}
      <BubbleMenu
        editor={editor}
        className="ed-bubble"
        // Text only: a selected card, live list or drawing has its own controls.
        shouldShow={({ view, state, from, to, element }) => {
          const sel = state.selection;
          const focused = view.hasFocus() || element.contains(document.activeElement);
          return focused && editor.isEditable && sel instanceof TextSelection && !sel.empty && state.doc.textBetween(from, to).length > 0 && !editor.isActive('codeBlock');
        }}
      >
        <FormatButton on={editor.isActive('bold')} label={t('editor.format.bold')} run={() => editor.chain().focus().toggleBold().run()}>
          <Bold />
        </FormatButton>
        <FormatButton on={editor.isActive('italic')} label={t('editor.format.italic')} run={() => editor.chain().focus().toggleItalic().run()}>
          <Italic />
        </FormatButton>
        <FormatButton on={editor.isActive('highlight')} label={t('editor.format.highlight')} run={() => editor.chain().focus().toggleMark('highlight').run()}>
          <Highlighter />
        </FormatButton>
        <FormatButton on={editor.isActive('link') || linking} label={t('editor.format.link')} run={() => setLinking(true)}>
          <LinkIcon />
        </FormatButton>
        <FormatButton on={turning} label={t('editor.format.turnInto')} run={() => setTurning((x) => !x)}>
          <Type />
        </FormatButton>
        {/* The rarer marks wait behind "⋯", so the bubble stays six 36 px buttons wide. */}
        {moreFormats ? (
          <>
            <FormatButton on={editor.isActive('heading', { level: 2 })} label={t('editor.format.heading')} run={() => editor.chain().focus().toggleHeading({ level: 2 }).run()}>
              <Heading2 />
            </FormatButton>
            <FormatButton on={editor.isActive('strike')} label={t('editor.format.strike')} run={() => editor.chain().focus().toggleStrike().run()}>
              <Strikethrough />
            </FormatButton>
            <FormatButton on={editor.isActive('code')} label={t('editor.format.code')} run={() => editor.chain().focus().toggleCode().run()}>
              <Code />
            </FormatButton>
          </>
        ) : (
          <FormatButton on={false} label={t('editor.moreFormats')} run={() => setMoreFormats(true)}>
            <Ellipsis />
          </FormatButton>
        )}
        {turning && (
          <div className="ed-bubble-turn menu menu-icons" role="menu">
            {TURN_INTO.map((key) => (
              <button
                key={key}
                type="button"
                role="menuitem"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setTurning(false);
                  const { $from } = editor.state.selection;
                  turnInto(editor, $from.depth ? $from.before(1) : 0, key, host);
                }}
              >
                {SLASH.find((s) => s.key === key)!.icon} {t(`editor.slash.${key}` as 'editor.slash.text')}
              </button>
            ))}
          </div>
        )}
        {linking && (
          <LinkField
            initial={(editor.getAttributes('link').href as string | undefined) ?? ''}
            label={t('editor.format.linkPrompt')}
            onDone={(href) => {
              setLinking(false);
              if (href === null) return void editor.commands.focus();
              if (href === '') editor.chain().focus().extendMarkRange('link').unsetLink().run();
              else editor.chain().focus().extendMarkRange('link').setLink({ href }).run();
            }}
          />
        )}
      </BubbleMenu>
      <input
        ref={files}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          const picked = [...(e.target.files ?? [])];
          e.target.value = '';
          if (picked.length) attach(picked);
        }}
      />
      <div
        ref={surface}
        className="ed-surface"
        onClick={(e) => {
          // @-mentions are links to other nodes: open them inside the app.
          const a = (e.target as HTMLElement).closest('a.mention');
          if (a) {
            e.preventDefault();
            navigate(a.getAttribute('href')!);
          }
        }}
      >
        <EditorContent editor={editor} />
        <TableBar editor={editor} surface={surface} />
      </div>
      {blockMenu && <BlockMenu editor={editor} pos={blockMenu.pos} anchor={blockMenu.anchor} noteId={id} host={host} onClose={() => setBlockMenu(null)} />}
      {history && (
        <HistoryDrawer
          nodeId={id}
          current={version.current}
          render={(doc) => generateHTML(doc, extensions)}
          onClose={() => setHistory(false)}
          onRestore={async (v) => {
            clearTimeout(timer.current);
            await save();
            const r = await pageApi.restore(id, v, version.current);
            load({ version: r.version, doc: (await pageApi.version(id, r.version)).doc });
            void qc.invalidateQueries({ queryKey: ['node', id] });
            setHistory(false);
          }}
        />
      )}
    </div>
  );
}

/**
 * Puts cards next to the top-level block at `at` (default: the cursor): in place of it when it is
 * an empty line, else right after it. Valid wherever the cursor is (code, table, a sentence), and
 * still right when an upload finishes after more typing.
 */
function insertBlocks(editor: Editor, blocks: JSONContent[], at?: number): void {
  const { doc } = editor.state;
  const $at = doc.resolve(Math.min(at ?? editor.state.selection.from, doc.content.size));
  if ($at.depth === 0) return void editor.chain().focus().insertContentAt($at.pos, blocks).run();
  const block = $at.node(1);
  const empty = block.type.name === 'paragraph' && block.content.size === 0;
  const range = empty ? { from: $at.before(1), to: $at.after(1) } : $at.after(1);
  editor.chain().focus().insertContentAt(range, blocks).run();
}

/** Words of the page, for the footer count (cheap even for long pages: one text walk). */
function countWords(editor: Editor): number {
  const text = editor.state.doc.textBetween(0, editor.state.doc.content.size, ' ', ' ');
  return text.match(/[\p{L}\p{N}]+(?:[-'’][\p{L}\p{N}]+)*/gu)?.length ?? 0;
}

function FormatButton({ on, label, run, children }: { on: boolean; label: string; run: () => void; children: React.ReactNode }) {
  return (
    <button type="button" className={on ? 'on' : ''} title={label} aria-label={label} aria-pressed={on} onMouseDown={(e) => e.preventDefault()} onClick={run}>
      {children}
    </button>
  );
}

/** The link field inside the bubble menu: Enter applies, Escape cancels, an empty value removes the link. */
function LinkField({ initial, label, onDone }: { initial: string; label: string; onDone: (href: string | null) => void }) {
  const [value, setValue] = useState(initial);
  return (
    <input
      className="field ed-link-field"
      type="url"
      autoFocus
      value={value}
      placeholder="https://"
      aria-label={label}
      title={label}
      onChange={(e) => setValue(e.target.value)}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          onDone(value.trim());
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onDone(null);
        }
      }}
      onBlur={() => onDone(null)}
    />
  );
}

function HistoryDrawer({
  nodeId,
  current,
  render,
  onClose,
  onRestore,
}: {
  nodeId: string;
  current: number;
  render: (doc: JSONContent) => string;
  onClose: () => void;
  onRestore: (v: number) => Promise<void>;
}) {
  const t = useT();
  const list = useQuery({ queryKey: ['page-versions', nodeId, current], queryFn: () => pageApi.versions(nodeId) });
  const [picked, setPicked] = useState<number | null>(null);
  const preview = useQuery({ queryKey: ['page-version', nodeId, picked], queryFn: () => pageApi.version(nodeId, picked!), enabled: picked !== null });
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLElement>(null);
  useDialog(dialog, onClose);
  const sessions = useMemo(() => groupSessions(list.data ?? []), [list.data]);
  return (
    <Portal>
      <div className="palette-backdrop ed-drawer-backdrop" onMouseDown={onClose}>
      <aside ref={dialog} className="ed-drawer" role="dialog" aria-modal="true" aria-label={t('editor.history')} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}>
        <div className="ed-drawer-head">
          <b>{t('editor.history')}</b>
          <button type="button" className="icon-btn" aria-label={t('editor.close')} title={t('editor.close')} onClick={onClose}>
            <X />
          </button>
        </div>
        {list.data?.length === 0 && <div className="empty">{t('editor.historyEmpty')}</div>}
        <ul className="ed-versions">
          {sessions.map((v) => (
            <li key={v.version}>
              <button type="button" className={picked === v.version ? 'on' : ''} onClick={() => setPicked(v.version)}>
                <span>
                  {t('editor.version', { n: v.version })}
                  {v.changes > 1 && <span className="faint"> · {t('editor.changes', { count: v.changes })}</span>}
                </span>
                <span className="faint">
                  {relativeTime(v.created_at)}
                  {v.author ? ` · ${v.author}` : ''}
                  {v.origin !== 'user' ? ` · ${t(`editor.origin.${v.origin}`)}` : ''}
                  {v.restored_from ? ` ${t('editor.restoredFrom', { n: v.restored_from })}` : ''}
                </span>
              </button>
            </li>
          ))}
        </ul>
        {picked !== null && preview.data && (
          <div className="ed-preview">
            {/* HTML generated from the page schema (text escaped, unsafe link protocols dropped) */}
            <div className="ed-content" dangerouslySetInnerHTML={{ __html: render(preview.data.doc) }} />
            {picked !== current && (
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  void onRestore(picked).finally(() => setBusy(false));
                }}
              >
                {t('editor.restore')}
              </button>
            )}
          </div>
        )}
      </aside>
      </div>
    </Portal>
  );
}
