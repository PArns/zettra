import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  ChevronDown,
  Layers,
  Brain,
  Briefcase,
  Hash,
  CalendarDays,
  Folder,
  Globe,
  Inbox,
  ListChecks,
  Menu,
  Network,
  Plug,
  Search,
  Settings2,
  ShieldCheck,
  Sparkles,
  TrendingUp,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { api, type Domain, type Topic } from '../api';
import { useT } from '../i18n';
import { setDragMode, useDragState, useDropTarget } from '../lib/dnd';
import { recordPath } from '../lib/trail';
import { CommandPalette } from './CommandPalette';
import { domainColor, useDomain } from './domain';
import { useDropActions } from './drop';
import { Fab } from './Fab';
import { Onboarding } from './Onboarding';
import { SetupAssistantHost } from './onboarding/SetupAssistant';
import { Ambient, Brand, LanguageSwitch } from './ui';
import { AccountRow } from './AuthGate';
import { useUpload } from './useUpload';

/** Topics shown before "Alle anzeigen", so Zia's section and the settings stay reachable. */
const TOPIC_CAP = 5;
const navClass = ({ isActive }: { isActive: boolean }) => `nav-item ${isActive ? 'active' : ''}`;
/** Entries that the phone tab bar already shows; the drawer leaves them out. */
const tabNavClass = (a: { isActive: boolean }) => `${navClass(a)} in-tabbar`;

/**
 * The frame: a floating glass sidebar (brand, command bar, domain tabs, navigation, language) next
 * to a full-bleed page. Below 860 px the sidebar is a drawer, with a slim top bar and a bottom tab
 * bar. It also owns the global file drop (into the inbox) and the hint pill that names what a drop
 * will do.
 */
