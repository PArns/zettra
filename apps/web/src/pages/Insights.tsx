import { useQuery } from '@tanstack/react-query';
import { TrendingUp } from 'lucide-react';
import { api, type QualityRow } from '../api';
import { EDGE_LABELS, FIELD_LABELS } from '../lib/format';

function Table({ rows, label }: { rows: QualityRow[]; label: (task: string) => string }) {
  if (rows.length === 0) return <div className="empty">Noch keine Daten.</div>;
  return (
    <table className="grid">
      <thead>
        <tr>
          <th>Aufgabe</th>
          <th>Quelle</th>
          <th>Präzision</th>
          <th>✓ bestätigt</th>
          <th>✎ korrigiert</th>
          <th>✗ abgelehnt</th>
          <th>offen</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.task}-${r.origin}`}>
            <td>{label(r.task)}</td>
            <td className="muted">{r.origin}</td>
            <td>
              {r.precision === null ? (
                <span className="faint">—</span>
              ) : (
                <span className="precision">
                  <span className="bar" style={{ width: 80, display: 'inline-flex', verticalAlign: 'middle', marginRight: 8 }}>
                    <span style={{ width: `${r.precision * 100}%`, background: r.precision >= 0.9 ? '#22c55e' : r.precision >= 0.7 ? '#f59e0b' : '#ef4444' }} />
                  </span>
                  {Math.round(r.precision * 100)} %
                </span>
              )}
            </td>
            <td>{r.confirmed}</td>
            <td>{r.corrected}</td>
            <td>{r.rejected}</td>
            <td className="faint">{r.unreviewed}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** Learning curve (design doc §18 #5): how often Jarvis was right — per task, origin and agent. */
export function Insights() {
  const q = useQuery({ queryKey: ['quality'], queryFn: api.quality, refetchInterval: 10_000 });
  const max = Math.max(1, ...(q.data?.weekly ?? []).map((w) => w.correct + w.wrong));
  return (
    <div className="page wide">
      <div className="page-icon">
        <TrendingUp />
      </div>
      <h1 className="page-title">Lernkurve</h1>
      <p className="muted">Jede Bestätigung und Korrektur fließt hier ein. Präzision = bestätigt ÷ (bestätigt + korrigiert + abgelehnt).</p>
      {q.data && (
        <>
          <h2>Feedback pro Woche</h2>
          <div className="weekly">
            {q.data.weekly.map((w) => (
              <div key={w.week} className="week" title={`${w.week}: ${w.correct} richtig, ${w.wrong} falsch`}>
                <div className="stack" style={{ height: 120 }}>
                  <span style={{ height: `${(w.wrong / max) * 100}%`, background: '#ef4444' }} />
                  <span style={{ height: `${(w.correct / max) * 100}%`, background: '#22c55e' }} />
                </div>
                <div className="faint" style={{ fontSize: 11 }}>{w.week.slice(5)}</div>
              </div>
            ))}
            {q.data.weekly.length === 0 && <div className="empty">Noch kein Feedback – bestätige oder korrigiere ein paar Vorschläge.</div>}
          </div>
          <h2>Verknüpfungen & Tags</h2>
          <Table rows={q.data.links} label={(t) => EDGE_LABELS[t]?.[0] ?? t} />
          <h2>Erkannte Felder</h2>
          <Table rows={q.data.fields} label={(t) => FIELD_LABELS[t] ?? t} />
          <h2>Agenten (MCP)</h2>
          <p className="muted" style={{ marginTop: 0 }}>Vertrauen verdient sich: Agenten-Vorschläge landen in derselben Prüf-Queue.</p>
          <Table rows={q.data.agents} label={(t) => t} />
        </>
      )}
    </div>
  );
}
