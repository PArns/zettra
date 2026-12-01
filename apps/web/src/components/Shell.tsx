import { useQuery } from '@tanstack/react-query';
import { Activity, Folder, Inbox, LayoutDashboard, ListChecks, Search } from 'lucide-react';
import { useEffect, useState, type ReactNode } from 'react';
import { NavLink, useNavigate } from 'react-router-dom';
import { api } from '../api';
import { CommandPalette } from './CommandPalette';
import { useUpload } from './useUpload';

export function Shell({ children }: { children: ReactNode }) {
  const [palette, setPalette] = useState(false);
  const [dragging, setDragging] = useState(false);
  const upload = useUpload();
  const navigate = useNavigate();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 5000 });
  const topics = useQuery({ queryKey: ['topics'], queryFn: api.topics, refetchInterval: 15000 });

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPalette((p) => !p);
      }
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
  const rootTopics = (topics.data ?? []).filter((t) => !t.parent_id && t.count > 0);
  const emptyTopics = (topics.data ?? []).filter((t) => !t.parent_id && t.count === 0);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="workspace" onClick={() => navigate('/')} style={{ cursor: 'pointer' }}>
          <span className="orb-mini" />
          Zettra
        </div>
        <button className="nav-item" onClick={() => setPalette(true)}>
          <Search /> Suchen <span className="kbd">⌘K</span>
        </button>
        <NavLink to="/" end className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
          <LayoutDashboard /> Jarvis
        </NavLink>
        <NavLink to="/inbox" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
          <Inbox /> Briefkasten {ingesting > 0 && <span className="count">{ingesting} …</span>}
        </NavLink>
        <NavLink to="/review" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
          <ListChecks /> Prüfen {dash.data?.reviewPending ? <span className="badge">{dash.data.reviewPending}</span> : null}
        </NavLink>

        <div className="nav-section">Themen</div>
        {rootTopics.map((t) => (
          <NavLink key={t.id} to={`/n/${t.id}`} className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
            <Folder /> {t.title} <span className="count">{t.count}</span>
          </NavLink>
        ))}
        {rootTopics.length === 0 && <div className="nav-item faint" style={{ cursor: 'default' }}>Noch leer</div>}
        {emptyTopics.length > 0 && rootTopics.length > 0 && (
          <div className="nav-item faint" style={{ cursor: 'default', fontSize: 12 }}>
            + {emptyTopics.length} weitere ohne Dokumente
          </div>
        )}

        <div className="nav-section">Debug</div>
        <NavLink to="/debug" className={({ isActive }) => `nav-item ${isActive ? 'active' : ''}`}>
          <Activity /> Pipeline & Modelle
        </NavLink>
      </aside>
      <main className="main">{children}</main>
      {palette && <CommandPalette onClose={() => setPalette(false)} />}
      {dragging && (
        <div className="drop-overlay">
          <div>Loslassen – ab in den Briefkasten</div>
        </div>
      )}
    </div>
  );
}