export function Shell({ children }: { children: ReactNode }) {
  const t = useT();
  const [palette, setPalette] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const { domain, setDomain, domains } = useDomain();
  const onboarding = useQuery({ queryKey: ['onboarding'], queryFn: api.onboarding });
  const auth = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  // The domain onboarding opens from the settings; on first sign-in the setup assistant covers it.
  const [showOnboarding, setShowOnboarding] = useState(false);
  const upload = useUpload();
  const location = useLocation();
  const drag = useDragState();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 5000 });
  const topics = useQuery({ queryKey: ['topics'], queryFn: api.topics, refetchInterval: 15000 });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
      if (e.key === 'Escape') setDrawer(false);
      // "/" opens the quick search unless the user is typing or a dialog is open.
      if (e.key === '/' && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const el = e.target as HTMLElement | null;
        const typing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
        if (typing || document.querySelector('[role="dialog"]')) return;
        e.preventDefault();
        setPalette(true);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => setDrawer(false), [location.pathname]);
  useEffect(() => recordPath(location.pathname + location.search), [location.pathname, location.search]);
  // A short fade-and-rise of the content column when the section changes (transform and opacity
  // only). Moving inside a section (/types/a → /types/b) keeps the page still: no jump.
  const mainRef = useRef<HTMLElement>(null);
  const section = location.pathname.split('/')[1];
  useEffect(() => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    mainRef.current?.animate?.([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
  }, [section]);

  // Files dropped anywhere that no target claims → Briefkasten.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragMode('files');
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragMode(null);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      depth = 0;
      setDragMode(null);
      if (!hasFiles(e)) return;
      e.preventDefault();
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) upload.mutate(files);
    };
    const end = () => {
      depth = 0;
      setDragMode(null);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('dragend', end);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('dragend', end);
    };
  }, [upload]);

  const ingesting = dash.data?.status.ingesting ?? 0;
  const reviewPending = dash.data?.reviewPending ?? 0;
  const rootTopics = (topics.data ?? []).filter((tp) => !tp.parent_id && tp.count > 0);
  // While topics load, hold as many rows as last time, so the navigation below does not drop.
  const topicSlots = readNumber('zettra.topicRows', 5);
  useEffect(() => {
    if (topics.data) writeNumber('zettra.topicRows', rootTopics.length);
  }, [topics.data, rootTopics.length]);
  const emptyTopics = (topics.data ?? []).filter((tp) => !tp.parent_id && tp.count === 0);
  const [allTopics, setAllTopics] = useState(false);
  const shownTopics = allTopics ? rootTopics : rootTopics.slice(0, TOPIC_CAP);
  // Keep the current page's entry visible in the nav (scrollTop only, so the window never scrolls).
  const navRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const nav = navRef.current;
    const on = nav?.querySelector<HTMLElement>('.nav-item.active');
    if (!nav || !on) return;
    const top = on.getBoundingClientRect().top - nav.getBoundingClientRect().top + nav.scrollTop;
    if (top < nav.scrollTop) nav.scrollTop = top - 8;
    else if (top + on.offsetHeight > nav.scrollTop + nav.clientHeight) nav.scrollTop = top + on.offsetHeight - nav.clientHeight + 8;
  }, [location.pathname, topics.isPending]);
  const isZia = location.pathname === '/';
  const isOperator = !auth.data?.authEnabled || !!auth.data?.user?.superadmin || new URLSearchParams(location.search).has('debug');
  const settingsActive = ['/connections', '/debug', '/admin'].includes(location.pathname);
  const [settingsOpen, setSettingsOpen] = useState(settingsActive);
  useEffect(() => {
    if (settingsActive) setSettingsOpen(true);
  }, [settingsActive]);

  const bannerText =
    drag.hint ?? (drag.mode === 'files' ? t('dnd.filesInbox') : drag.mode === 'task' ? t('dnd.taskIdle') : drag.mode === 'member' ? t('cases.drop.memberIdle') : drag.mode === 'node' ? t('dnd.nodeIdle') : null);

  return (
    <div className={`app ${isZia ? 'is-zia' : ''}`}>
      <a className="skip-link" href="#main" onClick={(e) => { e.preventDefault(); document.getElementById('main')?.focus(); }}>
        {t('nav.skip')}
      </a>
      <Ambient />
      {drawer && <button type="button" className="sb-backdrop" aria-label={t('nav.closeMenu')} onClick={() => setDrawer(false)} />}
      <aside className={`sidebar ${drawer ? 'open' : ''}`} aria-label="Zettra">
        <div className="sb-brand">
          <Link to="/" className="brand-link">
            <Brand />
          </Link>
          <button type="button" className="icon-btn sb-close" aria-label={t('nav.closeMenu')} onClick={() => setDrawer(false)}>
            <X />
          </button>
        </div>
        <button type="button" className="cmd" onClick={() => { setDrawer(false); setPalette(true); }}>
          <Search />
          <span>{t('nav.searchOrAsk')}</span>
          <kbd className="kbd">/</kbd>
        </button>

        <div className="sb-domains">
          <div className="sb-label">{t('nav.domains')}</div>
          <div className="domain-switch">
            <button className={domain === 'all' ? 'on all' : ''} onClick={() => setDomain('all')}>
              {t('nav.allDomains')}
            </button>
            {domains.map((d) => (
              <DomainChip key={d.key} d={d} on={domain === d.key} onPick={() => setDomain(d.key)} />
            ))}
          </div>
        </div>

        <nav className="sb-nav" ref={navRef}>
          <div className="sb-group">
            <NavLink to="/" end className={tabNavClass}>
              <Sparkles /> <span className="label">{t('nav.zia')}</span>
            </NavLink>
            <InboxLink ingesting={ingesting} />
            <NavLink to="/review" className={tabNavClass}>
              <ListChecks /> <span className="label">{t('nav.review')}</span>
              {reviewPending > 0 && (
                <span className="count warn" title={t('nav.reviewPending', { count: reviewPending })}>
                  {reviewPending > 999 ? '999+' : reviewPending}
                </span>
              )}
            </NavLink>
            <NavLink to="/calendar" className={tabNavClass}>
              <CalendarDays /> <span className="label">{t('nav.calendar')}</span>
            </NavLink>
            <NavLink to="/cases" className={navClass}>
              <Briefcase /> <span className="label">{t('nav.cases')}</span>
            </NavLink>
            <NavLink to="/types" className={navClass}>
              <Hash /> <span className="label">{t('nav.types')}</span>
            </NavLink>
            <NavLink to="/map" className={navClass}>
              <Network /> <span className="label">{t('nav.map')}</span>
            </NavLink>
          </div>

          <div className="sb-group">
            <div className="sb-label">{t('nav.topics')}</div>
            {topics.isPending && Array.from({ length: Math.min(topicSlots, TOPIC_CAP) }, (_, i) => <span key={i} className="skeleton nav-skeleton" />)}
            {shownTopics.map((tp) => (
              <TopicLink key={tp.id} tp={tp} />
            ))}
            {rootTopics.length > TOPIC_CAP && (
              <button type="button" className="nav-item nav-more" aria-expanded={allTopics} onClick={() => setAllTopics((a) => !a)}>
                {allTopics ? t('nav.topicsFewer') : t('nav.topicsAll', { count: rootTopics.length })}
              </button>
            )}
            {rootTopics.length === 0 && <div className="nav-item static">{t('nav.topicsEmpty')}</div>}
            {emptyTopics.length > 0 && rootTopics.length > 0 && <div className="nav-item static">{t('nav.moreTopics', { count: emptyTopics.length })}</div>}
          </div>

          <div className="sb-group">
            <div className="sb-label">{t('nav.sectionZia')}</div>
            <NavLink to="/memory" className={navClass}>
              <Brain /> <span className="label">{t('nav.memory')}</span>
            </NavLink>
            <NavLink to="/insights" className={navClass}>
              <TrendingUp /> <span className="label">{t('nav.insights')}</span>
            </NavLink>
            {/* Everything you set up once lives under one entry. */}
            <button type="button" className={`nav-item ${settingsActive ? 'active' : ''}`} aria-expanded={settingsOpen} onClick={() => setSettingsOpen((o) => !o)}>
              <Settings2 /> <span className="label">{t('nav.settings')}</span>
              <ChevronDown className="chev" />
            </button>
            {settingsOpen && (
              <div className="nav-sub">
                <NavLink to="/connections" className={navClass}>
                  <Plug /> <span className="label">{t('nav.connections')}</span>
                </NavLink>
                <button type="button" className="nav-item" onClick={() => { setDrawer(false); setShowOnboarding(true); }}>
                  <Layers /> <span className="label">{t('nav.domainsSetup')}</span>
                </button>
                {/* Pipeline and Super-Admin are for operators (everyone when login is off), or with ?debug. */}
                {isOperator && (
                  <NavLink to="/debug" className={navClass}>
                    <Activity /> <span className="label">{t('nav.debug')}</span>
                  </NavLink>
                )}
                {isOperator && (
                  <NavLink to="/admin" className={navClass}>
                    <ShieldCheck /> <span className="label">{t('nav.admin')}</span>
                  </NavLink>
                )}
              </div>
            )}
          </div>
        </nav>

        <AccountRow />
        {/* Signed in, the language lives in the account dialog; without login it stays here. */}
        {!auth.data?.user && (
          <div className="sb-foot">
            <span className="sb-foot-label">
              <Globe /> {t('common.language')}
            </span>
            <LanguageSwitch />
          </div>
        )}
      </aside>

      <header className="mobile-top">
        <Link to="/" aria-label="Zettra">
          <Brand />
        </Link>
        <button type="button" className="icon-btn lg" aria-label={t('nav.search')} title={`${t('nav.search')} (/)`} onClick={() => setPalette(true)}>
          <Search />
        </button>
      </header>

      <main className="main" id="main" tabIndex={-1} ref={mainRef}>
        {children}
      </main>
      <Fab />

      <nav className="tabbar" aria-label={t('nav.workspace')}>
        <TabLink to="/" icon={Sparkles} label={t('nav.zia')} end />
        <TabLink to="/inbox" icon={Inbox} label={t('nav.inbox')} />
        <span className="tab-spacer" aria-hidden="true" />
        <TabLink to="/calendar" icon={CalendarDays} label={t('nav.calendar')} />
        <TabLink to="/review" icon={ListChecks} label={t('nav.review')} badge={reviewPending} />
        <button type="button" className="tab-item" aria-expanded={drawer} onClick={() => setDrawer(true)}>
          <Menu />
          <span>{t('nav.more')}</span>
        </button>
      </nav>

      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      <SetupAssistantHost />
      {showOnboarding && (
        <Onboarding
          onDone={() => {
            setShowOnboarding(false);
            void onboarding.refetch();
          }}
        />
      )}
      {bannerText && (
        <div className={`drag-banner ${drag.hint ? 'armed' : ''}`} role="status">
          {bannerText}
        </div>
      )}
    </div>
  );
}

