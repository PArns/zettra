import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, CalendarClock, Layers, ListTodo, Plus, Wand2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, type CaseCandidate, type CaseMemberSuggestion, type CaseStatus, type CaseSummary } from '../api';
import { useT, type MessageKey } from '../i18n';
import { useDropTarget } from '../lib/dnd';
import { daysUntil, formatDate, reasonLabel, relativeTime } from '../lib/format';
import { useDropActions } from './drop';
import { NodeIcon, Portal, useDialog, useLeaving, useToast } from './ui';

export const CASE_STATUS_LABEL: Record<CaseStatus, MessageKey> = {
  open: 'cases.status.open',
  waiting: 'cases.status.waiting',
  closed: 'cases.status.closed',
};

/** Offen / Wartet / Erledigt, with a small "auto" mark while the machine decides. */
/** A small link chip "Vorgang: …" for list and search rows. */
export function CaseChip({ id, title, inLink = false }: { id: string; title: string | null; inLink?: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  const label = `${t('cases.partOf')}: ${title ?? t('common.untitled')}`;
  const body = (
    <>
      <Briefcase aria-hidden="true" />
      <span>{title ?? t('common.untitled')}</span>
    </>
  );
  // Inside a link (a result row) a nested <a> is invalid: the chip navigates itself.
  if (inLink)
    return (
      <span
        role="link"
        className="case-chip"
        title={label}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          navigate(`/case/${id}`);
        }}
      >
        {body}
      </span>
    );
  return (
    <Link to={`/case/${id}`} className="case-chip" title={label} onClick={(e) => e.stopPropagation()}>
      {body}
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
      <header className="case-card-head">
        <span className="case-ico">
          <Briefcase />
        </span>
        <h3 className="case-title">{c.title ? <NoBreakIds text={c.title} /> : t('common.untitled')}</h3>
      </header>
      <div className="case-facts">
        <CaseStatusChip status={c.status} source={c.statusSource} />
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

/** Keeps reference numbers ("MM-2024-991", "4711/0815") on one line inside wrapping text. */
export function NoBreakIds({ text }: { text: string }) {
  return (
    <>
      {text.split(/((?:[\p{L}\d]+[-/.])+[\p{L}\d]+)/u).map((part, i) =>
        i % 2 === 1 && /\d/.test(part) ? (
          <span key={i} className="nowrap-id">
            {part}
          </span>
        ) : (
          part
        ),
      )}
    </>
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

/** A suggestion is pre-checked when the server is fairly sure and it is not in another case yet. */
const PRECHECK_SCORE = 0.6;

export function NewCaseDialog({ nodeIds, onClose }: { nodeIds: string[]; onClose: () => void }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState('');
  const [dq, setDq] = useState('');
  // The user's own ticks win over the pre-check.
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(new Map());
  useEffect(() => {
    const id = setTimeout(() => setDq(title.trim()), 250);
    return () => clearTimeout(id);
  }, [title]);
  const suggest = useQuery({
    queryKey: ['case-suggest', dq],
    queryFn: () => api.caseSuggest(dq),
    enabled: dq.length >= 2,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const rows = (dq.length >= 2 ? suggest.data ?? [] : []).filter((r) => !nodeIds.includes(r.id)).slice(0, 8);
  const checked = (r: CaseMemberSuggestion) => ticks.get(r.id) ?? (r.score >= PRECHECK_SCORE && !r.inCase);
  const picked = rows.filter(checked).map((r) => r.id);
  const create = useMutation({
    mutationFn: () => api.createCase(title.trim(), [...nodeIds, ...picked]),
    onSuccess: (r) => {
      void qc.invalidateQueries();
      onClose();
      navigate(`/case/${r.id}`);
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const ref = useRef<HTMLFormElement>(null);
  useDialog(ref, onClose);
  return (
    <Portal>
      <div className="palette-backdrop" onMouseDown={onClose}>
        <form
          ref={ref}
          className="confirm-dialog panel new-case"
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
          {rows.length > 0 && (
            <div className={`suggest-list ${suggest.isFetching ? 'is-fetching' : ''}`}>
              <div className="suggest-head">
                <span>{t('cases.suggest.title')}</span>
                <span className="faint">{t('cases.suggest.picked', { count: picked.length })}</span>
              </div>
              {rows.map((r) => (
                <label key={r.id} className={`suggest-row type-${r.type}`}>
                  <input type="checkbox" checked={checked(r)} onChange={(e) => setTicks((m) => new Map(m).set(r.id, e.target.checked))} />
                  <span className="suggest-ico">
                    <NodeIcon type={r.type} size={15} />
                  </span>
                  <span className="suggest-body">
                    <span className="suggest-title">{r.title ?? t('common.untitled')}</span>
                    <span className="suggest-sub">
                      {r.date && <span>{formatDate(r.date)}</span>}
                      {r.inCase ? <span>{t('cases.suggest.inOther', { title: r.inCase.title ?? t('common.untitled') })}</span> : r.reasons.slice(0, 2).map((x) => <span key={x}>{reasonLabel(x)}</span>)}
                    </span>
                  </span>
                </label>
              ))}
            </div>
          )}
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
    </Portal>
  );
}

/**
 * "Erkannte Vorgänge": groups the server recognised as probable cases. One click creates the case
 * with those members; "Nicht vorschlagen" dismisses the group for good.
 */
export function CaseCandidates() {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const { leaving, gone, remove, restore } = useLeaving();
  const q = useQuery({ queryKey: ['case-candidates'], queryFn: api.caseCandidates, refetchInterval: 60_000, retry: false });
  const create = useMutation({
    mutationFn: (c: CaseCandidate) => api.createCase(c.title, c.nodeIds),
    onSuccess: (r) => {
      void qc.invalidateQueries();
      navigate(`/case/${r.id}`);
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const dismiss = useMutation({
    mutationFn: (key: string) => api.dismissCaseCandidate(key),
    onMutate: (key) => remove(key),
    onSuccess: () => toast(t('cases.candidates.dismissed')),
    onError: (e, key) => {
      restore(key);
      toast(t('common.error', { message: (e as Error).message }));
    },
  });
  const list = (q.data ?? []).filter((c) => !gone.has(c.key));
  if (list.length === 0) return null;
  return (
    <section className="candidates" aria-labelledby="cand-title">
      <h2 id="cand-title" className="section-title">
        <Wand2 /> {t('cases.candidates.title')}
      </h2>
      <div className="candidate-strip">
        {list.map((c) => (
          <article key={c.key} className={`candidate panel ${leaving.has(c.key) ? 'leaving' : ''}`}>
            <div className="candidate-title">{c.title}</div>
            <div className="candidate-facts">
              <span>{t('cases.candidates.entries', { count: c.nodeIds.length })}</span>
              {c.first && <span>{c.last && c.last !== c.first ? `${formatDate(c.first)} – ${formatDate(c.last)}` : formatDate(c.first)}</span>}
            </div>
            <div className="candidate-actions">
              <button type="button" className="btn sm primary" disabled={create.isPending} onClick={() => create.mutate(c)}>
                <Plus /> {t('cases.candidates.create')}
              </button>
              <button type="button" className="btn sm ghost" onClick={() => dismiss.mutate(c.key)}>
                {t('cases.candidates.dismiss')}
              </button>
            </div>
          </article>
        ))}
      </div>
    </section>
  );
}

/** "Passt vielleicht dazu" on a case page: likely members with their reasons; add or hide. */
export function CaseSuggestions({ caseId }: { caseId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const { leaving, gone, remove, restore } = useLeaving();
  const q = useQuery({ queryKey: ['case-suggestions', caseId], queryFn: () => api.caseSuggestions(caseId), retry: false });
  const add = useMutation({
    mutationFn: (nodeId: string) => api.addCaseMember(caseId, nodeId),
    onMutate: (nodeId) => remove(nodeId),
    onSuccess: () => {
      toast(t('cases.maybe.added'));
      void qc.invalidateQueries();
    },
    onError: (e, nodeId) => {
      restore(nodeId);
      toast(t('common.error', { message: (e as Error).message }));
    },
  });
  // shortcut: hiding is local to this visit; upgrade once the server can dismiss member suggestions.
  const list = (q.data ?? []).filter((s) => !gone.has(s.id) && !s.inCase);
  if (list.length === 0) return null;
  return (
    <section className="maybe" aria-labelledby="maybe-title">
      <h3 id="maybe-title">{t('cases.maybe.title')}</h3>
      <div className="maybe-list">
        {list.map((s) => (
          <div key={s.id} className={`maybe-row type-${s.type} ${leaving.has(s.id) ? 'leaving' : ''}`}>
            <span className="suggest-ico">
              <NodeIcon type={s.type} size={15} />
            </span>
            <div className="suggest-body">
              <Link to={`/n/${s.id}`} className="suggest-title">
                {s.title ?? t('common.untitled')}
              </Link>
              <div className="maybe-reasons">
                {s.date && <span className="faint">{formatDate(s.date)}</span>}
                {s.reasons.slice(0, 3).map((r) => (
                  <span key={r} className="reason">
                    {reasonLabel(r)}
                  </span>
                ))}
              </div>
            </div>
            <button type="button" className="btn sm" onClick={() => add.mutate(s.id)}>
              <Plus /> {t('cases.maybe.add')}
            </button>
            <button type="button" className="icon-btn" aria-label={t('cases.maybe.hide')} title={t('cases.maybe.hide')} onClick={() => remove(s.id)}>
              <X />
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
