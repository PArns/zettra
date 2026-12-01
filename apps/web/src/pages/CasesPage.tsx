import { useQuery } from '@tanstack/react-query';
import { Briefcase } from 'lucide-react';
import { useState } from 'react';
import { api, type CaseStatus } from '../api';
import { CASE_STATUS_LABEL, CaseCard, NewCaseButton } from '../components/cases';
import { useDomain } from '../components/domain';
import { PageHeader } from '../components/ui';
import { useT } from '../i18n';

/** All cases as folder cards, newest activity first, filtered by status and domain. */
export function CasesPage() {
  const t = useT();
  const { domain } = useDomain();
  const [status, setStatus] = useState<CaseStatus | 'all'>('open');
  const q = useQuery({ queryKey: ['cases', status, domain], queryFn: () => api.cases(status === 'all' ? undefined : status, domain), refetchInterval: 15_000 });
  const list = [...(q.data ?? [])].sort((a, b) => (b.lastAt ?? '').localeCompare(a.lastAt ?? ''));

  return (
    <div className="page wide">
      <PageHeader icon={Briefcase} kicker={t('nav.workspace')} title={t('cases.title')} lead={t('cases.lead')} />
      <div className="cases-toolbar">
        <div className="segmented" role="group" aria-label={t('cases.filter')}>
          {(['open', 'waiting', 'closed', 'all'] as const).map((s) => (
            <button key={s} type="button" className={status === s ? 'on' : ''} aria-pressed={status === s} onClick={() => setStatus(s)}>
              {s === 'all' ? t('cases.status.all') : t(CASE_STATUS_LABEL[s])}
            </button>
          ))}
        </div>
        <NewCaseButton />
      </div>
      <p className="meta-line">{t('cases.dropHint')}</p>
      <div className="case-grid">
        {list.map((c) => (
          <CaseCard key={c.id} c={c} />
        ))}
      </div>
      {q.data && list.length === 0 && <div className="empty">{t('cases.none')}</div>}
    </div>
  );
}
