import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  AlarmClock,
  ArrowRight,
  Bell,
  TrendingUp,
  Briefcase,
  CalendarClock,
  Check,
  CheckCircle2,
  Copy,
  Cpu,
  FileSignature,
  Link as LinkIcon,
  MessageSquareReply,
  QrCode,
  Search,
  Sparkles,
  Square,
  Volume2,
  Wallet,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type AskResult, type Attention, type Dashboard as DashboardData, type TaskItem } from '../api';
import { useDomain } from '../components/domain';
import { useDropActions } from '../components/drop';
import { MiniCalendar } from '../components/MiniCalendar';
import { CaseStatusChip } from '../components/cases';
import { dueForBucket, nodeDragProps, useDragState, useDropTarget } from '../lib/dnd';
import { currentLocale, useT, type MessageKey } from '../i18n';
import { CountUp, NodeIcon, Portal, useDialog, useLeaving, useToast } from '../components/ui';
import { daysUntil, formatDate, formatMoney, formatTime, formatWeekdayDate, greeting, reasonLabel } from '../lib/format';

const eur = (n: number) => formatMoney(n);
const HINTS: MessageKey[] = ['zia.hints.todo', 'zia.hints.fixedCosts', 'zia.hints.cancel', 'zia.hints.insurance'];

const BUCKETS: Array<{ key: TaskItem['bucket']; label: MessageKey }> = [
  { key: 'overdue', label: 'zia.feed.buckets.overdue' },
  { key: 'today', label: 'zia.feed.buckets.today' },
  { key: 'week', label: 'zia.feed.buckets.week' },
  { key: 'later', label: 'zia.feed.buckets.later' },
  { key: 'undated', label: 'zia.feed.buckets.undated' },
];

const KIND_ICON = { pay: Wallet, respond: MessageSquareReply, cancel_review: FileSignature, sign: FileSignature, appointment: CalendarClock, price_change: TrendingUp } as const;

function useSpeech() {
  const [speaking, setSpeaking] = useState(false);
  const supported = typeof window !== 'undefined' && 'speechSynthesis' in window;
  const speak = (text: string) => {
    if (!supported) return;
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    // The server writes the briefing in the UI language; read it with a matching voice.
    const lang = currentLocale();
    u.lang = lang === 'de' ? 'de-DE' : 'en-GB';
    u.rate = 1.02;
    const voice = window.speechSynthesis.getVoices().find((v) => v.lang.startsWith(lang));
    if (voice) u.voice = voice;
    u.onend = () => setSpeaking(false);
    u.onerror = () => setSpeaking(false);
    setSpeaking(true);
    window.speechSynthesis.speak(u);
  };
  const stop = () => {
    window.speechSynthesis?.cancel();
    setSpeaking(false);
  };
  useEffect(() => () => window.speechSynthesis?.cancel(), []);
  return { supported, speaking, speak, stop };
}

export function Dashboard() {
  const { domain, domains } = useDomain();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 5000 });
  const att = useQuery({ queryKey: ['attention', domain], queryFn: () => api.attention(domain), refetchInterval: 5000 });
  const brief = useQuery({ queryKey: ['brief', domain], queryFn: () => api.brief(domain), refetchInterval: 30_000 });
  const speech = useSpeech();
  const domainTitle = domains.find((d) => d.key === domain)?.title;
  const t = useT();

  const sub = brief.data ? brief.data.lines.slice(1, 3).join(' ') : t('zia.moment');
  return (
    <div className="zia">
      <div className="zia-inner">
        <section className="hero">
          <div className={`orb ${dash.data?.status.ingesting || speech.speaking ? 'busy' : ''}`} />
          <h1>{dash.data?.userName ? t('zia.greetingName', { greeting: greeting(), name: dash.data.userName }) : t('zia.greetingPlain', { greeting: greeting() })}</h1>
          <p>
            {domainTitle && <span className="domain-badge">{domainTitle}</span>} {sub}{' '}
            {speech.supported && brief.data && (
              <button className="speak" onClick={() => (speech.speaking ? speech.stop() : speech.speak(brief.data!.text))} title={t('zia.readAloudTitle')}>
                {speech.speaking ? <Square size={13} /> : <Volume2 size={13} />} {speech.speaking ? t('zia.stop') : t('zia.readAloud')}
              </button>
            )}
          </p>
          <AskBox />
        </section>

        {att.data && dash.data && (
          <div className="bento">
            {/* Two balanced columns: the cancellation windows sit under the feed. */}
            <div className="span-7 col">
              <FeedCard a={att.data} />
              <ContractsCard a={att.data} />
            </div>
            <div className="span-5 col">
              <MiniCalendar />
              <ActiveCasesCard />
              <EventsCard a={att.data} />
              <LedgerCard a={att.data} />
            </div>
            <LinksCard a={att.data} />
            <SystemCard d={dash.data} />
          </div>
        )}
      </div>
    </div>
  );
}