function TabLink({ to, icon: Icon, label, end, badge }: { to: string; icon: LucideIcon; label: string; end?: boolean; badge?: number }) {
  return (
    <NavLink to={to} end={end} className={({ isActive }) => `tab-item ${isActive ? 'active' : ''}`}>
      <Icon />
      <span>{label}</span>
      {badge ? <b className="tab-badge">{badge > 99 ? '99+' : badge}</b> : null}
    </NavLink>
  );
}

/** A domain tab in the sidebar: picks the filter, and takes files or nodes into that domain. */
function DomainChip({ d, on, onPick }: { d: Domain; on: boolean; onPick: () => void }) {
  const t = useT();
  const actions = useDropActions();
  const drop = useDropTarget(actions.ontoDomain(d.key, d.title));
  return (
    <button
      className={`${on ? 'on' : ''} drop-target ${drop.over ? 'drop-over' : ''}`}
      onClick={onPick}
      style={on ? { background: domainColor(d.key) } : undefined}
      title={t('nav.domainEntries', { count: d.count })}
      data-domain={d.key}
      {...drop.props}
    >
      {!on && <span className="dot" style={{ background: domainColor(d.key) }} />}
      {d.title}
    </button>
  );
}

/** The inbox entry: files dropped on it go to the Briefkasten, as anywhere else. */
function InboxLink({ ingesting }: { ingesting: number }) {
  const t = useT();
  const actions = useDropActions();
  const drop = useDropTarget({
    files: { label: t('dnd.uploadInbox'), run: (files) => actions.upload(files, {}, t('dnd.uploadInbox')) },
  });
  return (
    <NavLink to="/inbox" className={({ isActive }) => `nav-item in-tabbar drop-target ${isActive ? 'active' : ''} ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      <Inbox /> <span className="label">{t('nav.inbox')}</span>
      {ingesting > 0 && (
        <span className="count info" title={t('nav.ingesting', { count: ingesting })}>
          {ingesting}
        </span>
      )}
    </NavLink>
  );
}

/** A topic in the sidebar: opens it, and files or nodes dropped on it join the topic. */
function TopicLink({ tp }: { tp: Topic }) {
  const actions = useDropActions();
  const drop = useDropTarget(actions.ontoNode({ id: tp.id, type: 'topic', title: tp.title }));
  return (
    <NavLink to={`/n/${tp.id}`} className={({ isActive }) => `nav-item drop-target ${isActive ? 'active' : ''} ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      <Folder /> <span className="label">{tp.title}</span> <span className="count">{tp.count}</span>
    </NavLink>
  );
}

function readNumber(key: string, fallback: number): number {
  try {
    const n = Number(localStorage.getItem(key));
    return Number.isFinite(n) && n > 0 ? Math.min(n, 20) : fallback;
  } catch {
    return fallback;
  }
}

function writeNumber(key: string, n: number) {
  try {
    localStorage.setItem(key, String(n));
  } catch {
    /* private mode */
  }
}
