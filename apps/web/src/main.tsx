import { MutationCache, QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { StrictMode, useEffect, useRef } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import '@fontsource-variable/fraunces/full.css';
import '@fontsource-variable/geist/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import { AuthGate } from './components/AuthGate';
import { DomainProvider } from './components/domain';
import { Shell } from './components/Shell';
import { ToastProvider } from './components/ui';
import { I18nProvider, useI18n, useT } from './i18n';
import { Dashboard } from './pages/Dashboard';
import { DebugPage } from './pages/DebugPage';
import { Inbox } from './pages/Inbox';
import { Insights } from './pages/Insights';
import { CalendarPage } from './pages/CalendarPage';
import { MapPage } from './pages/MapPage';
import { CasesPage } from './pages/CasesPage';
import { CasePage } from './pages/CasePage';
import { Connections } from './pages/Connections';
import { AdminPage } from './pages/AdminPage';
import { NodePage } from './pages/NodePage';
import { MeetingPage, NewMeetingPage } from './pages/MeetingPage';
import { Review } from './pages/Review';
import { SearchPage } from './pages/SearchPage';
import { TypesPage } from './pages/TypesPage';
import './styles.css';

function NotFound() {
  const t = useT();
  return <div className="page muted">{t('common.notFound')}</div>;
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

// Every finished mutation refreshes what is on screen, so no view ever needs a reload.
const queryClient: QueryClient = new QueryClient({
  defaultOptions: { queries: { staleTime: 2000, retry: 1, refetchOnWindowFocus: true } },
  mutationCache: new MutationCache({ onSettled: () => void queryClient.invalidateQueries({ type: 'active' }) }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nProvider>
    <QueryClientProvider client={queryClient}>
      <LocaleSync />
      <ToastProvider>
        <BrowserRouter>
          <AuthGate>
          <DomainProvider>
          <Shell>
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/inbox" element={<Inbox />} />
              <Route path="/review" element={<Review />} />
              <Route path="/search" element={<SearchPage />} />
              <Route path="/n/:id" element={<NodePage />} />
              <Route path="/debug" element={<DebugPage />} />
              <Route path="/insights" element={<Insights />} />
              <Route path="/calendar" element={<CalendarPage />} />
              <Route path="/map" element={<MapPage />} />
              <Route path="/cases" element={<CasesPage />} />
              <Route path="/case/:id" element={<CasePage />} />
              <Route path="/types" element={<TypesPage />} />
              <Route path="/types/:id" element={<TypesPage />} />
              <Route path="/connections" element={<Connections />} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="/meeting/new" element={<NewMeetingPage />} />
              <Route path="/meeting/:id" element={<MeetingPage />} />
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