/** True below `px` viewport width, for copy that has a shorter phone version. */
function useNarrow(px = 600): boolean {
  const query = `(max-width: ${px}px)`;
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return narrow;
}

function AskBox() {
  const { domain } = useDomain();
  const t = useT();
  const narrow = useNarrow();
  const [q, setQ] = useState('');
  const askM = useMutation({ mutationFn: (question: string) => api.ask(question, domain) });
  const submit = (question: string) => {
    if (question.trim().length < 2) return;
    setQ(question);
    askM.mutate(question.trim());
  };
  // `/?ask=…` (from "Zia fragen" on a node page) asks straight away.
  const [params, setParams] = useSearchParams();
  const preset = params.get('ask');
  useEffect(() => {
    if (!preset) return;
    submit(preset);
    setParams({}, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset]);
  // Dropping a node on the ask box asks about it.
  const drop = useDropTarget({
    node: (n) => {
      const title = n.title ?? t('common.untitled');
      return { label: t('dnd.ask', { title }), run: () => submit(t('dnd.askQuestion', { title })) };
    },
  });
  return (
    <>
      <form
        {...drop.props}
        className={`ask glass drop-target ${drop.over ? 'drop-over' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          submit(q);
        }}
      >
        <Search />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={narrow ? t('zia.askPlaceholderShort') : t('zia.askPlaceholder')} aria-label={t('zia.askPlaceholderShort')} />
        <button type="submit" disabled={askM.isPending}>
          <Sparkles size={16} /> {askM.isPending ? t('zia.thinking') : t('zia.ask')}
        </button>
      </form>
      {askM.data ? (
        <AnswerCard r={askM.data} onClose={() => askM.reset()} />
      ) : (
        <div className="ask-hints">
          {HINTS.map((h) => (
            <button key={h} onClick={() => submit(t(h))}>
              {t(h)}
            </button>
          ))}
        </div>
      )}
    </>
  );
}

/** Renders "[2]" markers as links to the cited document passage. */
function AnswerCard({ r, onClose }: { r: AskResult; onClose: () => void }) {
  const t = useT();
  const byN = new Map(r.citations.map((c) => [c.n, c]));
  const linkFor = (n: number) => {
    const c = byN.get(n);
    if (!c) return null;
    const hl = c.quote ? `?hl=${encodeURIComponent(c.quote.slice(0, 120))}` : '';
    return `/n/${c.nodeId}${hl}`;
  };
  const renderLine = (line: string, i: number) => (
    <div key={i}>
      {line.split(/(\[\d+(?:,\s*\d+)*\])/g).map((part, j) => {
        const m = /^\[(\d+(?:,\s*\d+)*)\]$/.exec(part);
        if (!m) return <span key={j}>{part}</span>;
        return m[1]!.split(',').map((x) => {
          const n = Number(x.trim());
          const href = linkFor(n);
          return href ? (
            <Link key={`${j}-${n}`} to={href} className="cite" title={byN.get(n)?.title}>
              {n}
            </Link>
          ) : null;
        });
      })}
    </div>
  );
  const modeLabel =
    r.mode === 'facts'
      ? t('zia.mode.facts')
      : r.mode === 'llm'
        ? t('zia.mode.llm', { model: r.model ?? t('zia.mode.llmFallback') })
        : r.mode === 'extractive'
          ? t('zia.mode.extractive')
          : '';
  return (
    <div className="answer glass">
      <div className="answer-head">
        <Sparkles size={15} /> <b>{r.question}</b>
        <button className="icon-btn" onClick={onClose} style={{ marginLeft: 'auto' }} aria-label={t('common.close')}>
          <X />
        </button>
      </div>
      <div className="answer-body">{r.answer.split('\n').map(renderLine)}</div>
      {r.citations.length > 0 && (
        <div className="answer-sources">
          {r.citations.map((c) => (
            <Link key={c.n} to={linkFor(c.n)!} className="source-chip">
              <span className="cite">{c.n}</span> {c.title}
            </Link>
          ))}
        </div>
      )}
      <AnswerMemory r={r} />
      {modeLabel && <div className="answer-mode">{modeLabel}</div>}
    </div>
  );
}

/** Under an answer, quietly: what Zia used from memory, and what it noted (confirm or forget). */
function AnswerMemory({ r }: { r: AskResult }) {
  const t = useT();
  const toast = useToast();
  const [done, setDone] = useState<ReadonlySet<string>>(new Set());
  const settle = useMutation({
    mutationFn: async ({ id, keep }: { id: string; keep: boolean }) => {
      if (keep) await api.updateMemory(id, { review: 'confirmed' });
      else await api.forgetMemory(id);
    },
    onMutate: ({ id }) => setDone((s) => new Set(s).add(id)),
    onSuccess: (_r, { keep }) => toast(keep ? t('memory.confirmedToast') : t('memory.forgotten')),
    onError: (e, { id }) => {
      setDone((s) => {
        const next = new Set(s);
        next.delete(id);
        return next;
      });
      toast(t('common.error', { message: (e as Error).message }));
    },
  });
  const used = r.memories ?? [];
  const noted = (r.noted ?? []).filter((m) => !done.has(m.id));
  if (!used.length && !noted.length) return null;
  return (
    <div className="answer-memory">
      {used.length > 0 && (
        <div>
          <span className="faint">{t('memory.used')}</span> {used.map((m) => m.text).join(' · ')}
        </div>
      )}
      {noted.map((m) => (
        <div key={m.id} className="answer-noted">
          <span className="faint">{t('memory.noted')}</span> {m.text}
          <button type="button" className="link-btn" onClick={() => settle.mutate({ id: m.id, keep: true })}>
            {t('memory.confirm')}
          </button>
          <button type="button" className="link-btn" onClick={() => settle.mutate({ id: m.id, keep: false })}>
            {t('memory.forget')}
          </button>
        </div>
      ))}
    </div>
  );
}

function dueLabel(task: TaskItem, t: ReturnType<typeof useT>): { text: string; cls: string } {
  if (!task.due) return { text: t('zia.feed.due.open'), cls: '' };
  const d = daysUntil(task.due);
  if (d < 0) return { text: t('zia.feed.due.overdue', { count: -d }), cls: 'today' };
  if (d === 0) return { text: t('zia.feed.due.today'), cls: 'today' };
  if (d === 1) return { text: t('zia.feed.due.tomorrow'), cls: 'soon' };
  return { text: d <= 7 ? t('zia.feed.due.inDays', { count: d }) : formatDate(task.due), cls: d <= 7 ? 'soon' : '' };
}

function FeedCard({ a }: { a: Attention }) {
  const t = useT();
  const drag = useDragState();
  const qc = useQueryClient();
  const toast = useToast();
  const [giro, setGiro] = useState<TaskItem | null>(null);
  const [letter, setLetter] = useState<{ title: string; text: string } | null>(null);
  // Done, snoozed or dismissed tasks leave the feed at once; an error brings them back.
  const { leaving, gone, remove, restore } = useLeaving();
  const update = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { done?: boolean; dismissed?: boolean; snoozeDays?: number } }) => api.updateTask(id, patch),
    onMutate: ({ id }) => remove(id),
    onError: (e, { id }) => {
      restore(id);
      toast(t('common.error', { message: (e as Error).message }));
    },
    onSuccess: (_r, v) => {
      toast(v.patch.done ? t('zia.feed.doneToast') : v.patch.snoozeDays ? t('zia.feed.snoozedToast') : t('zia.feed.dismissedToast'));
      void qc.invalidateQueries();
    },
  });
  const openLetter = async (t: TaskItem) => {
    if (!t.docId) return;
    const r = await api.cancellation(t.docId);
    setLetter({ title: t.title, text: r.letter });
  };
  const tasks = a.tasks.filter((x) => !gone.has(x.id));
  const total = tasks.length;
  return (
    <div className="glass card span-7 feed">
      <div className="card-head">
        <span className="ico">
          <Bell />
        </span>
        {t('zia.feed.title')}
        <span className="more">{total === 0 ? t('zia.feed.nothingOpen') : t('zia.feed.open', { count: total })}</span>
      </div>
      {total === 0 && <div className="feed-empty">{t('zia.feed.empty')}</div>}
      {BUCKETS.map(({ key, label }) => {
        const items = tasks.filter((t) => t.bucket === key);
        const movable = key === 'today' || key === 'week' || key === 'later';
        if (!items.length && !(movable && drag.mode === 'task')) return null;
        return (
          <FeedGroup key={key} bucket={key}>
            <div className="feed-label">
              {t(label)} <b>{items.length}</b>
            </div>
            {items.slice(0, key === 'later' || key === 'undated' ? 4 : 8).map((task) => {
              const Icon = KIND_ICON[task.kind as keyof typeof KIND_ICON] ?? Bell;
              const due = dueLabel(task, t);
              return (
                <TaskRowShell key={task.id} task={task} leaving={leaving.has(task.id)}>
                  <div className="ico-tile">
                    <Icon size={16} />
                  </div>
                  <div className="t">
                    {task.docId ? (
                      <Link to={`/n/${task.docId}`} className="task-title" draggable={false}>
                        {task.title}
                      </Link>
                    ) : (
                      task.title
                    )}
                    {task.docId && (
                      <Link to={`/n/${task.docId}`} className="m task-doc">
                        {task.docTitle ?? t('common.document')} →
                      </Link>
                    )}
                  </div>
                  <span className={`due ${due.cls}`} title={task.due ? t('zia.feed.dueOn', { date: formatDate(task.due) }) : undefined}>
                    {due.text}
                  </span>
                  <div className="task-actions">
                    <RescheduleButton task={task} />
                    {task.canPay && (
                      <button className="icon-btn" title={t('zia.feed.giro')} aria-label={t('zia.feed.giro')} onClick={() => setGiro(task)}>
                        <QrCode />
                      </button>
                    )}
                    {task.kind === 'cancel_review' && (
                      <button className="icon-btn" title={t('zia.feed.draftCancel')} aria-label={t('zia.feed.draftCancel')} onClick={() => void openLetter(task)}>
                        <FileSignature />
                      </button>
                    )}
                    <button className="icon-btn" title={t('zia.feed.snooze')} aria-label={t('zia.feed.snooze')} onClick={() => update.mutate({ id: task.id, patch: { snoozeDays: 1 } })}>
                      <AlarmClock />
                    </button>
                    <button className="icon-btn no" title={t('zia.feed.dismiss')} aria-label={t('zia.feed.dismiss')} onClick={() => update.mutate({ id: task.id, patch: { dismissed: true } })}>
                      <X />
                    </button>
                    <button className="icon-btn ok" title={t('zia.feed.done')} aria-label={t('zia.feed.done')} onClick={() => update.mutate({ id: task.id, patch: { done: true } })}>
                      <Check />
                    </button>
                  </div>
                </TaskRowShell>
              );
            })}
          </FeedGroup>
        );
      })}
      {drag.mode === 'task' && <DoneZone />}
      {giro && (
        <Modal onClose={() => setGiro(null)} title={giro.title}>
          <img src={`/api/nodes/${giro.docId}/girocode.svg`} alt="GiroCode" className="girocode" />
          <p className="answer-mode" style={{ textAlign: 'center', fontSize: 13 }}>
            {t('zia.feed.giroHint')}
          </p>
        </Modal>
      )}
      {letter && (
        <Modal onClose={() => setLetter(null)} title={t('zia.feed.letterTitle')}>
          <pre className="letter">{letter.text}</pre>
          <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
            <button
              className="btn"
              onClick={() => {
                void navigator.clipboard?.writeText(letter.text);
                toast(t('common.copied'));
              }}
            >
              <Copy /> {t('common.copy')}
            </button>
          </div>
          <p className="answer-mode" style={{ fontSize: 12 }}>{t('zia.feed.letterHint')}</p>
        </Modal>
      )}
    </div>
  );
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  return (
    <Portal>
      <div className="palette-backdrop" onMouseDown={onClose}>
        <div ref={ref} className="modal glass" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}>
          <div className="answer-head">
            <b>{title}</b>
            <button className="icon-btn" onClick={onClose} style={{ marginLeft: 'auto' }} aria-label={t('common.close')}>
              <X />
            </button>
          </div>
          {children}
        </div>
      </div>
    </Portal>
  );
}

function EventsCard({ a }: { a: Attention }) {
  const navigate = useNavigate();
  const t = useT();
  if (a.events.length === 0) return null;
  const fmt = (e: Attention['events'][number]) => {
    if (e.all_day) return formatDate(e.start);
    const d = new Date(e.start);
    const today = new Date().toDateString() === d.toDateString();
    return `${today ? t('zia.events.today') : formatWeekdayDate(d)} ${formatTime(d)}`;
  };
  return (
    <div className="glass card">
      <div className="card-head">
        <span className="ico">
          <CalendarClock />
        </span>
        {t('zia.events.title')}
      </div>
      <div className="glass-list">
        {a.events.slice(0, 6).map((e) => (
          <EventRow key={e.id} e={e} onOpen={() => navigate(`/n/${e.id}`)}>
            <span className="t">
              {e.title}
              <div className="m">
                {fmt(e)}
                {e.location ? ` · ${e.location}` : ''}
                {e.attendees ? ` · ${t('zia.events.attendees', { count: e.attendees })}` : ''}
              </div>
            </span>
            {e.notes > 0 && <span className="due">{t('zia.events.notes', { count: e.notes })}</span>}
          </EventRow>
        ))}
      </div>
    </div>
  );
}

function LedgerCard({ a }: { a: Attention }) {
  const navigate = useNavigate();
  const t = useT();
  const l = a.ledger;
  return (
    <div className="glass card">
      <div className="card-head">
        <span className="ico">
          <Wallet />
        </span>
        {t('zia.ledger.title')}
      </div>
      {l.items.length === 0 ? (
        <div className="feed-empty">{t('zia.ledger.empty')}</div>
      ) : (
        <>
          <div className="stat">
            <span className="value gradient-text"><CountUp value={l.monthlyTotal} format={eur} /></span>
            <span className="label">{t('zia.ledger.perMonth', { yearly: eur(l.yearlyTotal) })}</span>
          </div>
          <div className="glass-list">
            {l.items.slice(0, 5).map((i) => (
              <div key={i.nodeId} className="glass-row" onClick={() => navigate(`/n/${i.nodeId}`)} {...nodeDragProps({ id: i.nodeId, type: 'document', title: i.issuer ?? i.title })}>
                <span className="t">{i.issuer ?? i.title}</span>
                <span className="m">{eur(i.monthly)}</span>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ContractsCard({ a }: { a: Attention }) {
  const navigate = useNavigate();
  const t = useT();
  if (a.contracts.length === 0) return null;
  return (
    <div className="glass card">
      <div className="card-head">
        <span className="ico">
          <FileSignature />
        </span>
        {t('zia.contracts.title')}
      </div>
      <div className="glass-list">
        {a.contracts.slice(0, 4).map((c) => (
          <div key={c.nodeId} className="glass-row" onClick={() => navigate(`/n/${c.nodeId}`)} {...nodeDragProps({ id: c.nodeId, type: 'document', title: c.issuer ?? c.title })}>
            <span className="t">
              {c.issuer ?? c.title}
              <div className="m">
                {t('zia.contracts.cancelBy', { date: formatDate(c.cancelBy) })}
                {c.monthly ? ` · ${t('zia.contracts.perMonth', { amount: eur(c.monthly) })}` : ''}
              </div>
            </span>
            <span className={`due ${c.daysLeft !== null && c.daysLeft <= 14 ? 'today' : c.daysLeft !== null && c.daysLeft <= 30 ? 'soon' : ''}`}>
              {t('zia.contracts.daysLeft', { count: c.daysLeft ?? '–' })}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

const LINK_KINDS: Record<string, MessageKey> = {
  related: 'zia.links.kinds.related',
  mentions: 'zia.links.kinds.mentions',
  sender: 'zia.links.kinds.sender',
  in_case: 'zia.links.kinds.in_case',
  follows_up: 'zia.links.kinds.follows_up',
  same_entity: 'zia.links.kinds.same_entity',
};

function LinksCard({ a }: { a: Attention }) {
  const t = useT();
  const qc = useQueryClient();
  const review = useMutation({
    mutationFn: ({ id, ok }: { id: string; ok: boolean }) => api.reviewEdge(id, ok ? 'confirmed' : 'rejected'),
    onSuccess: () => void qc.invalidateQueries(),
  });
  const kindLabel = (kind: string) => (LINK_KINDS[kind] ? t(LINK_KINDS[kind]!) : kind);
  return (
    <div className="glass card span-12">
      <div className="card-head">
        <span className="ico">
          <LinkIcon />
        </span>
        {t('zia.links.title')}
        <Link to="/review" className="more">
          {t('zia.links.reviewAll')} <ArrowRight size={12} />
        </Link>
      </div>
      {a.links.length === 0 && <div className="feed-empty">{t('zia.links.empty')}</div>}
      <div className="glass-list">
        {a.links.map((l) => (
          <div key={l.id} className="link-row">
            <Link to={`/n/${l.src_id}`} className="link-node" {...nodeDragProps({ id: l.src_id, type: l.src_type, title: l.src_title })}>
              <NodeIcon type={l.src_type} size={14} /> <span className="link-t">{l.src_title}</span>
            </Link>
            <span className="link-rel">
              <span className="link-kind" title={kindLabel(l.kind)}>{kindLabel(l.kind)}</span>
              <Link to={`/n/${l.dst_id}`} className="link-node" {...nodeDragProps({ id: l.dst_id, type: l.dst_type, title: l.dst_title })}>
                <NodeIcon type={l.dst_type} size={14} /> <span className="link-t">{l.dst_title}</span>
              </Link>
            </span>
            <span className="m link-reason">
              {reasonLabel(l.evidence?.[0]?.reason ?? '')}
              {l.origin === 'agent' ? ` · ${t('zia.links.agent', { name: l.evidence?.[0]?.agent ?? '' })}` : ''}
            </span>
            <span className="link-actions">
              <button className="icon-btn ok" title={t('common.confirm')} aria-label={t('common.confirm')} onClick={() => review.mutate({ id: l.id, ok: true })}>
                <Check />
              </button>
              <button className="icon-btn no" title={t('common.wrong')} aria-label={t('common.wrong')} onClick={() => review.mutate({ id: l.id, ok: false })}>
                <X />
              </button>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function SystemCard({ d }: { d: DashboardData }) {
  const navigate = useNavigate();
  const t = useT();
  const roles: Array<[keyof DashboardData['models'], MessageKey]> = [
    ['llm', 'zia.system.roles.llm'],
    ['embed', 'zia.system.roles.embed'],
    ['ocr', 'zia.system.roles.ocr'],
    ['asr', 'zia.system.roles.asr'],
  ];
  const connected = roles.filter(([role]) => d.models[role].configured);
  return (
    <div className="glass card span-12">
      <div className="card-head">
        <span className="ico">
          <Cpu />
        </span>
        {t('zia.system.title')}
        <button type="button" className="more" onClick={() => navigate('/insights')}>
          {t('zia.system.insightsLink')} <ArrowRight size={12} />
        </button>
      </div>
      {/* One plain sentence instead of four jargon tiles. */}
      <p className="sys-status">
        <span className={`led ${connected.length ? 'on' : ''}`} aria-hidden="true" />
        {connected.length === 0
          ? t('zia.system.rulesOnly')
          : t('zia.system.connected', { list: connected.map(([, label]) => t(label)).join(', ') })}
        <button type="button" className="more" onClick={() => navigate('/admin')}>
          {t('zia.system.setup')} <ArrowRight size={12} />
        </button>
      </p>
      <div className="sys-line">
        <span>
          {t('zia.system.counts', {
            docs: (d.counts.document ?? 0) + (d.counts.note ?? 0),
            mails: d.counts.email ?? 0,
            orgs: d.counts.org ?? 0,
            people: d.counts.person ?? 0,
            tags: d.counts.tag ?? 0,
          })}
        </span>
        {d.reviewPending > 0 && (
          <button type="button" className="more" onClick={() => navigate('/review')}>
            {t('zia.system.reviewDecisions', { count: d.reviewPending })} <ArrowRight size={12} />
          </button>
        )}
      </div>
    </div>
  );
}

const BUCKET_LABEL: Record<'today' | 'week' | 'later', MessageKey> = {
  today: 'dnd.moveToday',
  week: 'dnd.moveWeek',
  later: 'dnd.moveLater',
};

/** A feed bucket; a task dropped on "today", "this week" or "later" gets that due date. */
function FeedGroup({ bucket, children }: { bucket: TaskItem['bucket']; children: React.ReactNode }) {
  const t = useT();
  const actions = useDropActions();
  const movable = bucket === 'today' || bucket === 'week' || bucket === 'later';
  const drop = useDropTarget(
    movable
      ? {
          node: (n) =>
            n.bucket && n.bucket !== bucket
              ? { label: t(BUCKET_LABEL[bucket]), run: () => actions.reschedule(n, dueForBucket(bucket), t(`zia.feed.buckets.${bucket}`)) }
              : null,
        }
      : null,
  );
  return (
    <div className={`feed-group b-${bucket} ${movable ? 'drop-target bucket-drop' : ''} ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      {children}
    </div>
  );
}

/** A task row: draggable (between buckets, onto domains, …) and a drop target for files and nodes. */
function TaskRowShell({ task, leaving, children }: { task: TaskItem; leaving?: boolean; children: React.ReactNode }) {
  const actions = useDropActions();
  const target = { id: task.id, type: 'task', title: task.title };
  const spec = actions.ontoNode(target);
  // A task dragged onto another task means nothing; the bucket around it takes that drop.
  const drop = useDropTarget({ ...spec, node: (n) => (n.bucket ? null : spec.node!(n)) });
  return (
    <div className={`task-row drop-target ${drop.over ? 'drop-over' : ''} ${leaving ? 'leaving' : ''}`} {...nodeDragProps({ ...target, bucket: task.bucket })} {...drop.props}>
      {children}
    </div>
  );
}

/** Appears while a task is dragged: drop it here to mark it done. */
function DoneZone() {
  const t = useT();
  const actions = useDropActions();
  const drop = useDropTarget({ node: (n) => (n.bucket ? { label: t('dnd.markDone'), run: () => actions.complete(n) } : null) });
  return (
    <div className={`done-zone drop-target ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      <CheckCircle2 /> {t('dnd.doneZone')}
    </div>
  );
}

/** The click alternative to dragging a task between buckets. */
function RescheduleButton({ task }: { task: TaskItem }) {
  const t = useT();
  const actions = useDropActions();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  const node = { id: task.id, type: 'task', title: task.title };
  return (
    <div className="menu-wrap" ref={ref}>
      <button className="icon-btn" title={t('dnd.reschedule')} aria-label={t('dnd.reschedule')} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <CalendarClock />
      </button>
      {open && (
        <div className="menu" role="menu">
          {(['today', 'week', 'later'] as const).map((b) => (
            <button
              key={b}
              role="menuitem"
              type="button"
              onClick={() => {
                setOpen(false);
                void actions.reschedule(node, dueForBucket(b), t(`zia.feed.buckets.${b}`));
              }}
            >
              {t(BUCKET_LABEL[b])}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** An upcoming appointment: opens on click, and takes files or nodes as notes for it. */
function EventRow({ e, onOpen, children }: { e: Attention['events'][number]; onOpen: () => void; children: React.ReactNode }) {
  const actions = useDropActions();
  const target = { id: e.id, type: 'event', title: e.title };
  const drop = useDropTarget(actions.ontoNode(target));
  return (
    <div
      className={`glass-row drop-target ${drop.over ? 'drop-over' : ''}`}
      role="link"
      tabIndex={0}
      onClick={onOpen}
      onKeyDown={(k) => k.key === 'Enter' && onOpen()}
      {...nodeDragProps(target)}
      {...drop.props}
    >
      {children}
    </div>
  );
}

/** The three busiest open cases (with open tasks), only when there are any. */
function ActiveCasesCard() {
  const t = useT();
  const { domain } = useDomain();
  const q = useQuery({ queryKey: ['cases', 'open', domain], queryFn: () => api.cases('open', domain), refetchInterval: 30_000 });
  const top = (q.data ?? []).filter((c) => c.openTasks > 0).sort((a, b) => (a.nextDue ?? '9999').localeCompare(b.nextDue ?? '9999')).slice(0, 3);
  // Hold the card's place while cases load, so the cards below do not jump.
  if (q.isPending) return <div className="glass card card-skeleton" aria-hidden="true" />;
  if (top.length === 0) return null;
  return (
    <div className="glass card">
      <div className="card-head">
        <span className="ico">
          <Briefcase />
        </span>
        {t('cases.active')}
        <Link to="/cases" className="more">
          {t('cases.all')} <ArrowRight size={12} />
        </Link>
      </div>
      <div className="glass-list">
        {top.map((c) => (
          <ActiveCaseRow key={c.id} c={c} />
        ))}
      </div>
    </div>
  );
}

function ActiveCaseRow({ c }: { c: import('../api').CaseSummary }) {
  const t = useT();
  const navigate = useNavigate();
  const actions = useDropActions();
  const drop = useDropTarget(actions.ontoCase({ id: c.id, type: 'case', title: c.title }));
  return (
    <div className={`glass-row drop-target ${drop.over ? 'drop-over' : ''}`} role="link" tabIndex={0} onClick={() => navigate(`/case/${c.id}`)} onKeyDown={(e) => e.key === 'Enter' && navigate(`/case/${c.id}`)} {...drop.props}>
      <span className="t">
        {c.title ?? t('common.untitled')}
        <div className="m">
          {t('cases.openTasks', { count: c.openTasks })}
          {c.nextDue ? ` · ${t('cases.nextDue', { date: formatDate(c.nextDue) })}` : ''}
        </div>
      </span>
      <CaseStatusChip status={c.status} />
    </div>
  );
}
