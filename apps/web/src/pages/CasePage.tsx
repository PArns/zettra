import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, Building2, CalendarClock, Check, ChevronRight, Network, Paperclip, Plus, Trash2, TrendingUp, User, Wallet, Wand2, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type CaseDetail, type CaseStatus } from '../api';
import { CASE_STATUS_LABEL, CaseStatusChip, CaseSuggestions } from '../components/cases';
import { useDropActions } from '../components/drop';
import { LinkPicker } from '../components/LinkPicker';
import { MailClassChip } from '../components/MailSecurity';
import { Thumb } from '../components/Thumb';
import { MoreMenu, PageSkeleton, TitleField, Track, useToast } from '../components/ui';
import { useT } from '../i18n';
import { daysUntil, formatDate, formatMoney, typeLabel } from '../lib/format';
import { nodeDragProps, useDragState, useDropTarget } from '../lib/dnd';
import { invalidateNode } from '../lib/refs';

/**
 * One case as a dossier: the editable title and status on top, the members as a dated timeline
 * on a turquoise thread, and tasks and parties beside it. Files and nodes dropped anywhere on the
 * page join the case; a member dragged onto the remove zone leaves it.
 */
export function CasePage() {
  const { id = '' } = useParams();
  const t = useT();
  const q = useQuery({ queryKey: ['case', id], queryFn: () => api.caseDetail(id), refetchInterval: 10_000 });
  if (q.error) return <div className="page"><div className="error-box">{(q.error as Error).message}</div></div>;
  if (!q.data) return <PageSkeleton />;
  return <CaseView c={q.data} />;
}

