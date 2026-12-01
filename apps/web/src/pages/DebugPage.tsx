import { useQuery } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { relativeTime } from '../lib/format';

export function DebugPage() {
  const [tab, setTab] = useState<'jobs' | 'models'>('jobs');
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: api.jobs, refetchInterval: 2000, enabled: tab === 'jobs' });
  const runs = useQuery({ queryKey: ['runs'], queryFn: api.modelRuns, refetchInterval: 5000, enabled: tab === 'models' });
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard });

  return (
    <div className="page wide">
      <div className="page-icon">
        <Activity />
      </div>
      <h1 className="page-title">Pipeline & Modelle</h1>
      {dash.data && (
        <p className="muted">
          {Object.entries(dash.data.models)
            .map(([role, m]) => `${role}: ${m.configured ? m.model : '—'}`)
            .join(' · ')}
        </p>
      )}
      <div className="tabs">
        <button className={`tab ${tab === 'jobs' ? 'active' : ''}`} onClick={() => setTab('jobs')}>
          Jobs
        </button>
        <button className={`tab ${tab === 'models' ? 'active' : ''}`} onClick={() => setTab('models')}>
          Modellaufrufe
        </button>
      </div>
      {tab === 'jobs' ? (
        <table className="grid">
          <thead>
            <tr>
              <th>Status</th>
              <th>Node</th>
              <th>Erstellt</th>
              <th>Dauer</th>
              <th>Versuche</th>
              <th>Ergebnis</th>
            </tr>
          </thead>
          <tbody>
            {jobs.data?.map((j) => {
              const dur = j.started_on && j.completed_on ? new Date(j.completed_on).getTime() - new Date(j.started_on).getTime() : null;
              const out = j.output as { steps?: Array<{ step: string; status: string; note?: string; reused?: boolean }>; message?: string } | null;
              return (
                <tr key={j.id}>
                  <td>
                    <span className={`status ${j.state === 'completed' ? 'ready' : j.state === 'failed' ? 'failed' : 'ingesting'}`}>{j.state}</span>
                  </td>
                  <td className="mono">
                    <Link to={`/n/${j.data.nodeId}`}>{j.data.nodeId.slice(-12)}</Link>
                    {j.data.force ? ' (force)' : ''}
                  </td>
                  <td className="faint">{relativeTime(j.created_on)}</td>
                  <td>{dur !== null ? `${dur} ms` : '—'}</td>
                  <td>{j.retry_count}</td>
                  <td style={{ fontSize: 12 }}>
                    {out?.steps
                      ? out.steps.map((s) => `${s.step}:${s.status}${s.reused ? '♻' : ''}${s.note ? ` (${s.note})` : ''}`).join(' → ')
                      : out?.message ?? ''}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      ) : (
        <table className="grid">
          <thead>
            <tr>
              <th>Zeit</th>
              <th>Zweck</th>
              <th>Modell</th>
              <th>Latenz</th>
              <th>Tokens</th>
              <th>OK</th>
            </tr>
          </thead>
          <tbody>
            {runs.data?.map((r) => (
              <tr key={r.id}>
                <td className="faint">{relativeTime(r.created_at)}</td>
                <td>{r.purpose}</td>
                <td className="mono">{r.model}</td>
                <td>{r.latency_ms} ms</td>
                <td>{r.input_tokens ?? '—'} / {r.output_tokens ?? '—'}</td>
                <td title={r.error ?? undefined}>{r.ok ? '✓' : `✗ ${r.error ?? ''}`}</td>
              </tr>
            ))}
            {runs.data?.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  Noch keine Modellaufrufe – verbinde LLM_URL / EMBED_URL / OCR_URL / ASR_URL.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}
