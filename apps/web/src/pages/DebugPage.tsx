import { useQuery } from '@tanstack/react-query';
import { Activity } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { PageHeader, Track } from '../components/ui';
import { useT } from '../i18n';
import { relativeTime } from '../lib/format';

export function DebugPage() {
  const t = useT();
  const [tab, setTab] = useState<'jobs' | 'models'>('jobs');
  const jobs = useQuery({ queryKey: ['jobs'], queryFn: api.jobs, refetchInterval: 2000, enabled: tab === 'jobs' });
  const runs = useQuery({ queryKey: ['runs'], queryFn: api.modelRuns, refetchInterval: 5000, enabled: tab === 'models' });
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard });

  return (
    <div className="page wide">
      <PageHeader kicker={t('nav.sectionDebug')}
        icon={Activity}
        title={t('debug.title')}
        lead={
          dash.data
            ? Object.entries(dash.data.models)
                .map(([role, m]) => `${role}: ${m.configured ? m.model : '—'}`)
                .join(' · ')
            : undefined
        }
      />
      <Track className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === 'jobs'} className={`tab ${tab === 'jobs' ? 'active' : ''}`} onClick={() => setTab('jobs')}>
          {t('debug.tabs.jobs')}
        </button>
        <button role="tab" aria-selected={tab === 'models'} className={`tab ${tab === 'models' ? 'active' : ''}`} onClick={() => setTab('models')}>
          {t('debug.tabs.models')}
        </button>
      </Track>
      <div className="table-wrap panel">
        <div className="table-scroll">
      {tab === 'jobs' ? (
        <table className="grid">
          <thead>
            <tr>
              <th>{t('debug.jobs.status')}</th>
              <th>{t('debug.jobs.node')}</th>
              <th>{t('debug.jobs.created')}</th>
              <th>{t('debug.jobs.duration')}</th>
              <th>{t('debug.jobs.attempts')}</th>
              <th>{t('debug.jobs.result')}</th>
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
                  <td className="faint" style={{ whiteSpace: 'nowrap' }}>{relativeTime(j.created_on)}</td>
                  <td style={{ whiteSpace: 'nowrap' }}>{dur !== null ? t('debug.ms', { ms: dur }) : '—'}</td>
                  <td>{j.retry_count}</td>
                  <td style={{ fontSize: 12, minWidth: 280 }} className="muted">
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
              <th>{t('debug.runs.time')}</th>
              <th>{t('debug.runs.purpose')}</th>
              <th>{t('debug.runs.model')}</th>
              <th>{t('debug.runs.latency')}</th>
              <th>{t('debug.runs.tokens')}</th>
              <th>{t('debug.runs.ok')}</th>
            </tr>
          </thead>
          <tbody>
            {runs.data?.map((r) => (
              <tr key={r.id}>
                <td className="faint">{relativeTime(r.created_at)}</td>
                <td>{r.purpose}</td>
                <td className="mono">{r.model}</td>
                <td>{r.latency_ms === null ? '—' : t('debug.ms', { ms: r.latency_ms })}</td>
                <td>{r.input_tokens ?? '—'} / {r.output_tokens ?? '—'}</td>
                <td title={r.error ?? undefined}>{r.ok ? '✓' : `✗ ${r.error ?? ''}`}</td>
              </tr>
            ))}
            {runs.data?.length === 0 && (
              <tr>
                <td colSpan={6} className="empty">
                  {t('debug.runs.none')}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      )}
        </div>
      </div>
    </div>
  );
}
