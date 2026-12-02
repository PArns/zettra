import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, Cpu, HardDrive, Hourglass, ShieldAlert } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, type Attention, type Dashboard } from '../api';
import { useT } from '../i18n';
import { formatMoney } from '../lib/format';
import { useShowCard } from './layout';
import { useMe } from '../components/useMe';
import { usageShare, worstLevel } from '../lib/quota';

/**
 * The chips in the head: at most two problems that need you (overdue, deadlines within the reminder horizon), each
 * a button to its card. Zero counts are not shown. System trouble (blocked files, AI service
 * offline, processing errors) is one "System" chip, and only for the people who can fix it. Your
 * own storage or document limit at 90 % or more is a chip too (to the inbox, to clean up).
 */
export function LageChips({ a, d }: { a: Attention | undefined; d: Dashboard | undefined }) {
  const t = useT();
  const show = useShowCard();
  const auth = useQuery({ queryKey: ['auth'], queryFn: api.authStatus, staleTime: 60_000, retry: false });
  const usage = useMe().data?.usage;
  if (!a || !d) return <span className="lage" aria-hidden="true" />;
  const overdue = a.tasks.filter((x) => x.bucket === 'overdue');
  const overdueSum = overdue.reduce((s, x) => s + (x.amount ?? 0), 0);
  const soon = a.tasks.filter((x) => x.due && x.bucket !== 'overdue' && daysTo(x.due) <= a.reminders.days).length;
  const admin = !!auth.data && (!auth.data.authEnabled || !!auth.data.user?.superadmin);
  const quarantined = d.status.quarantined ?? 0;
  const failed = d.status.failed ?? 0;
  const offline = !d.models.llm.configured;
  const system = !admin
    ? null
    : quarantined
      ? { to: '/quarantine', label: t('dash.lage.blocked', { count: quarantined }), icon: ShieldAlert }
      : offline
        ? { to: '/admin', label: t('dash.lage.systemOffline'), icon: Cpu }
        : failed
          ? { to: '/inbox', label: t('dash.lage.failed', { count: failed }), icon: AlertTriangle }
          : null;
  return (
    <span className="lage">
      {overdue.length > 0 && (
        <button type="button" className="lage-chip danger" onClick={() => show('feed')} title={t('dash.lage.overdueTitle')}>
          <AlertTriangle /> {t('dash.lage.overdue', { count: overdue.length })}
          {overdueSum > 0 && <b>{formatMoney(overdueSum)}</b>}
        </button>
      )}
      {soon > 0 && (
        <button type="button" className="lage-chip warn" onClick={() => show('feed')} title={t('dash.lage.soonTitle', { days: a.reminders.days })}>
          <Hourglass /> {t('dash.lage.soon', { count: soon, days: a.reminders.days })}
        </button>
      )}
      {usage && worstLevel(usage) !== 'ok' && (
        <Link to="/inbox" className={`lage-chip ${worstLevel(usage) === 'full' ? 'danger' : 'warn'}`} title={t('quota.chipTitle')}>
          <HardDrive />{' '}
          {worstLevel(usage) === 'full'
            ? t('quota.chipFull')
            : t('quota.chipWarn', { pct: Math.round(100 * Math.max(usageShare(usage.usedBytes, usage.maxBytes), usageShare(usage.usedDocs, usage.maxDocs))) })}
        </Link>
      )}
      {system && (
        <Link to={system.to} className="lage-chip system" title={t('dash.lage.system')}>
          <system.icon /> {system.label}
        </Link>
      )}
    </span>
  );
}

const daysTo = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - new Date(new Date().toDateString()).getTime()) / 86_400_000);
