import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  ArrowRight,
  Brain,
  Briefcase,
  CalendarDays,
  SquareKanban,
  Hash,
  Inbox,
  Keyboard,
  Link2,
  ListChecks,
  Mic,
  Moon,
  Network,
  NotebookPen,
  Plug,
  Search,
  Settings2,
  ShieldOff,
  Sparkles,
  StickyNote,
  Sun,
  SunMoon,
  Upload,
  UserRound,
  WandSparkles,
  type LucideIcon,
  FolderTree,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type SearchMeta } from '../api';
import { useT } from '../i18n';
import { fieldLabel, fieldValue, formatDate, typeLabel } from '../lib/format';
import { useDomain } from './domain';
import { useNewNote } from './editor/NewNote';
import { ResultRow } from './ResultRow';
import { Portal, StatusPill, useDialog } from './ui';
import { Thumb } from './Thumb';
import { commandScore } from '../lib/keys';
import { openQuick } from './Fab';
import { openShortcuts } from './Hotkeys';
import { chooseTheme, openAccount } from './AuthGate';
import { openSetupAssistant } from './onboarding/SetupAssistant';
import { useFeature } from './useMe';

/** A command the palette runs by name ("neue notiz", "hochladen", "kalender") + Enter. */
interface Command {
  key: string;
  label: string;
  icon: LucideIcon;
  /** Extra words it answers to, both languages, without umlauts needed. */
  syn: string[];
  run: () => void;
  kbd?: string;
  page?: boolean;
}

/** Commands on an empty query (the most common creations). */
const START = ['newNote', 'quickNote', 'upload', 'newCase', 'shortcuts'];

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

type Item = { key: string; id: string; type: string; title: string; snippet?: string | null; date?: string | null; group: string; meta?: SearchMeta | null; summary?: string | null };

