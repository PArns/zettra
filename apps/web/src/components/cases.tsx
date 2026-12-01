import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Briefcase, CalendarClock, Layers, ListTodo, Plus } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type CaseStatus, type CaseSummary } from '../api';
import { useT, type MessageKey } from '../i18n';
import { useDropTarget } from '../lib/dnd';
import { daysUntil, formatDate, relativeTime } from '../lib/format';
import { useDropActions } from './drop';
import { useToast } from './ui';

export const CASE_STATUS_LABEL: Record<CaseStatus, MessageKey> = {
  open: 'cases.status.open',
  waiting: 'cases.status.waiting',
  closed: 'cases.status.closed',
};

/** Offen / Wartet / Erledigt, with a small "auto" mark while the machine decides. */
/** A small link chip "Vorgang: …" for list and search rows. */
export function CaseChip({ id, title }: { id: string; title: string | null }) {
  const t = useT();
  return (
    <Link
      to={`/case/${id}`}
      className="case-chip"
      title={`${t('cases.partOf')}: ${title ?? t('common.untitled')}`}
      onClick={(e) => e.stopPropagation()}
    >
      <Briefcase aria-hidden="true" />
      <span>{title ?? t('common.untitled')}</span>
    </Link>
  );
}

export function CaseStatusChip({ status, source }: { status: CaseStatus; source?: 'user' | 'auto' }) {
  const t = useT();
  const tone = status === 'open' ? 'primary' : status === 'waiting' ? 'warning' : 'muted';
  return (
    <span className={`chip-tone ${tone} case-status`} title={source === 'auto' ? t('cases.status.autoHint') : undefined}>
      {t(CASE_STATUS_LABEL[status])}
      {source === 'auto' && <i className="auto-mark">auto</i>}
    </span>
  );
}

/** A case as a folder card; nodes and files dropped on it join the case. */
export function CaseCard({ c, compact = false }: { c: CaseSummary; compact?: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  const actions = useDropActions();
  const drop = useDropTarget(actions.ontoCase({ id: c.id, type: 'case', title: c.title }));
  const open = () => navigate(`/case/${c.id}`);
  const dueIn = c.nextDue ? daysUntil(c.nextDue) : null;
  return (
    <article
      className={`case-card ${compact ? 'compact' : ''} status-${c.status} drop-target ${drop.over ? 'drop-over' : ''}`}
      role="link"
      tabIndex={0}
      onClick={open}
      onKeyDown={(e) => e.key === 'Enter' && open()}
      {...drop.props}
    >
      <div className="case-tab" aria-hidden="true" />
      <header className="case-card-head">
        <span className="case-ico">
          <Briefcase />
        </span>
        <h3 className="case-title">{c.title ?? t('common.untitled')}</h3>
        <CaseStatusChip status={c.status} source={c.statusSource} />
      </header>
      <div className="case-facts">
        <span>
          <Layers /> {t('cases.members', { count: c.members })}
        </span>
        {c.openTasks > 0 && (
          <span className="case-open">
            <ListTodo /> {t('cases.openTasks', { count: c.openTasks })}
          </span>
        )}
        {c.nextDue && (
          <span className={dueIn !== null && dueIn < 0 ? 'case-overdue' : dueIn !== null && dueIn <= 7 ? 'case-soon' : ''}>
            <CalendarClock /> {t('cases.nextDue', { date: formatDate(c.nextDue) })}
          </span>
        )}
        {c.unreviewed > 0 && !compact && <span className="case-unrev">{t('cases.unreviewed', { count: c.unreviewed })}</span>}
      </div>
      {!compact && c.lastAt && <div className="case-last">{t('cases.lastActivity', { time: relativeTime(c.lastAt) })}</div>}
    </article>
  );
}

/** "Neuer Vorgang": a title, optionally seeded with nodes, then straight to the new case. */
export function NewCaseButton({ nodeIds = [], className = 'btn primary' }: { nodeIds?: string[]; className?: string }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className={className} onClick={() => setOpen(true)}>
        <Plus /> {t('cases.new')}
      </button>
      {open && <NewCaseDialog nodeIds={nodeIds} onClose={() => setOpen(false)} />}
    </>
  );
}

export function NewCaseDialog({ nodeIds, onClose }: { nodeIds: string[]; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const create = useMutation({
    mutationFn: () => api.createCase(title.trim(), nodeIds),
    onSuccess: (r) => {
      void qc.invalidateQueries();
      onClose();
      navigate(`/case/${r.id}`);
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="palette-backdrop" onMouseDown={onClose}>
      <form
        className="confirm-dialog panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="nc-title"
        onMouseDown={(e) => e.stopPropagation()}
        onSubmit={(e) => {
          e.preventDefault();
          if (title.trim()) create.mutate();
        }}
      >
        <h3 id="nc-title" className="confirm-title plain">
          <Briefcase /> {t('cases.new')}
        </h3>
        <p>{t('cases.newHint')}</p>
        <input className="field" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder={t('cases.newPlaceholder')} aria-label={t('cases.newPlaceholder')} />
        <div className="confirm-actions">
          <button type="button" className="btn" onClick={onClose}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={!title.trim() || create.isPending}>
            {t('cases.create')}
          </button>
        </div>
      </form>
    </div>
  );
}
