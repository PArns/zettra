import { MutationCache, QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { FeatureGate } from './components/useMe';
import { StrictMode, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { Compass, Search } from 'lucide-react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import { AuthGate } from './components/AuthGate';
import { DomainProvider } from './components/domain';
import { Shell } from './components/Shell';
import { TooltipLayer } from './components/Tooltip';
import { PageHeader, ToastProvider, useToast } from './components/ui';
import { registerServiceWorker } from './lib/pwa';
import { I18nProvider, t as translate, useI18n, useT } from './i18n';
import { Dashboard } from './pages/Dashboard';
import { DebugPage } from './pages/DebugPage';
import { Inbox } from './pages/Inbox';
import { Insights } from './pages/Insights';
import { CalendarPage } from './pages/CalendarPage';
import { BoardPage } from './pages/BoardPage';
import { MapPage } from './pages/MapPage';
import { CasesPage } from './pages/CasesPage';
import { CasePage } from './pages/CasePage';
import { Connections } from './pages/Connections';
import { AdminPage } from './pages/AdminPage';
import { MemoryPage } from './pages/MemoryPage';
import { QuarantinePage } from './pages/QuarantinePage';
import { NodePage } from './pages/NodePage';
import { TagPage } from './pages/TagPage';
import { FolderPage } from './pages/FolderPage';
import { NotesPage } from './pages/NotesPage';
import { MeetingPage, NewMeetingPage } from './pages/MeetingPage';
import { Review } from './pages/Review';
import { SearchPage } from './pages/SearchPage';
import { TypesPage } from './pages/TypesPage';
import './styles.css';

function NotFound() {
  const t = useT();
  return (
    <div className="page">
      <PageHeader icon={Compass} title={t('notFound.title')} lead={t('notFound.lead')} />
      <div className="inline-form">
        <Link to="/" className="btn primary">
          {t('notFound.home')}
        </Link>
        {/* The shell opens the quick search on "/". */}
        <button type="button" className="btn" onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '/' }))}>
          <Search /> {t('notFound.search')}
        </button>
      </div>
    </div>
  );
}

/** Reloads server data when the language changes, so generated text follows the switch. */
function LocaleSync() {
  const { locale } = useI18n();
  const qc = useQueryClient();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    void qc.invalidateQueries();
  }, [locale, qc]);
  return null;
}

/** Registers the service worker; a new release offers "Neue Version – neu laden". */
function AppUpdates() {
  const toast = useToast();
  // Once per page: the global `t` reads the current language when the toast shows.
  useEffect(() => registerServiceWorker((apply) => toast(translate('pwa.updateReady'), { label: translate('pwa.reload'), run: apply })), [toast]);
  return null;
}

// Every finished mutation refreshes what is on screen, so no view ever needs a reload. The board
// refreshes itself once its own burst of moves is over (a refetch mid-burst snaps cards back).
const queryClient: QueryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 2000, retry: 1, refetchOnWindowFocus: true } },
  mutationCache: new MutationCache({
    onSettled: (_d, _e, _v, _c, m) => {
      if (m.options.mutationKey?.[0] !== 'board') void queryClient.invalidateQueries({ type: 'active' });
    },
  }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
    <QueryClientProvider client={queryClient}>
      <LocaleSync />
      <ToastProvider>
        <AppUpdates />
        <TooltipLayer />
        <BrowserRouter>
          <AuthGate>
          <DomainProvider>
          <Shell>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/inbox" element={<Inbox />} />
              <Route path="/notes" element={<NotesPage />} />
              <Route path="/review" element={<Review />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/n/:id" element={<NodePage />} />
              <Route path="/tag/:id" element={<TagPage />} />
              <Route path="/ordner/*" element={<FolderPage />} />
              <Route path="/debug" element={<DebugPage />} />
              <Route path="/insights" element={<Insights />} />
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/board" element={<BoardPage />} />
              <Route path="/map" element={<FeatureGate feature="map"><MapPage /></FeatureGate>} />
              <Route path="/cases" element={<FeatureGate feature="cases"><CasesPage /></FeatureGate>} />
              <Route path="/case/:id" element={<FeatureGate feature="cases"><CasePage /></FeatureGate>} />
              <Route path="/types" element={<TypesPage />} />
              <Route path="/types/:id" element={<TypesPage />} />
              <Route path="/connections" element={<FeatureGate feature="connectors"><Connections /></FeatureGate>} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="/meeting/new" element={<FeatureGate feature="meetings"><NewMeetingPage /></FeatureGate>} />
              <Route path="/meeting/:id" element={<FeatureGate feature="meetings"><MeetingPage /></FeatureGate>} />
              <Route path="/quarantine" element={<QuarantinePage />} />
              <Route path="/memory" element={<FeatureGate feature="memory"><MemoryPage /></FeatureGate>} />
              <Route path="*" element={<NotFound />} />
            </Routes>
          </Shell>
          </DomainProvider>
          </AuthGate>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
    </I18nProvider>
  </StrictMode>,
);
