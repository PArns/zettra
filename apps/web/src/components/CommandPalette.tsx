import { useQuery } from '@tanstack/react-query';
import { ArrowRight, Search } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { TYPE_LABELS } from '../lib/format';
import { useDomain } from './domain';
import { Highlighted, NodeIcon } from './ui';

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

type Item = { key: string; id: string; type: string; title: string; snippet?: string | null; group: string };

/** ⌘K — typeahead over titles plus full hybrid search, fully keyboard-driven. */
export function CommandPalette({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const dq = useDebounced(q.trim(), 120);
  const { domain } = useDomain();

  const suggest = useQuery({ queryKey: ['suggest', dq], queryFn: () => api.suggest(dq), enabled: dq.length > 0 });
  const search = useQuery({ queryKey: ['search', dq, domain], queryFn: () => api.search(dq, undefined, domain), enabled: dq.length > 1 });

  const items = useMemo<Item[]>(() => {
    const seen = new Set<string>();
    const out: Item[] = [];
    for (const s of suggest.data ?? []) {
      seen.add(s.id);
      out.push({ key: `s${s.id}`, id: s.id, type: s.type, title: s.title, group: 'Treffer im Titel' });
    }
    for (const h of search.data?.hits ?? []) {
      if (seen.has(h.node.id)) continue;
      out.push({ key: `h${h.node.id}`, id: h.node.id, type: h.node.type, title: h.node.title ?? 'Ohne Titel', snippet: h.snippet, group: 'Im Inhalt' });
    }
    return out.slice(0, 20);
  }, [suggest.data, search.data]);

  useEffect(() => input.current?.focus(), []);
  useEffect(() => setSel(0), [dq]);

  const go = (item?: Item) => {
    if (item) navigate(`/n/${item.id}`);
    else if (q.trim()) navigate(`/search?q=${encodeURIComponent(q.trim())}`);
    onClose();
  };

  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') onClose();
    else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setSel((s) => Math.min(s + 1, items.length));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setSel((s) => Math.max(s - 1, 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      go(items[sel]);
    }
  };

  let lastGroup = '';
  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <div className="palette" onMouseDown={(e) => e.stopPropagation()} onKeyDown={onKey}>
        <div className="palette-input">
          <Search />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Suchen oder Jarvis fragen …" />
        </div>
        <div className="palette-list">
          {items.map((item, i) => {
            const header = item.group !== lastGroup ? <div className="palette-group">{item.group}</div> : null;
            lastGroup = item.group;
            return (
              <div key={item.key}>
                {header}
                <div className={`row ${i === sel ? 'selected' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => go(item)}>
                  <NodeIcon type={item.type} />
                  <div className="row-title">
                    {item.title}
                    {item.snippet && (
                      <div className="faint" style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                        <Highlighted text={item.snippet} />
                      </div>
                    )}
                  </div>
                  <span className="row-meta">{TYPE_LABELS[item.type] ?? item.type}</span>
                </div>
              </div>
            );
          })}
          {q.trim() && (
            <div className={`row ${sel === items.length ? 'selected' : ''}`} onMouseEnter={() => setSel(items.length)} onClick={() => go()}>
              <ArrowRight />
              <div className="row-title">
                Alle Ergebnisse für „{q.trim()}“
              </div>
            </div>
          )}
          {!q.trim() && <div className="empty">Titel, Inhalte, Personen, Themen – alles durchsuchbar.</div>}
        </div>
        <div className="palette-foot">
          <span>↑↓ wählen</span>
          <span>↵ öffnen</span>
          <span>esc schließen</span>
          {search.data && <span style={{ marginLeft: 'auto' }}>{search.data.tookMs} ms</span>}
        </div>
      </div>
    </div>
  );
}
