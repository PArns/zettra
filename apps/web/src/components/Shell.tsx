import { useQuery } from '@tanstack/react-query';
import {
  Activity,
  Folder,
  Globe,
  Inbox,
  LayoutDashboard,
  ListChecks,
  Menu,
  Plug,
  Search,
  Settings2,
  ShieldCheck,
  TrendingUp,
  X,
  type LucideIcon,
} from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import { api } from '../api';
import { useT, type MessageKey } from '../i18n';
import { CommandPalette } from './CommandPalette';
import { domainColor, useDomain } from './domain';
import { Onboarding } from './Onboarding';
import { Brand, LanguageSwitch } from './ui';
import { useUpload } from './useUpload';

/** Where a route sits in the navigation: its group, its title and its icon, for the topbar. */
const PLACES: Array<{ match: (path: string) => boolean; group: MessageKey; title: MessageKey; icon: LucideIcon }> = [
  { match: (p) => p === '/', group: 'nav.workspace', title: 'nav.jarvis', icon: LayoutDashboard },
  { match: (p) => p.startsWith('/inbox'), group: 'nav.workspace', title: 'nav.inbox', icon: Inbox },
  { match: (p) => p.startsWith('/review'), group: 'nav.workspace', title: 'nav.review', icon: ListChecks },
  { match: (p) => p.startsWith('/search'), group: 'nav.workspace', title: 'nav.search', icon: Search },
  { match: (p) => p.startsWith('/insights'), group: 'nav.sectionJarvis', title: 'nav.insights', icon: TrendingUp },
  { match: (p) => p.startsWith('/connections'), group: 'nav.sectionJarvis', title: 'nav.connections', icon: Plug },
  { match: (p) => p.startsWith('/debug'), group: 'nav.sectionDebug', title: 'nav.debug', icon: Activity },
  { match: (p) => p.startsWith('/admin'), group: 'nav.sectionDebug', title: 'nav.admin', icon: ShieldCheck },
];

const navClass = ({ isActive }: { isActive: boolean }) => `nav-item ${isActive ? 'active' : ''}`;

/**
 * The frame every page sits in, after park.fan's admin shell: a sidebar (brand, domain switch,
 * grouped navigation with counts, language at its foot), and the page on an inset surface under a
 * slim sticky topbar that names the page's place. Below 860 px the sidebar is a drawer.
 */
