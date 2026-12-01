import { useQuery } from '@tanstack/react-query';
import { TrendingUp } from 'lucide-react';
import { api, type QualityRow } from '../api';
import { PageHeader } from '../components/ui';
import { useT } from '../i18n';
import { Link } from 'react-router-dom';
import { confidenceLabel, edgeLabel, fieldLabel, originLabel } from '../lib/format';

function Table({ rows, label }: { rows: QualityRow[]; label: (task: string) => string }) {
  const t = useT();
  if (rows.length === 0) return <div className="empty">{t('insights.noData')}</div>;
  return (
    <div className="table-wrap panel">
      <div className="table-scroll">
    <table className="grid">
      <thead>
        <tr>
          <th>{t('insights.columns.task')}</th>
          <th>{t('insights.columns.source')}</th>
          <th title={t('insights.formula')}>{t('insights.columns.precision')}</th>
          <th>{t('insights.columns.confirmed')}</th>
          <th>{t('insights.columns.corrected')}</th>
          <th>{t('insights.columns.rejected')}</th>
          <th>{t('insights.columns.open')}</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => (
          <tr key={`${r.task}-${r.origin}`}>
            <td>{label(r.task)}</td>
            <td className="muted">{originLabel(r.origin)}</td>
            <td>
              {r.precision === null ? (
                <span className="faint">—</span>
              ) : (
                <span className="precision">
                  <span className="bar" style={{ width: 80 }}>
                    <span style={{ width: `${r.precision * 100}%`, background: r.precision >= 0.9 ? 'var(--success)' : r.precision >= 0.7 ? 'var(--warning)' : 'var(--danger)' }} />
                  </span>
                  {confidenceLabel(r.precision)}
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
      </div>
    </div>
  );
}

/** Learning curve (design doc §18 #5): how often Zia was right — per task, origin and agent. */
export function Insights() {
  const t = useT();
  const q = useQuery({ queryKey: ['quality'], queryFn: api.quality, refetchInterval: 10_000 });
  const max = Math.max(1, ...(q.data?.weekly ?? []).map((w) => w.correct + w.wrong));
  // Until something was confirmed or corrected, the tables are all zeros: show one clear empty state.
  const rows = [...(q.data?.links ?? []), ...(q.data?.fields ?? []), ...(q.data?.agents ?? [])];
  const hasFeedback = (q.data?.weekly.length ?? 0) > 0 || rows.some((r) => r.confirmed + r.corrected + r.rejected > 0);
  return (
    <div className="page wide">
      <PageHeader kicker={t('nav.sectionZia')} icon={TrendingUp} title={t('insights.title')} lead={t('insights.lead')} />
      {q.data && !hasFeedback && (
        <div className="panel soon-panel">
          <p className="muted">{t('insights.noFeedback')}</p>
          <Link to="/review" className="btn primary">
            {t('insights.toReview')}
          </Link>
        </div>
      )}
      {q.data && hasFeedback && (
        <>
          <h2>{t('insights.weekly')}</h2>
          <div className="panel">
            <div className="weekly">
              {q.data.weekly.map((w) => (
                <div key={w.week} className="week" title={t('insights.weekTitle', { week: w.week, correct: w.correct, wrong: w.wrong })}>
                  <div className="stack" style={{ height: 120 }}>
                    <span style={{ height: `${(w.wrong / max) * 100}%`, background: 'var(--danger)' }} />
                    <span style={{ height: `${(w.correct / max) * 100}%`, background: 'var(--success)' }} />
                  </div>
                  <div className="faint tabular" style={{ fontSize: 11 }}>{w.week.slice(5)}</div>
                </div>
              ))}
              {q.data.weekly.length === 0 && <div className="empty">{t('insights.noFeedback')}</div>}
            </div>
            {q.data.weekly.length > 0 && (
              <div className="legend">
                <span>
                  <span className="dot" style={{ background: 'var(--success)' }} /> {t('insights.correct')}
                </span>
                <span>
                  <span className="dot" style={{ background: 'var(--danger)' }} /> {t('insights.wrong')}
                </span>
              </div>
            )}
          </div>
          <h2>{t('insights.links')}</h2>
          <Table rows={q.data.links} label={(task) => edgeLabel(task, 'out')} />
          <h2>{t('insights.fields')}</h2>
          <Table rows={q.data.fields} label={(task) => fieldLabel(task)} />
          <h2>{t('insights.agents')}</h2>
          <p className="page-lead" style={{ margin: '-4px 0 12px' }}>{t('insights.agentsLead')}</p>
          <Table rows={q.data.agents} label={(task) => task} />
        </>
      )}
    </div>
  );
}
