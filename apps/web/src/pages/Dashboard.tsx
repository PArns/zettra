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
import { Eye, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { Fragment, useEffect, useRef, useState } from 'react';
import { DashActionsProvider, useDashActions } from '../dash/actions';
import { EventsCard } from '../dash/events';
import { CARD_TITLE, CardsProvider, DashCard, useCards, type CardId } from '../dash/layout';
import { MailsCard } from '../dash/mails';
import { TodayStrip } from '../dash/today';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type AskResult, type Attention, type Dashboard as DashboardData, type TaskItem } from '../api';
import { useDomain } from '../components/domain';
import { useDropActions } from '../components/drop';
import { MiniCalendar } from '../components/MiniCalendar';
import { CaseStatusChip } from '../components/cases';
import { dueForBucket, nodeDragProps, useDragState, useDropTarget } from '../lib/dnd';
import { currentLocale, useT, type MessageKey } from '../i18n';
import { CountUp, NodeIcon, Portal, useDialog, useLeaving, useToast } from '../components/ui';
import { daysUntil, formatDate, formatMoney, greeting, reasonLabel } from '../lib/format';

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
  return (
    <DashActionsProvider>
      <CardsProvider>
        <DashboardView />
      </CardsProvider>
    </DashActionsProvider>
  );
}