export function Shell({ children }: { children: ReactNode }) {
  const t = useT();
  const [palette, setPalette] = useState(false);
  const [drawer, setDrawer] = useState(false);
  const { domain, setDomain, domains } = useDomain();
  const onboarding = useQuery({ queryKey: ['onboarding'], queryFn: api.onboarding });
  const [showOnboarding, setShowOnboarding] = useState(false);
  useEffect(() => {
    if (onboarding.data && !onboarding.data.domainsDone) setShowOnboarding(true);
  }, [onboarding.data]);
  const [dragging, setDragging] = useState(false);
  const upload = useUpload();
  const location = useLocation();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 5000 });
  const topics = useQuery({ queryKey: ['topics'], queryFn: api.topics, refetchInterval: 15000 });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
      if (e.key === 'Escape') setDrawer(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Drop files anywhere → Briefkasten.
  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes('Files') ?? false;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setDragging(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setDragging(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) upload.mutate(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
    };
  }, [upload]);

  const ingesting = dash.data?.status.ingesting ?? 0;
  const reviewPending = dash.data?.reviewPending ?? 0;
  const rootTopics = (topics.data ?? []).filter((tp) => !tp.parent_id && tp.count > 0);
  const emptyTopics = (topics.data ?? []).filter((tp) => !tp.parent_id && tp.count === 0);

  // The topbar's place: a known route, a topic from the sidebar, or a node opened from the inbox.
  const path = location.pathname;
  const place = PLACES.find((p) => p.match(path));
  const topic = path.startsWith('/n/') ? (topics.data ?? []).find((tp) => `/n/${tp.id}` === path) : undefined;
  const PlaceIcon = place?.icon ?? (topic ? Folder : Inbox);
  const placeGroup = place ? t(place.group) : topic ? t('nav.topics') : t('nav.inbox');
  const placeTitle = place ? t(place.title) : topic ? topic.title : t('common.document');
  const isJarvis = path === '/';
  const closeDrawer = () => setDrawer(false);

  return (
    <div className="shell">
      {drawer && <button type="button" className="sb-backdrop" aria-label={t('nav.closeMenu')} onClick={closeDrawer} />}
      <aside className={`sidebar ${drawer ? 'open' : ''}`} aria-label="Zettra">
        <div className="sb-head">
          <Link to="/" onClick={closeDrawer} className="brand-link">
            <Brand />
          </Link>
          <button type="button" className="icon-btn" title={`${t('nav.search')} (⌘K)`} aria-label={t('nav.search')} onClick={() => { closeDrawer(); setPalette(true); }}>
            <Search />
          </button>
          <button type="button" className="icon-btn sb-close" aria-label={t('nav.closeMenu')} onClick={closeDrawer}>
            <X />
          </button>
        </div>

        <nav className="sb-scroll">
          <div className="sb-group">
            <div className="sb-heading">{t('nav.domains')}</div>
            <div className="domain-switch">
              <button className={domain === 'all' ? 'on all' : ''} onClick={() => setDomain('all')}>
                {t('nav.allDomains')}
              </button>
              {domains.map((d) => (
                <button
                  key={d.key}
                  className={domain === d.key ? 'on' : ''}
                  onClick={() => setDomain(d.key)}
                  style={domain === d.key ? { background: domainColor(d.key) } : undefined}
                  title={t('nav.domainEntries', { count: d.count })}
                >
                  {domain !== d.key && <span className="dot" style={{ background: domainColor(d.key) }} />}
                  {d.title}
                </button>
              ))}
            </div>
          </div>

          <div className="sb-group">
            <NavLink to="/" end className={navClass} onClick={closeDrawer}>
              <LayoutDashboard /> <span className="label">{t('nav.jarvis')}</span>
            </NavLink>
            <NavLink to="/inbox" className={navClass} onClick={closeDrawer}>
              <Inbox /> <span className="label">{t('nav.inbox')}</span>
              {ingesting > 0 && (
                <span className="count info" title={t('nav.ingesting', { count: ingesting })}>
                  {ingesting}
                </span>
              )}
            </NavLink>
            <NavLink to="/review" className={navClass} onClick={closeDrawer}>
              <ListChecks /> <span className="label">{t('nav.review')}</span>
              {reviewPending > 0 && (
                <span className="count warn" title={t('nav.reviewPending', { count: reviewPending })}>
                  {reviewPending > 999 ? '999+' : reviewPending}
                </span>
              )}
            </NavLink>
          </div>

          <div className="sb-group">
            <div className="sb-heading">{t('nav.topics')}</div>
            {rootTopics.map((tp) => (
              <NavLink key={tp.id} to={`/n/${tp.id}`} className={navClass} onClick={closeDrawer}>
                <Folder /> <span className="label">{tp.title}</span> <span className="count">{tp.count}</span>
              </NavLink>
            ))}
            {rootTopics.length === 0 && <div className="nav-item static">{t('nav.topicsEmpty')}</div>}
            {emptyTopics.length > 0 && rootTopics.length > 0 && <div className="nav-item static">{t('nav.moreTopics', { count: emptyTopics.length })}</div>}
          </div>

          <div className="sb-group">
            <div className="sb-heading">{t('nav.sectionJarvis')}</div>
            <NavLink to="/insights" className={navClass} onClick={closeDrawer}>
              <TrendingUp /> <span className="label">{t('nav.insights')}</span>
            </NavLink>
            <NavLink to="/connections" className={navClass} onClick={closeDrawer}>
              <Plug /> <span className="label">{t('nav.connections')}</span>
            </NavLink>
            <button className="nav-item" onClick={() => { closeDrawer(); setShowOnboarding(true); }}>
              <Settings2 /> <span className="label">{t('nav.domainsSetup')}</span>
            </button>
          </div>

          <div className="sb-group">
            <div className="sb-heading">{t('nav.sectionDebug')}</div>
            <NavLink to="/debug" className={navClass} onClick={closeDrawer}>
              <Activity /> <span className="label">{t('nav.debug')}</span>
            </NavLink>
            <NavLink to="/admin" className={navClass} onClick={closeDrawer}>
              <ShieldCheck /> <span className="label">{t('nav.admin')}</span>
            </NavLink>
          </div>
        </nav>

        <div className="sb-foot">
          <span className="sb-foot-label">
            <Globe /> {t('common.language')}
          </span>
          <LanguageSwitch />
        </div>
      </aside>

      <div className="frame">
        <div className={`surface ${isJarvis ? 'is-jarvis' : ''}`}>
          <header className="topbar">
            <button type="button" className="icon-btn lg menu-btn" aria-label={t('nav.openMenu')} aria-expanded={drawer} onClick={() => setDrawer(true)}>
              <Menu />
            </button>
            <Link to="/" className="mobile-brand" aria-label="Zettra">
              <Brand />
            </Link>
            <div className="topbar-place">
              <PlaceIcon aria-hidden="true" />
              <span className="group">
                {placeGroup}
                <span className="sep">/</span>
              </span>
              <span className="here">{placeTitle}</span>
            </div>
            <button type="button" className="topbar-search" onClick={() => setPalette(true)} aria-label={t('nav.search')}>
              <Search />
              <span className="label">{t('nav.search')}</span>
              <span className="kbd">⌘K</span>
            </button>
          </header>
          <main className="main">{children}</main>
        </div>
      </div>

      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      {showOnboarding && (
        <Onboarding
          onDone={() => {
            setShowOnboarding(false);
            void onboarding.refetch();
          }}
        />
      )}
      {dragging && (
        <div className="drop-overlay">
          <div>{t('nav.dropRelease')}</div>
        </div>
      )}
    </div>
  );
}
