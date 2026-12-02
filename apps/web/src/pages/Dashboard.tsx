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
  History,
  NotebookPen,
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
import { DashActionsProvider, useDashActions, type ActionNode } from '../dash/actions';
import { DueChip } from '../dash/due';
import { CARD_TITLE, CardsProvider, DashCard, roving, useCards, type CardId } from '../dash/layout';
import { MailsCard } from '../dash/mails';
import { BUCKET_LABEL, RescheduleButton } from '../dash/reschedule';
import { LageChips } from '../dash/today';
import { dueKind, urgency } from '../lib/due';
import { useRefTitle } from '../lib/refs';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { api, type AskResult, type Attention, type Dashboard as DashboardData, type TaskItem } from '../api';
import { useDomain } from '../components/domain';
import { useDropActions } from '../components/drop';
import { MiniCalendar } from '../components/MiniCalendar';
import { useSoonDays } from '../components/ReminderFields';
import { CaseStatusChip } from '../components/cases';
import { canFollowUp, dueForBucket, nodeDragProps, useDragState, useDropTarget } from '../lib/dnd';
import { currentLocale, useT, type MessageKey } from '../i18n';
import { CountUp, MoreMenu, NodeIcon, Portal, useDialog, useLayer, useLeaving, useToast } from '../components/ui';
import { useNewNote } from '../components/editor/NewNote';
import { useFeature } from '../components/useMe';
import { daysUntil, formatDate, formatMoney, greeting, reasonLabel, relativeTime } from '../lib/format';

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
  const { domain } = useDomain();
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: api.dashboard, refetchInterval: 5000 });
  const att = useQuery({ queryKey: ['attention', domain], queryFn: () => api.attention(domain), refetchInterval: 5000 });
  const brief = useQuery({ queryKey: ['brief', domain], queryFn: () => api.brief(domain), refetchInterval: 30_000 });
  // Loaded with the rest, so the cases card never renders at a placeholder height first.
  const canAsk = useFeature('ask');
  const canCases = useFeature('cases');
  const cases = useQuery({ queryKey: ['cases', 'open', domain], queryFn: () => api.cases('open', domain), refetchInterval: 30_000, enabled: canCases });
  const speech = useSpeech();
  const cards = useCards();
  const t = useT();
  // Every card's data is in before the cards render, so none of them pushes another down.
  const recent = useQuery({ queryKey: ['recent', domain], queryFn: () => api.recent(domain), refetchInterval: 30_000 });
  const ready = att.data && dash.data && (!canCases || !cases.isPending) && !recent.isPending;
  return (
    <div className="zia">
      <div className="zia-inner">
        <header className="dash-head">
          <div className={`orb sm ${dash.data?.status.ingesting || speech.speaking ? 'busy' : ''}`} aria-hidden="true" />
          <h1>{dash.data?.userName ? t('zia.greetingName', { greeting: greeting(), name: dash.data.userName }) : t('zia.greetingPlain', { greeting: greeting() })}</h1>
          <LageChips a={att.data} d={dash.data} />
          {/* Rare tools wait behind "⋯": reading the briefing aloud and arranging the cards. */}
          <div className="dash-head-tools">
            {speech.speaking && (
              <button type="button" className="icon-btn" onClick={speech.stop} title={t('zia.stop')} aria-label={t('zia.stop')}>
                <Square />
              </button>
            )}
            {cards.editing ? (
              <button type="button" className="btn sm primary dash-custom" aria-pressed="true" onClick={() => cards.setEditing(false)}>
                <Check /> <span className="dash-tool-label">{t('dash.layout.done')}</span>
              </button>
            ) : (
              <MoreMenu
                items={[
                  ...(speech.supported && brief.data?.text ? [{ icon: Volume2, label: t('dash.lage.readAloud'), onSelect: () => speech.speak(brief.data!.text) }] : []),
                  { icon: SlidersHorizontal, label: t('dash.layout.customise'), onSelect: () => cards.setEditing(true) },
                ]}
              />
            )}
          </div>
        </header>
        {canAsk && <AskBox />}
        {cards.editing && <CustomiseBar />}
        {ready ? (
          <Bento a={att.data!} d={dash.data!} />
        ) : att.isError || dash.isError ? (
          <div className="glass card feed-empty dash-error" role="alert">
            {t('common.error', { message: ((att.error ?? dash.error) as Error).message })}
          </div>
        ) : (
          <div className="bento" aria-hidden="true">
            <div className="span-7 col">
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

/** On phones the start page opens with these; the rest wait behind "Mehr anzeigen". */
const PHONE_FIRST: CardId[] = ['feed', 'mails', 'recent']; // "continue where I left off" is one tap

function Bento({ a, d }: { a: Attention; d: DashboardData }) {
  const t = useT();
  const cards = useCards();
  const narrow = useNarrow(700);
  const [all, setAll] = useState(false);
  const shown = (ids: CardId[]) => (narrow && !all && !cards.editing ? ids.filter((id) => PHONE_FIRST.includes(id)) : ids);
  const render = (id: CardId) =>
    ({
      feed: <FeedCard a={a} />,
      mails: <MailsCard a={a} />,
      recent: <RecentCard />,
      contracts: <ContractsCard a={a} />,
      calendar: <MiniCalendar events={a.events} ahead={a.reminders.days} />,
      cases: <ActiveCasesCard />,
      ledger: <LedgerCard a={a} />,
      links: <LinksCard a={a} />,
      system: <SystemCard d={d} />,
    })[id];
  const main = shown(cards.column('main'));
  const side = shown(cards.column('side'));
  const hiddenOnPhone = narrow && !all && !cards.editing ? (['main', 'side', 'full'] as const).flatMap((c) => cards.column(c)).filter((id) => !PHONE_FIRST.includes(id)).length : 0;
  // A column the person emptied gives its width to the other.
  const one = !main.length || !side.length;
  return (
    <div className={`bento ${cards.editing ? 'editing' : ''}`}>
      {main.length > 0 && <div className={`${one ? 'span-12' : 'span-7'} col`}>{main.map((id) => <Fragment key={id}>{render(id)}</Fragment>)}</div>}
      {side.length > 0 && <div className={`${one ? 'span-12' : 'span-5'} col`}>{side.map((id) => <Fragment key={id}>{render(id)}</Fragment>)}</div>}
      {shown(cards.column('full')).map((id) => (
        <div key={id} className="span-12 col">
          {render(id)}
        </div>
      ))}
      {hiddenOnPhone > 0 && (
        <button type="button" className="btn ghost dash-more span-12" onClick={() => setAll(true)}>
          {t('dash.showMore')}
        </button>
      )}
    </div>
  );
}

/** "Anpassen": hidden cards come back from here; "Zurücksetzen" restores the default layout. */
function CustomiseBar() {
  const t = useT();
  const cards = useCards();
  return (
    <div className="customise" role="region" aria-label={t('dash.layout.customise')}>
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
      <button type="button" className="btn ghost" disabled={cards.isDefault} onClick={cards.reset}>
        <RotateCcw /> {t('dash.layout.reset')}
      </button>
      <button type="button" className="btn primary" onClick={() => cards.setEditing(false)}>
        <Check /> {t('dash.layout.done')}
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

/** A cited source under its current title (renamed after the answer → the chip follows). */
function LiveTitle({ id, fallback }: { id: string; fallback: string }) {
  return <>{useRefTitle(id) ?? fallback}</>;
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
          ? r.results?.length
            ? t('zia.mode.results')
            : t('zia.mode.extractive')
          : '';
  useLayer(true, onClose);
  return (
    <div className="answer glass pop" role="region" aria-label={r.question}>
      <div className="answer-head">
        <Sparkles size={15} /> <b>{r.question}</b>
        <button className="icon-btn" onClick={onClose} style={{ marginLeft: 'auto' }} aria-label={t('common.close')}>
          <X />
        </button>
      </div>
      {/* Without a model: what was found, as cards with their typed facts — not stitched quotes. */}
      {r.mode === 'extractive' && r.results?.length ? (
        <div className="answer-results">
          <div className="faint">{t('zia.found')}</div>
          {r.results.map((x) => (
            <Link key={x.nodeId} to={`/n/${x.nodeId}`} className="answer-card">
              <NodeIcon type={x.type} size={14} />
              <span className="t">{x.title}</span>
              <span className="m">
                {[x.amount != null ? eur(x.amount) : null, x.due ? t('zia.dueShort', { date: formatDate(x.due) }) : x.date ? formatDate(x.date) : null].filter(Boolean).join(' · ')}
              </span>
            </Link>
          ))}
        </div>
      ) : (
        <div className="answer-body">{r.answer.split('\n').map(renderLine)}</div>
      )}
      {r.citations.length > 0 && !(r.mode === 'extractive' && r.results?.length) && (
        <div className="answer-sources">
          {r.citations.map((c) => (
            <Link key={c.n} to={linkFor(c.n)!} className="source-chip">
              <span className="cite">{c.n}</span> <LiveTitle id={c.nodeId} fallback={c.title} />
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

/** Within a bucket the money and deadline matters lead: cancellation and payment first, then by date. */
const KIND_RANK: Record<string, number> = { cancel_review: 0, pay: 1, price_change: 2, respond: 3, sign: 3 };
const rankTasks = (xs: TaskItem[]) =>
  [...xs].sort((x, y) => {
    const ux = x.due ? urgency(dueKind(x.kind), daysUntil(x.due)) : '';
    const uy = y.due ? urgency(dueKind(y.kind), daysUntil(y.due)) : '';
    const level = (u: string) => (u === 'today' ? 0 : u === 'soon' ? 1 : 2);
    return level(ux) - level(uy) || (KIND_RANK[x.kind] ?? 9) - (KIND_RANK[y.kind] ?? 9) || (x.due ?? '9').localeCompare(y.due ?? '9');
  });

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
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  const cap = (key: TaskItem['bucket']) => (key === 'later' || key === 'undated' ? 3 : 6);
  const byBucket = (key: TaskItem['bucket']) => rankTasks(tasks.filter((x) => x.bucket === key));
  // The panel steps through the rows in the order they are shown.
  const list: ActionNode[] = BUCKETS.flatMap(({ key }) => byBucket(key)).map((x) => ({ id: x.id, type: 'task', title: x.title }));
  const firstId = list[0]?.id;
  return (
    <DashCard id="feed" icon={Bell} className="feed" count={t('zia.feed.open', { count: total })} empty={total === 0 && drag.mode !== 'task' ? t('dash.feed.empty') : undefined}>
      <div className="feed-list" onKeyDown={roving}>
      {BUCKETS.map(({ key, label }) => {
        const items = byBucket(key);
        const movable = key === 'today' || key === 'week' || key === 'later';
        if (!items.length && !(movable && drag.mode === 'task')) return null;
        return (
          <FeedGroup key={key} bucket={key}>
            <div className="feed-label">
              {t(label)} <b>{items.length}</b>
            </div>
            {(open.has(key) ? items : items.slice(0, cap(key))).map((task) => {
              const Icon = KIND_ICON[task.kind as keyof typeof KIND_ICON] ?? Bell;
              const node = list.find((n) => n.id === task.id)!;
              return (
                <TaskRowShell key={task.id} task={task} leaving={leaving.has(task.id)}>
                  <div className="ico-tile">
                    <Icon size={16} />
                  </div>
                  <button type="button" className="dash-row-main" data-rove tabIndex={task.id === firstId ? 0 : -1} draggable={false} onClick={() => actions.peek(node, list)} title={task.title}>
                    <span className="t">{task.title}</span>
                    {(task.docTitle || task.amount) && (
                      <span className="m">
                        {task.amount ? <span className="reason money">{eur(task.amount)}</span> : null}
                        {task.docTitle && <span className="m-text">{task.docTitle}</span>}
                      </span>
                    )}
                  </button>
                  {task.due ? <DueChip iso={task.due} kind={dueKind(task.kind)} /> : <span className="due quiet">{t('zia.feed.due.open')}</span>}
                  <span className="row-hover">
                    <RescheduleButton task={task} />
                    {task.canPay && (
                      <button className="icon-btn" tabIndex={-1} title={t('zia.feed.giro')} aria-label={t('zia.feed.giro')} onClick={() => setGiro(task)}>
                        <QrCode />
                      </button>
                    )}
                    {task.kind === 'cancel_review' && (
                      <button className="icon-btn" tabIndex={-1} title={t('zia.feed.draftCancel')} aria-label={t('zia.feed.draftCancel')} onClick={() => void openLetter(task)}>
                        <FileSignature />
                      </button>
                    )}
                    <button className="icon-btn" tabIndex={-1} title={t('zia.feed.snooze')} aria-label={t('zia.feed.snooze')} onClick={() => update.mutate({ id: task.id, patch: { snoozeDays: 1 } })}>
                      <AlarmClock />
                    </button>
                    <button className="icon-btn no" tabIndex={-1} title={t('zia.feed.dismiss')} aria-label={t('zia.feed.dismiss')} onClick={() => update.mutate({ id: task.id, patch: { dismissed: true } })}>
                      <X />
                    </button>
                  </span>
                  <button className="icon-btn row-ok" tabIndex={-1} title={t('zia.feed.done')} aria-label={t('zia.feed.done')} onClick={() => update.mutate({ id: task.id, patch: { done: true } })}>
                    <Check />
                  </button>
                </TaskRowShell>
              );
            })}
            {!open.has(key) && items.length > cap(key) && (
              <button type="button" className="cal-more more-btn" onClick={() => setOpen((o) => new Set(o).add(key))}>
                {t('dash.mails.more', { count: items.length - cap(key) })}
              </button>
            )}
          </FeedGroup>
        );
      })}
      </div>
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
  const list: ActionNode[] = l.items.slice(0, 5).map((i) => ({ id: i.nodeId, type: 'document', title: i.title }));
  return (
    <DashCard id="ledger" icon={Wallet} count={t('dash.ledger.count', { count: l.items.length, yearly: eur(l.yearlyTotal) })} empty={l.items.length === 0 ? t('dash.ledger.empty') : undefined}>
      <div className="stat">
        <span className="value gradient-text">
          <CountUp value={l.monthlyTotal} format={eur} />
        </span>
        <span className="label">{t('dash.ledger.perMonth')}</span>
      </div>
      <div className="glass-list" onKeyDown={roving}>
        {l.items.slice(0, 5).map((i, n) => (
          <button key={i.nodeId} type="button" className="glass-row" data-rove tabIndex={n === 0 ? 0 : -1} onClick={() => actions.peek({ id: i.nodeId, type: 'document', title: i.title }, list)} {...nodeDragProps({ id: i.nodeId, type: 'document', title: i.issuer ?? i.title })}>
            <span className="t">{i.issuer ?? i.title}</span>
            <span className="m">{eur(i.monthly)}</span>
          </button>
        ))}
      </div>
    </DashCard>
  );
}

function ContractsCard({ a }: { a: Attention }) {
  const actions = useDashActions();
  const t = useT();
  const soon = a.contracts.filter((c) => (c.daysLeft ?? 99) <= 14).length;
  const shown = a.contracts.slice(0, 4);
  const list: ActionNode[] = shown.map((c) => ({ id: c.nodeId, type: 'document', title: c.title }));
  return (
    <DashCard
      id="contracts"
      icon={FileSignature}
      count={soon ? t('dash.contracts.soon', { count: soon }) : t('dash.contracts.count', { count: a.contracts.length })}
      empty={a.contracts.length === 0 ? t('dash.contracts.empty') : undefined}
    >
      <div className="glass-list" onKeyDown={roving}>
        {shown.map((c, n) => (
          <div key={c.nodeId} className="dash-row plain-row" {...nodeDragProps({ id: c.nodeId, type: 'document', title: c.issuer ?? c.title })}>
            <button type="button" className="dash-row-main" data-rove tabIndex={n === 0 ? 0 : -1} onClick={() => actions.peek(list[n]!, list)} title={c.title ?? undefined}>
              <span className="t">{c.issuer ?? c.title}</span>
              <span className="m">
                {t('zia.contracts.cancelBy', { date: formatDate(c.cancelBy) })}
                {c.monthly ? ` · ${t('zia.contracts.perMonth', { amount: eur(c.monthly) })}` : ''}
              </span>
            </button>
            {c.cancelBy && <DueChip iso={c.cancelBy} kind="cancel" />}
          </div>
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
      count={t('dash.links.count', { count: a.links.length })}
      empty={a.links.length === 0 ? t('dash.links.empty') : undefined}
      more={
        <Link to="/review" className="more">
          {t('zia.links.reviewAll')} <ArrowRight size={12} />
        </Link>
      }
    >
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
  const quarantined = d.status.quarantined ?? 0;
  return (
    <DashCard
      id="system"
      icon={Cpu}
      count={ingesting ? t('dash.system.ingesting', { count: ingesting }) : failed ? t('dash.system.failed', { count: failed }) : quarantined ? t('dash.system.quarantined', { count: quarantined }) : t('dash.system.ready')}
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
        {quarantined > 0 && (
          <button type="button" className="more" onClick={() => navigate('/quarantine')}>
            {t('dash.system.quarantined', { count: quarantined })} <ArrowRight size={12} />
          </button>
        )}
      </div>
    </DashCard>
  );
}


/** A feed bucket; a task dropped on "today", "this week" or "later" gets that due date. */
function FeedGroup({ bucket, children }: { bucket: TaskItem['bucket']; children: React.ReactNode }) {
  const t = useT();
  const actions = useDropActions();
  const soonDays = useSoonDays();
  const movable = bucket === 'today' || bucket === 'week' || bucket === 'later';
  const drop = useDropTarget(
    movable
      ? {
          node: (n) => {
            const when = t(`zia.feed.buckets.${bucket}`);
            if (n.bucket) return n.bucket !== bucket ? { label: t(BUCKET_LABEL[bucket]), run: () => actions.reschedule(n, dueForBucket(bucket, soonDays), when) } : null;
            // A mail, document or note dropped here becomes a follow-up due in that bucket.
            return canFollowUp(n) ? { label: t('dnd.followUpBucket', { when }), run: () => actions.followUp(n, dueForBucket(bucket, soonDays), when) } : null;
          },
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
    <div className={`task-row drop-target ${drop.over ? 'drop-over' : ''} ${leaving ? 'leaving' : ''}`} {...nodeDragProps({ ...target, bucket: task.bucket, due: task.due })} {...drop.props}>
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

/** "Zuletzt bearbeitet": notes and documents by last edit, so yesterday's note is one click away. */
function RecentCard() {
  const t = useT();
  const { domain } = useDomain();
  const newNote = useNewNote();
  const q = useQuery({ queryKey: ['recent', domain], queryFn: () => api.recent(domain), refetchInterval: 30_000 });
  const items = q.data ?? [];
  return (
    <DashCard
      id="recent"
      icon={History}
      empty={q.data && items.length === 0 ? t('dash.recent.empty') : undefined}
      more={
        <>
          <button type="button" className="icon-btn" title={t('notes.new')} aria-label={t('notes.new')} disabled={newNote.busy} onClick={newNote.create}>
            <NotebookPen />
          </button>
          <Link to="/notes" className="more">
            {t('dash.recent.all')} <ArrowRight size={12} />
          </Link>
        </>
      }
    >
      <div className="glass-list">
        {items.map((n) => (
          <Link key={n.id} to={`/n/${n.id}`} className="glass-row recent-row" {...nodeDragProps({ id: n.id, type: n.type, title: n.title })}>
            <NodeIcon type={n.type} size={14} />
            <span className="t">{n.title || t('common.untitled')}</span>
            <time className="m" dateTime={n.editedAt}>
              {relativeTime(n.editedAt)}
            </time>
          </Link>
        ))}
      </div>
    </DashCard>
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
      count={t('dash.cases.count', { count: q.data?.length ?? 0 })}
      empty={q.data && top.length === 0 ? t('dash.cases.empty') : undefined}
      more={
        <Link to="/cases" className="more">
          {t('cases.all')} <ArrowRight size={12} />
        </Link>
      }
    >
      <div className="glass-list">
        {top.map((c) => (
          <ActiveCaseRow key={c.id} c={c} />
        ))}
      </div>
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