function DashboardView() {
  const { domain, domains } = useDomain();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 5000 });
  const att = useQuery({ queryKey: ['attention', domain], queryFn: () => api.attention(domain), refetchInterval: 5000 });
  const brief = useQuery({ queryKey: ['brief', domain], queryFn: () => api.brief(domain), refetchInterval: 30_000 });
  const speech = useSpeech();
  const cards = useCards();
  const domainTitle = domains.find((d) => d.key === domain)?.title;
  const t = useT();
  const [briefOpen, setBriefOpen] = useState(false);

  const sub = brief.data ? brief.data.lines.slice(1).join(' ') : t('zia.moment');
  return (
    <div className="zia">
      <div className="zia-inner">
        <header className="dash-head">
          <div className={`orb sm ${dash.data?.status.ingesting || speech.speaking ? 'busy' : ''}`} aria-hidden="true" />
          <div className="dash-hello">
            <h1>{dash.data?.userName ? t('zia.greetingName', { greeting: greeting(), name: dash.data.userName }) : t('zia.greetingPlain', { greeting: greeting() })}</h1>
            <button type="button" className={`dash-brief ${briefOpen ? 'open' : ''}`} aria-expanded={briefOpen} onClick={() => setBriefOpen((o) => !o)} title={briefOpen ? undefined : t('dash.briefMore')}>
              {domainTitle && <span className="domain-badge">{domainTitle}</span>} {sub}
            </button>
          </div>
          <div className="dash-head-tools">
            {speech.supported && brief.data && (
              <button
                type="button"
                className="icon-btn"
                onClick={() => (speech.speaking ? speech.stop() : speech.speak(brief.data!.text))}
                title={speech.speaking ? t('zia.stop') : t('zia.readAloudTitle')}
                aria-label={speech.speaking ? t('zia.stop') : t('zia.readAloudTitle')}
                aria-pressed={speech.speaking}
              >
                {speech.speaking ? <Square /> : <Volume2 />}
              </button>
            )}
            <button type="button" className={`btn sm ${cards.editing ? 'primary' : 'ghost'}`} aria-pressed={cards.editing} title={t('dash.layout.customise')} onClick={() => cards.setEditing(!cards.editing)}>
              {cards.editing ? <Check /> : <SlidersHorizontal />} <span className="dash-tool-label">{cards.editing ? t('dash.layout.done') : t('dash.layout.customise')}</span>
            </button>
          </div>
        </header>
        <AskBox />
        <TodayStrip a={att.data} d={dash.data} />
        {cards.editing && <CustomiseBar />}
        {att.data && dash.data ? (
          <Bento a={att.data} d={dash.data} />
        ) : att.isError || dash.isError ? (
          <div className="glass card feed-empty dash-error" role="alert">
            {t('common.error', { message: ((att.error ?? dash.error) as Error).message })}
          </div>
        ) : (
          <div className="bento" aria-hidden="true">
            <div className="span-7 col">
              <div className="glass card card-skeleton" />
              <div className="glass card card-skeleton" />
            </div>
            <div className="span-5 col">
              <div className="glass card card-skeleton" />
              <div className="glass card card-skeleton" />
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Bento({ a, d }: { a: Attention; d: DashboardData }) {
  const cards = useCards();
  const render = (id: CardId) =>
    ({
      feed: <FeedCard a={a} />,
      mails: <MailsCard a={a} />,
      contracts: <ContractsCard a={a} />,
      events: <EventsCard a={a} />,
      calendar: <MiniCalendar />,
      cases: <ActiveCasesCard />,
      ledger: <LedgerCard a={a} />,
      links: <LinksCard a={a} />,
      system: <SystemCard d={d} />,
    })[id];
  const main = cards.column('main');
  const side = cards.column('side');
  // A column the person emptied gives its width to the other.
  const one = !main.length || !side.length;
  return (
    <div className={`bento ${cards.editing ? 'editing' : ''}`}>
      {main.length > 0 && <div className={`${one ? 'span-12' : 'span-7'} col`}>{main.map((id) => <Fragment key={id}>{render(id)}</Fragment>)}</div>}
      {side.length > 0 && <div className={`${one ? 'span-12' : 'span-5'} col`}>{side.map((id) => <Fragment key={id}>{render(id)}</Fragment>)}</div>}
      {cards.column('full').map((id) => (
        <div key={id} className="span-12 col">
          {render(id)}
        </div>
      ))}
    </div>
  );
}

/** "Anpassen": hidden cards come back from here; "Zurücksetzen" restores the default layout. */
function CustomiseBar() {
  const t = useT();
  const cards = useCards();
  return (
    <div className="glass card customise" role="region" aria-label={t('dash.layout.customise')}>
      <span className="customise-hint">{t('dash.layout.hint')}</span>
      <span className="customise-hidden">
        {cards.hidden.length === 0 ? (
          <span className="faint">{t('dash.layout.noneHidden')}</span>
        ) : (
          cards.hidden.map((id) => (
            <button key={id} type="button" className="chip" onClick={() => cards.setHidden(id, false)} title={t('dash.layout.show')}>
              <Eye size={14} /> {t(CARD_TITLE[id])}
            </button>
          ))
        )}
      </span>
      <button type="button" className="btn sm ghost" disabled={cards.isDefault} onClick={cards.reset}>
        <RotateCcw /> {t('dash.layout.reset')}
      </button>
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
  const [focused, setFocused] = useState(false);
  return (
    <div className="ask-wrap">
      <form
        {...drop.props}
        className={`ask glass drop-target ${drop.over ? 'drop-over' : ''}`}
        onSubmit={(e) => {
          e.preventDefault();
          submit(q);
        }}
      >
        <Search />
        <input
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          placeholder={narrow ? t('zia.askPlaceholderShort') : t('zia.askPlaceholder')}
          aria-label={t('zia.askPlaceholderShort')}
        />
        <button type="submit" disabled={askM.isPending}>
          <Sparkles size={16} /> {askM.isPending ? t('zia.thinking') : t('zia.ask')}
        </button>
      </form>
      {/* Overlays under the bar: suggestions while it has focus, the answer once there is one. Neither pushes the page. */}
      {askM.data ? (
        <AnswerCard r={askM.data} onClose={() => askM.reset()} />
      ) : (
        focused &&
        !q && (
          <div className="ask-hints pop">
            {HINTS.map((h) => (
              <button key={h} type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => submit(t(h))}>
                {t(h)}
              </button>
            ))}
          </div>
        )
      )}
    </div>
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
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="answer glass pop" role="region" aria-label={r.question}>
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
  const actions = useDashActions();
  const tasks = a.tasks.filter((x) => !gone.has(x.id));
  const total = tasks.length;
  return (
    <DashCard id="feed" icon={Bell} className="feed" count={total === 0 ? t('zia.feed.nothingOpen') : t('zia.feed.open', { count: total })}>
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
                    <button type="button" className="task-title" draggable={false} onClick={() => actions.peek(task.docId ? { id: task.docId, type: 'document', title: task.docTitle } : { id: task.id, type: 'task', title: task.title })}>
                      {task.title}
                    </button>
                    {task.docId && (
                      <button type="button" className="m task-doc" onClick={() => actions.peek({ id: task.docId!, type: 'document', title: task.docTitle })}>
                        {task.docTitle ?? t('common.document')} →
                      </button>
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
    </DashCard>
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

function LedgerCard({ a }: { a: Attention }) {
  const actions = useDashActions();
  const t = useT();
  const l = a.ledger;
  return (
    <DashCard id="ledger" icon={Wallet} count={l.items.length ? t('dash.ledger.count', { amount: eur(l.monthlyTotal) }) : undefined}>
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
              <button key={i.nodeId} type="button" className="glass-row" onClick={() => actions.peek({ id: i.nodeId, type: 'document', title: i.title })} {...nodeDragProps({ id: i.nodeId, type: 'document', title: i.issuer ?? i.title })}>
                <span className="t">{i.issuer ?? i.title}</span>
                <span className="m">{eur(i.monthly)}</span>
              </button>
            ))}
          </div>
        </>
      )}
    </DashCard>
  );
}

function ContractsCard({ a }: { a: Attention }) {
  const actions = useDashActions();
  const t = useT();
  const soon = a.contracts.filter((c) => (c.daysLeft ?? 99) <= 30).length;
  return (
    <DashCard id="contracts" icon={FileSignature} count={a.contracts.length === 0 ? t('dash.contracts.none') : soon ? t('dash.contracts.soon', { count: soon }) : t('dash.contracts.count', { count: a.contracts.length })}>
      {a.contracts.length === 0 && <div className="feed-empty">{t('dash.contracts.empty')}</div>}
      <div className="glass-list">
        {a.contracts.slice(0, 4).map((c) => (
          <button key={c.nodeId} type="button" className="glass-row" onClick={() => actions.peek({ id: c.nodeId, type: 'document', title: c.title })} {...nodeDragProps({ id: c.nodeId, type: 'document', title: c.issuer ?? c.title })}>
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
          </button>
        ))}
      </div>
    </DashCard>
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
    <DashCard
      id="links"
      icon={LinkIcon}
      count={a.links.length ? t('dash.links.count', { count: a.links.length }) : undefined}
      more={
        <Link to="/review" className="more">
          {t('zia.links.reviewAll')} <ArrowRight size={12} />
        </Link>
      }
    >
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
    </DashCard>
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
  const ingesting = d.status.ingesting ?? 0;
  const failed = d.status.failed ?? 0;
  return (
    <DashCard
      id="system"
      icon={Cpu}
      count={ingesting ? t('dash.system.ingesting', { count: ingesting }) : failed ? t('dash.system.failed', { count: failed }) : t('dash.system.ready')}
      more={
        <button type="button" className="more" onClick={() => navigate('/insights')}>
          {t('zia.system.insightsLink')} <ArrowRight size={12} />
        </button>
      }
    >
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
    </DashCard>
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

/** The three busiest open cases (with open tasks), only when there are any. */
function ActiveCasesCard() {
  const t = useT();
  const { domain } = useDomain();
  const q = useQuery({ queryKey: ['cases', 'open', domain], queryFn: () => api.cases('open', domain), refetchInterval: 30_000 });
  const top = (q.data ?? []).filter((c) => c.openTasks > 0).sort((a, b) => (a.nextDue ?? '9999').localeCompare(b.nextDue ?? '9999')).slice(0, 3);
  return (
    <DashCard
      id="cases"
      icon={Briefcase}
      count={q.data ? t('dash.cases.count', { count: q.data.length }) : undefined}
      more={
        <Link to="/cases" className="more">
          {t('cases.all')} <ArrowRight size={12} />
        </Link>
      }
    >
      {/* Hold the rows' place while cases load, so the cards below do not jump. */}
      {q.isPending ? (
        <div className="skeleton dash-rows-skel" aria-hidden="true" />
      ) : top.length === 0 ? (
        <div className="feed-empty">{t('dash.cases.empty')}</div>
      ) : (
        <div className="glass-list">
          {top.map((c) => (
            <ActiveCaseRow key={c.id} c={c} />
          ))}
        </div>
      )}
    </DashCard>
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