function CaseView({ c }: { c: CaseDetail }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const actions = useDropActions();
  const drag = useDragState();
  const target = { id: c.id, type: 'case', title: c.title };
  const drop = useDropTarget(actions.ontoCase(target));
  const fileInput = useRef<HTMLInputElement>(null);
  const [adding, setAdding] = useState(false);
  const refresh = () => void qc.invalidateQueries();
  const fail = (e: unknown) => toast(t('common.error', { message: (e as Error).message }));

  const setStatus = useMutation({
    mutationFn: (status: CaseStatus | null) => api.updateCase(c.id, { status }),
    onSuccess: (_r, status) => {
      toast(status ? t('cases.toast.status', { status: t(CASE_STATUS_LABEL[status]) }) : t('cases.toast.statusAuto'));
      refresh();
    },
    onError: fail,
  });
  const remove = (nodeId: string, title: string | null) =>
    api.removeCaseMember(c.id, nodeId).then(() => {
      toast(t('cases.toast.removed', { title: title ?? t('common.untitled') }));
      refresh();
    }, fail);
  const confirm = (edgeId: string) => api.reviewEdge(edgeId, 'confirmed').then(refresh, fail);

  const removeZone = useDropTarget({
    node: (n) => (n.caseId === c.id ? { label: t('cases.drop.remove'), run: () => remove(n.id, n.title) } : null),
  });

  const byYear = groupTimeline(c.timeline);
  const span = c.firstAt && c.lastAt ? `${formatDate(c.firstAt)} – ${formatDate(c.lastAt)}` : null;

  return (
    <div className={`page wide case-page drop-target ${drop.over ? 'drop-over page-drop' : ''}`} {...drop.props}>
      <nav className="breadcrumb" aria-label={t('nav.breadcrumb')}>
        <span className="crumb">
          <Link to="/cases">{t('cases.title')}</Link>
          <ChevronRight size={14} aria-hidden="true" />
        </span>
        <span className="crumb-current" aria-current="page">
          {c.title ?? t('cases.one')}
        </span>
      </nav>

      <header className="case-hero">
        <div className="page-head-row">
          <span className="page-icon">
            <Briefcase />
          </span>
          <CaseTitle id={c.id} title={c.title ?? ''} />
        </div>
        <div className="case-hero-row">
          <Track className="segmented status-control" role="group" aria-label={t('cases.statusLabel')}>
            {(['open', 'waiting', 'closed'] as const).map((s) => (
              <button
                key={s}
                type="button"
                className={c.status === s ? 'on' : ''}
                aria-pressed={c.status === s && c.statusSource === 'user'}
                onClick={() => setStatus.mutate(s)}
              >
                {t(CASE_STATUS_LABEL[s])}
              </button>
            ))}
          </Track>
          {/* "Automatisch" is not a fourth state but "hand the status back": only offered when the user set it. */}
          {c.statusSource === 'user' && (
            <button type="button" className="icon-btn" aria-label={t('cases.autoReset')} title={t('cases.autoReset')} onClick={() => setStatus.mutate(null)}>
              <Wand2 />
            </button>
          )}
          <div className="case-hero-actions">
            <button type="button" className="btn" onClick={() => setAdding(true)}>
              <Plus /> {t('cases.addMember')}
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                const files = [...(e.target.files ?? [])];
                if (files.length) void actions.ontoCase(target).files?.run(files);
                e.target.value = '';
              }}
            />
            <MoreMenu
              items={[
                { icon: Paperclip, label: t('node.attach'), onSelect: () => fileInput.current?.click() },
                { icon: Network, label: t('node.openMap'), onSelect: () => navigate(`/map?n=${c.id}`) },
              ]}
            />
          </div>
        </div>
        <dl className="stat-strip">
          <div>
            <dt>{t('cases.statLabels.members')}</dt>
            <dd>{c.members}</dd>
          </div>
          <div>
            <dt>{t('cases.statLabels.openTasks')}</dt>
            <dd>{c.openTasks}</dd>
          </div>
          <div>
            <dt>{t('cases.statLabels.nextDue')}</dt>
            <dd>{c.nextDue ? formatDate(c.nextDue) : '—'}</dd>
          </div>
          <div>
            <dt>{t('cases.statLabels.span')}</dt>
            <dd>{span ?? '—'}</dd>
          </div>
          {c.unreviewed > 0 && (
            <div className="stat-action">
              <button type="button" className="chip-tone thread" onClick={() => document.querySelector('.tl-item.unreviewed')?.scrollIntoView({ behavior: 'smooth', block: 'center' })}>
                {t('cases.unreviewed', { count: c.unreviewed })}
              </button>
            </div>
          )}
        </dl>
      </header>

      <div className="case-layout">
        <section className="timeline" aria-label={t('cases.timeline')}>
          {byYear.map(([year, items]) => (
            <div key={year} className="tl-year">
              <div className="tl-year-label">{year}</div>
              {items.map((m) => {
                const unrev = m.membership.review === 'unreviewed';
                return (
                  <article
                    key={m.id}
                    className={`tl-item type-${m.type} ${unrev ? 'unreviewed' : ''}`}
                    {...nodeDragProps({ id: m.id, type: m.type, title: m.title, caseId: c.id })}
                  >
                    <span className="tl-knot" aria-hidden="true" />
                    <time className="tl-date">{m.date ? formatDate(m.date) : '—'}</time>
                    <div className="tl-card">
                      <Thumb id={m.id} type={m.type} available={!!m.thumb} className="tl-thumb" />
                      <div className="tl-body">
                        <div className="tl-kind">
                          {typeLabel(m.type)}
                          <MailClassChip cls={(m.mailClass as 'spam' | 'bulk' | 'normal' | null) ?? null} />
                          {unrev && <span className="chip-tone thread">{t('cases.suggested')}</span>}
                        </div>
                        <Link to={`/n/${m.id}`} className="tl-title">
                          {m.title ?? t('common.untitled')}
                        </Link>
                        {m.summary && <p className="tl-summary">{m.summary}</p>}
                      </div>
                      <div className="tl-actions">
                        {unrev && (
                          <button type="button" className="icon-btn ok" title={t('cases.confirmMember')} aria-label={t('cases.confirmMember')} onClick={() => void confirm(m.membership.edgeId)}>
                            <Check />
                          </button>
                        )}
                        <button type="button" className="icon-btn no" title={t('cases.removeMember')} aria-label={t('cases.removeMember')} onClick={() => void remove(m.id, m.title)}>
                          <X />
                        </button>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          ))}
          {c.timeline.length === 0 && <div className="empty">{t('cases.emptyTimeline')}</div>}
          <CaseSuggestions caseId={c.id} />
        </section>

        <aside className="case-side">
          {drag.mode === 'member' && (
            <div className={`remove-zone drop-target ${removeZone.over ? 'drop-over' : ''}`} {...removeZone.props}>
              <Trash2 /> {t('cases.drop.removeZone')}
            </div>
          )}
          <section className="panel side-panel">
            <h3>{t('cases.tasks')}</h3>
            {c.tasks.length === 0 && <div className="faint side-empty">{t('cases.noTasks')}</div>}
            {c.tasks.map((task) => {
              const d = task.due ? daysUntil(task.due) : null;
              return (
                <Link key={task.id} to={`/n/${task.nodeId ?? task.id}`} className={`side-task ${task.done ? 'done' : ''}`}>
                  {task.taskKind === 'price_change' ? <TrendingUp /> : task.taskKind === 'pay' ? <Wallet /> : <CalendarClock />}
                  {/* A pay task's amount gets its own column; the generated title ends with it, so it is cut there. */}
                  <span className="side-task-title">{task.amount != null ? task.title.replace(/:\s*[^:]*$/, '') : task.title}</span>
                  {task.amount != null && <span className="side-task-amount tabular">{formatMoney(task.amount)}</span>}
                  {task.due && (
                    <span className={`due ${task.done ? '' : d !== null && d < 0 ? 'today' : d !== null && d <= 7 ? 'soon' : ''}`}>{formatDate(task.due)}</span>
                  )}
                </Link>
              );
            })}
          </section>
          <section className="panel side-panel">
            <h3>{t('cases.parties')}</h3>
            {c.parties.length === 0 && <div className="faint side-empty">{t('cases.noParties')}</div>}
            <div className="party-chips">
              {c.parties.map((p) => (
                <Link key={p.id} to={`/n/${p.id}`} className={`party type-${p.type}`} {...nodeDragProps({ id: p.id, type: p.type, title: p.title })}>
                  {p.type === 'org' ? <Building2 /> : <User />}
                  {p.title}
                  <b>{p.n}</b>
                </Link>
              ))}
            </div>
          </section>
        </aside>
      </div>
      {adding && (
        <LinkPicker
          source={target}
          placeholder={t('cases.addPlaceholder')}
          confirmLabel={t('linker.add')}
          onClose={() => setAdding(false)}
          onPick={(n) => void actions.ontoCase(target).node?.({ id: n.id, type: n.type, title: n.title })?.run()}
        />
      )}
    </div>
  );
}

/** The title, edited in place; Enter or leaving the field saves it as the user's title. */
function CaseTitle({ id, title }: { id: string; title: string }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [value, setValue] = useState(title);
  useEffect(() => setValue(title), [title]);
  const save = useMutation({
    mutationFn: () => api.updateCase(id, { title: value.trim() }),
    onSuccess: () => {
      toast(t('cases.toast.renamed'));
      void invalidateNode(qc, id);
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  return (
    <TitleField
      value={value}
      placeholder={t('common.untitled')}
      label={t('cases.titleLabel')}
      onChange={setValue}
      onCommit={() => value.trim() && value !== title && save.mutate()}
      onEscape={() => setValue(title)}
    />
  );
}

function groupTimeline(items: CaseDetail['timeline']): Array<[string, CaseDetail['timeline']]> {
  const out = new Map<string, CaseDetail['timeline']>();
  for (const m of items) {
    const y = m.date ? m.date.slice(0, 4) : '—';
    out.set(y, [...(out.get(y) ?? []), m]);
  }
  return [...out.entries()];
}