/**
 * Quick search (`/` or ⌘K): title typeahead plus full hybrid search as rich rows, with a preview of
 * the focused result. ↑↓ move, Enter opens, Tab or → moves into the preview.
 */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const previewRef = useRef<HTMLDivElement>(null);
  const dq = useDebounced(q.trim(), 140);
  const { domain } = useDomain();
  const newNote = useNewNote();
  const ref = useRef<HTMLDivElement>(null);
  // Focus stays inside, Escape closes, and focus returns to where it was (useDialog).
  useDialog(ref, onClose);
  const hasCases = useFeature('cases');
  const hasMemory = useFeature('memory');
  const hasMeetings = useFeature('meetings');
  const hasMap = useFeature('map');
  const hasConnectors = useFeature('connectors');

  const commands = useMemo<Command[]>(() => {
    const go = (to: string) => () => navigate(to);
    const all: Array<Command | false> = [
      { key: 'newNote', label: t('palette.cmd.newNote'), icon: NotebookPen, syn: ['neu notiz', 'new note', 'schreiben'], run: () => newNote.create(), kbd: 'n' },
      { key: 'quickNote', label: t('palette.cmd.quickNote'), icon: StickyNote, syn: ['quick note', 'notiz schnell', 'capture'], run: () => openQuick('note') },
      { key: 'upload', label: t('palette.cmd.upload'), icon: Upload, syn: ['hochladen', 'upload', 'datei', 'file', 'scan'], run: () => openQuick('upload'), kbd: 'u' },
      hasCases && { key: 'newCase', label: t('palette.cmd.newCase'), icon: Briefcase, syn: ['vorgang anlegen', 'new case', 'akte'], run: () => openQuick('case') },
      hasMemory && { key: 'remember', label: t('palette.cmd.remember'), icon: Brain, syn: ['merken', 'merk dir', 'remember'], run: () => openQuick('remember') },
      hasMeetings && { key: 'meeting', label: t('palette.cmd.meeting'), icon: Mic, syn: ['aufnehmen', 'meeting', 'besprechung', 'record'], run: go('/meeting/new') },
      { key: 'shortcuts', label: t('palette.cmd.shortcuts'), icon: Keyboard, syn: ['tastenkurzel', 'shortcuts', 'hilfe', 'help', 'keys'], run: openShortcuts, kbd: '?' },
      { key: 'account', label: t('palette.cmd.account'), icon: UserRound, syn: ['konto', 'profil', 'account', 'passwort', 'password', 'sprache'], run: () => void openAccount() },
      { key: 'themeDark', label: t('palette.cmd.themeDark'), icon: Moon, syn: ['dunkel', 'dark', 'design', 'darstellung', 'theme', 'nacht'], run: () => chooseTheme('dark') },
      { key: 'themeLight', label: t('palette.cmd.themeLight'), icon: Sun, syn: ['hell', 'light', 'design', 'darstellung', 'theme'], run: () => chooseTheme('light') },
      { key: 'themeSystem', label: t('palette.cmd.themeSystem'), icon: SunMoon, syn: ['system', 'automatisch', 'design', 'darstellung', 'theme'], run: () => chooseTheme('system') },
      { key: 'setup', label: t('palette.cmd.setup'), icon: WandSparkles, syn: ['einrichtung', 'setup', 'assistent'], run: openSetupAssistant },
      { key: 'p-start', label: t('nav.zia'), icon: Sparkles, syn: ['start', 'zia', 'home', 'dashboard'], run: go('/'), page: true },
      { key: 'p-inbox', label: t('nav.inbox'), icon: Inbox, syn: ['inbox', 'briefkasten', 'posteingang'], run: go('/inbox'), page: true },
      { key: 'p-notes', label: t('nav.notes'), icon: StickyNote, syn: ['notes', 'notizen'], run: go('/notes'), page: true },
      { key: 'p-calendar', label: t('nav.calendar'), icon: CalendarDays, syn: ['calendar', 'kalender', 'termine'], run: go('/calendar'), page: true },
      { key: 'p-board', label: t('nav.board'), icon: SquareKanban, syn: ['board', 'kanban', 'aufgaben', 'tasks', 'tickets', 'backlog'], run: go('/board'), page: true },
      { key: 'p-review', label: t('nav.review'), icon: ListChecks, syn: ['review', 'prufen'], run: go('/review'), page: true },
      hasCases && { key: 'p-cases', label: t('nav.cases'), icon: Briefcase, syn: ['cases', 'vorgange'], run: go('/cases'), page: true },
      { key: 'p-folders', label: t('folder.title'), icon: FolderTree, syn: ['tags', 'ordner', 'folders', 'themen', 'topics', 'schlagworte'], run: go('/ordner'), page: true },
      { key: 'p-quarantine', label: t('nav.quarantine'), icon: ShieldOff, syn: ['quarantine', 'virus'], run: go('/quarantine'), page: true },
      { key: 'p-types', label: t('nav.types'), icon: Hash, syn: ['vorlagen', 'templates', 'types', 'supertags'], run: go('/types'), page: true },
      hasMap && { key: 'p-map', label: t('nav.map'), icon: Network, syn: ['karte', 'map', 'graph', 'zusammenhange'], run: go('/map'), page: true },
      hasMemory && { key: 'p-memory', label: t('nav.memory'), icon: Brain, syn: ['memory', 'gedachtnis'], run: go('/memory'), page: true },
      hasConnectors && { key: 'p-connections', label: t('nav.connections'), icon: Plug, syn: ['einstellungen', 'settings', 'konten', 'mail', 'imap', 'google', 'verbindungen'], run: go('/connections'), page: true },
      !hasConnectors && { key: 'p-settings', label: t('nav.settings'), icon: Settings2, syn: ['einstellungen', 'settings'], run: openSetupAssistant, page: true },
    ];
    return all.filter((c): c is Command => !!c);
  }, [t, navigate, newNote, hasCases, hasMemory, hasMeetings, hasMap, hasConnectors]);

  // Typed commands rank by how well the words start their label or a synonym.
  const cmdHits = useMemo(() => {
    const query = q.trim();
    if (!query) return START.map((k) => commands.find((c) => c.key === k)).filter((c): c is Command => !!c);
    return commands
      .map((c) => ({ c, s: commandScore(query, c.label, c.syn) }))
      .filter((x) => x.s > 0)
      // Actions first, then pages; each by how well it matched.
      .sort((a, b) => Number(!!a.c.page) - Number(!!b.c.page) || b.s - a.s)
      .slice(0, 5)
      .map((x) => x.c);
  }, [q, commands]);

  const suggest = useQuery({ queryKey: ['suggest', dq], queryFn: () => api.suggest(dq), enabled: dq.length > 0, placeholderData: keepPreviousData });
  const search = useQuery({ queryKey: ['search', dq, domain], queryFn: () => api.search(dq, undefined, domain), enabled: dq.length > 1, placeholderData: keepPreviousData });

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    const hits = new Map((search.data?.hits ?? []).map((h) => [h.node.id, h]));
    const seen = new Set<string>();
    for (const s of suggest.data ?? []) {
      seen.add(s.id);
      const h = hits.get(s.id);
      out.push({
        key: `s${s.id}`,
        id: s.id,
        type: s.type,
        title: s.title,
        snippet: h?.snippet ?? null,
        date: h?.node.occurredAt ?? s.occurredAt ?? null,
        group: t('palette.groupTitle'),
        meta: h?.meta ?? s.meta ?? null,
        summary: s.summary ?? h?.node.summary ?? null,
      });
    }
    for (const h of search.data?.hits ?? []) {
      if (seen.has(h.node.id)) continue;
      out.push({
        key: `h${h.node.id}`,
        id: h.node.id,
        type: h.node.type,
        title: h.node.title ?? t('common.untitled'),
        snippet: h.snippet,
        date: h.node.occurredAt ?? null,
        group: t('palette.groupContent'),
        meta: h.meta ?? null,
        summary: h.node.summary,
      });
    }
    return out.slice(0, 20);
  }, [suggest.data, search.data, t]);

  // One list: the matching commands first, then the entries; "all results" closes it.
  const total = cmdHits.length + items.length;
  const keyAt = (i: number) => (i < cmdHits.length ? `c${cmdHits[i]!.key}` : items[i - cmdHits.length]?.key ?? null);
  // Keep the focused row while results refresh: follow its key, else fall back to the first row.
  const selKey = useRef<string | null>(null);
  // A new query starts at the best match; only a refresh of the same query keeps the focused row.
  const lastQ = useRef(q);
  useEffect(() => {
    if (lastQ.current !== q) {
      lastQ.current = q;
      selKey.current = null;
    }
    let i = -1;
    for (let k = 0; k < total; k++) if (keyAt(k) === selKey.current) i = k;
    setSel(i >= 0 ? i : 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, cmdHits]);
  useEffect(() => {
    selKey.current = keyAt(sel);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel]);
  const focused = sel >= cmdHits.length ? items[sel - cmdHits.length] : undefined;
  // Key fields and the summary come from the node itself; the card facts from the hit's meta.
  const preview = useQuery({ queryKey: ['node', focused?.id], queryFn: () => api.node(focused!.id), enabled: !!focused, staleTime: 30_000, placeholderData: keepPreviousData });
  const refreshing = (suggest.isFetching || search.isFetching) && items.length > 0;

  const go = (item?: Item) => {
    if (item) navigate(item.type === 'supertag' ? `/types/${item.id}` : `/n/${item.id}`);
    else if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
    // Empty query: a new note.
    else newNote.create();
    onClose();
  };
  const runCmd = (c: Command) => {
    onClose();
    c.run();
  };
  const choose = (i: number) => (i < cmdHits.length ? runCmd(cmdHits[i]!) : go(items[i - cmdHits.length]));

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, q.trim() ? total : total - 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.target !== previewRef.current) {
      e.preventDefault();
      choose(sel);
    } else if ((e.key === 'Tab' && !e.shiftKey) || (e.key === 'ArrowRight' && (e.target as HTMLInputElement).selectionStart === q.length)) {
      if (focused && previewRef.current) {
        e.preventDefault();
        previewRef.current.focus();
      }
    } else if (e.key === 'ArrowLeft' && e.target === previewRef.current) input.current?.focus();
  };

  let lastGroup = '';
  const d = preview.data;
  return (
    <Portal>
      <div className="palette-backdrop" onMouseDown={onClose}>
        <div ref={ref} className="palette quick" role="dialog" aria-modal="true" aria-label={t('palette.placeholder')} onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
          <div className="palette-input">
            <Search />
            <input
              ref={input}
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={t('palette.placeholder')}
              aria-label={t('palette.placeholder')}
              role="combobox"
              aria-expanded="true"
              aria-controls="palette-list"
              aria-autocomplete="list"
              aria-activedescendant={`pal-${sel}`}
            />
            <span className="kbd">esc</span>
          </div>
          <div className="palette-body">
            <div id="palette-list" className={`palette-list ${refreshing ? 'is-fetching' : ''}`} role="listbox" aria-busy={refreshing}>
              {cmdHits.map((c, i) => (
                <div key={c.key} role="presentation">
                {(i === 0 || !!cmdHits[i - 1]!.page !== !!c.page) && <div className="palette-group">{c.page ? t('palette.groupPages') : t('palette.groupActions')}</div>}
                <div
                  id={`pal-${i}`}
                  role="option"
                  aria-selected={i === sel}
                  className={`row all-results palette-cmd ${i === sel ? 'selected' : ''}`}
                  onMouseEnter={() => setSel(i)}
                  onClick={() => runCmd(c)}
                >
                  <c.icon />
                  <div className="row-title">{c.label}</div>
                  {c.kbd && <span className="kbd">{c.kbd}</span>}
                </div>
                </div>
              ))}
              {items.map((item, j) => {
                const i = j + cmdHits.length;
                const header = item.group !== lastGroup ? <div className="palette-group">{item.group}</div> : null;
                lastGroup = item.group;
                return (
                  <div key={item.key} id={`pal-${i}`}>
                    {header}
                    <ResultRow
                      id={item.id}
                      type={item.type}
                      title={item.title}
                      snippet={item.snippet}
                      date={item.date}
                      meta={item.meta}
                      selected={i === sel}
                      onHover={() => setSel(i)}
                      onOpen={() => go(item)}
                      draggable={false}
                    />
                  </div>
                );
              })}
              {q.trim() && (
                <div id={`pal-${total}`} role="option" aria-selected={sel === total} className={`row all-results ${sel === total ? 'selected' : ''}`} onMouseEnter={() => setSel(total)} onClick={() => go()}>
                  <ArrowRight />
                  <div className="row-title">{t('palette.allResults', { q: q.trim() })}</div>
                </div>
              )}
              {!q.trim() && <div className="empty">{t('palette.empty')}</div>}
            </div>
            {focused && (
              <aside className="palette-preview" ref={previewRef} tabIndex={0} onKeyDown={(e) => e.key === 'Enter' && go(focused)} aria-label={t('palette.preview')}>
                {d ? (
                  <div className={`preview-inner ${d.node.id === focused.id ? '' : 'is-stale'}`}>
                    <Thumb
                      key={d.node.id}
                      id={d.node.id}
                      type={d.node.type}
                      kind={d.node.content_kind}
                      available={!!items.find((it) => it.id === d.node.id)?.meta?.thumb}
                      className="preview-thumb"
                      sheet={{
                        text: d.pages.map((pg) => pg.text).join('\n'),
                        ...(d.node.type === 'email'
                          ? { from: d.edges.find((e) => e.kind === 'sender' && e.direction === 'out')?.other_title ?? null, subject: d.node.title }
                          : {}),
                      }}
                    />
                    <div className="preview-kicker">
                      {typeLabel(d.node.type)} · {formatDate(d.node.occurred_at)}
                    </div>
                    <h3 className="preview-title">{d.node.title ?? t('common.untitled')}</h3>
                    {d.node.summary && <p className="preview-summary">{d.node.summary}</p>}
                    <dl className="preview-facts">
                      {d.fields
                        .filter((f) => f.review !== 'rejected')
                        .slice(0, 5)
                        .map((f) => (
                          <div key={f.id}>
                            <dt>{fieldLabel(f.key)}</dt>
                            <dd>{fieldValue(f)}</dd>
                          </div>
                        ))}
                    </dl>
                    <div className="preview-foot">
                      <StatusPill status={d.node.status} />
                      <span className="chip-tone muted">
                        <Link2 size={12} /> {t('palette.links', { count: d.connections ?? d.edges.length })}
                      </span>
                    </div>
                    <button type="button" className="btn primary preview-open" onClick={() => go(items.find((it) => it.id === d.node.id) ?? focused)}>
                      {t('palette.openItem')} <ArrowRight />
                    </button>
                  </div>
                ) : (
                  <div className="empty">{t('common.loading')}</div>
                )}
              </aside>
            )}
          </div>
          <div className="palette-foot">
            <span>
              <span className="kbd">↑↓</span> {t('palette.move')}
            </span>
            <span>
              <span className="kbd">↵</span> {focused ? t('palette.open') : t('palette.run')}
            </span>
            <span>
              <span className="kbd">⇥</span> {t('palette.toPreview')}
            </span>
            <span>
              <span className="kbd">esc</span> {t('palette.close')}
            </span>
            {search.data && <span style={{ marginLeft: 'auto' }}>{t('palette.took', { ms: search.data.tookMs })}</span>}
          </div>
        </div>
      </div>
    </Portal>
  );
}
