import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router-dom';
import { DomainProvider } from './components/domain';
import { Shell } from './components/Shell';
import { ToastProvider } from './components/ui';
import { Dashboard } from './pages/Dashboard';
import { DebugPage } from './pages/DebugPage';
import { Inbox } from './pages/Inbox';
import { Insights } from './pages/Insights';
import { Connections } from './pages/Connections';
import { AdminPage } from './pages/AdminPage';
import { NodePage } from './pages/NodePage';
import { Review } from './pages/Review';
import { SearchPage } from './pages/SearchPage';
import './styles.css';

const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 2000, retry: 1 } } });

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <BrowserRouter>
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
              <Route path="/connections" element={<Connections />} />
              <Route path="/admin" element={<AdminPage />} />
              <Route path="*" element={<div className="page muted">Seite nicht gefunden.</div>} />
            </Routes>
          </Shell>
          </DomainProvider>
        </BrowserRouter>
      </ToastProvider>
    </QueryClientProvider>
  </StrictMode>,
);
