import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Briefcase,
  BriefcasePlus,
  Calendar,
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Hash,
  Layers,
  Link2,
  List,
  Network,
  Paperclip,
  Link as LinkIcon,
  QrCode,
  Pencil,
  RefreshCw,
  Sparkles,
  Tag,
  Trash,
  X,
} from 'lucide-react';
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { Link, Navigate, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { domainStyle, useDomain } from '../components/domain';
import { api, type EdgeView, type Field, type NodeDetail } from '../api';
import { useDropActions } from '../components/drop';
import { GraphMap } from '../components/GraphMap';
import { useFeature } from '../components/useMe';
import { Breadcrumb } from '../components/Breadcrumb';
import { LinkPicker } from '../components/LinkPicker';
import { useDeleteNode } from '../components/useDeleteNode';
import { VersionPanels } from '../components/VersionDiff';
import { SummaryEditor } from '../components/editor/SummaryEditor';
import { canPreview, DownloadLink, MailClassPanel, SecurityBanner } from '../components/MailSecurity';
import { DocumentViewer } from '../components/viewer/DocumentViewer';
import { FromNoteBanner, NoteAttachments } from '../components/NoteFiles';
import { iconFor, MoreMenu, NodeIcon, PageSkeleton, StatusPill, TitleField, Track, useToast } from '../components/ui';
import { nodeDragProps, useDropTarget } from '../lib/dnd';
import { invalidateNode } from '../lib/refs';
import { CaseDialog } from '../dash/actions';
import { currentLocale, useT } from '../i18n';
import { confidenceLabel, edgeLabel, fieldLabel, fieldValue, formatDate, formatLongDate, formatTime, originLabel, reasonLabel, relativeTime, typeLabel } from '../lib/format';
import { NodeSupertags } from '../supertags/NodeSupertags';
import { stApi } from '../supertags/api';

type Tab = 'content' | 'links' | 'debug';

export function NodePage() {
  const t = useT();
  const { id = '' } = useParams();
  const [tab, setTab] = useState<Tab>('content');
  const q = useQuery({
    queryKey: ['node', id],
    queryFn: () => api.node(id),
    refetchInterval: (query) => (query.state.data?.node.status === 'ingesting' ? 1200 : false),
  });

  if (q.error) return <div className="page"><div className="error-box">{(q.error as Error).message}</div></div>;
  if (!q.data) return <PageSkeleton />;
  // A case has its own page.
  if (q.data.node.type === 'case') return <Navigate to={`/case/${q.data.node.id}`} replace />;
  // Tags and topics have their own page too.
  if (q.data.node.type === 'tag' || q.data.node.type === 'topic') return <Navigate to={`/tag/${q.data.node.id}`} replace />;
  return <NodeView d={q.data} tab={tab} setTab={setTab} />;
}

function NodeView({ d, tab, setTab }: { d: NodeDetail; tab: Tab; setTab: (t: Tab) => void }) {
  const t = useT();
  const navigate = useNavigate();
  const actions = useDropActions();
  const target = { id: d.node.id, type: d.node.type, title: d.node.title };
  // The whole page is a drop target: files and nodes dropped anywhere on it attach to this node.
  const drop = useDropTarget(actions.ontoNode(target));
  const fileInput = useRef<HTMLInputElement>(null);
  const [linking, setLinking] = useState(false);
  const isEntity = ['topic', 'tag', 'person', 'org', 'domain', 'task'].includes(d.node.type);
  const TypeIcon = iconFor(d.node.type, d.node.content_kind ?? null);

  const isNote = d.node.type === 'note';
  const del = useDeleteNode({ returnTo: isNote ? '/notes' : '/inbox' });
  // Pipeline details only on request (?debug).
  const [params] = useSearchParams();
  const isOperator = params.has('debug');
  const [newCase, setNewCase] = useState(false);
  const links = d.connections ?? d.edges.length;
  // The summary is only worth a card when it is not just the start of the raw text again.
  const flat = (x: string) => x.replace(/\s+/g, ' ').trim();
  const realSummary = !!d.node.summary && !flat(d.pages.map((pg) => pg.text).join(' ')).startsWith(flat(d.node.summary).slice(0, 60));
  return (
    <div className={`page wide node-page drop-target ${drop.over ? 'drop-over page-drop' : ''}`} {...drop.props}>
      <Breadcrumb title={d.node.title ?? t('common.untitled')} fallback={isNote ? { label: t('nav.notes'), to: '/notes' } : { label: t('nav.inbox'), to: '/inbox' }} />
      <header className="page-head">
        <div className="page-head-row">
          <span className="page-icon">
            <TypeIcon />
          </span>
          <TitleEditor key={d.node.id} id={d.node.id} title={d.node.title ?? ''} placeholder={isNote ? t('editor.titlePlaceholder') : t('common.untitled')} />
        </div>
      </header>
      <div className="node-actions">
        <input
          ref={fileInput}
          type="file"
          multiple
          hidden
          onChange={(e) => {
            const files = [...(e.target.files ?? [])];
            if (files.length) void actions.ontoNode(target).files?.run(files);
            e.target.value = '';
          }}
        />
        <button type="button" className="btn ghost" onClick={() => navigate(`/?ask=${encodeURIComponent(t('dnd.askQuestion', { title: d.node.title ?? '' }))}`)}>
          <Sparkles /> {t('node.askZia')}
        </button>
        <button type="button" className="btn ghost" onClick={() => setLinking(true)}>
          <Link2 /> {t('node.linkTo')}
        </button>
        {/* A note is its editor; its links are one toggle away instead of a tab bar above the text. */}
        {isNote && (
          <button type="button" className={`btn ghost ${tab === 'links' ? 'on' : ''}`} aria-pressed={tab === 'links'} onClick={() => setTab(tab === 'links' ? 'content' : 'links')}>
            <Network /> {t('node.tabs.links')} <span className="faint tabular">({links})</span>
          </button>
        )}
        <MoreMenu
          items={[
            ...(!isEntity ? [{ icon: BriefcasePlus, label: t('node.newCase'), onSelect: () => setNewCase(true) }] : []),
            { icon: Paperclip, label: t('node.attach'), onSelect: () => fileInput.current?.click() },
            { icon: Network, label: t('node.openMap'), onSelect: () => navigate(`/map?n=${d.node.id}`) },
            { icon: Trash, label: t('node.delete'), danger: true, onSelect: () => del.mutate(d.node.id) },
          ]}
        />
      </div>
      {linking && <LinkPicker source={target} onClose={() => setLinking(false)} />}
      {newCase && <CaseDialog node={target} onClose={() => setNewCase(false)} />}
      <CaseBanner d={d} />
      <FromNoteBanner d={d} />
      <VersionPanels d={d} />
      <SecurityBanner d={d} />
      {d.node.type === 'event' && <EventPanel d={d} />}
      {d.node.type === 'email' && d.node.mail_class !== undefined && <MailClassPanel d={d} />}
      {isEntity && <Properties d={d} />}
      {isNote && <NoteMeta d={d} />}
      {isNote && <NoteAttachments d={d} />}

      {!isNote && (
      <Track className="tabs" role="tablist">
        {!isEntity && (
          <button role="tab" aria-selected={tab === 'content'} className={`tab ${tab === 'content' ? 'active' : ''}`} onClick={() => setTab('content')}>
            {t('node.tabs.content')}
          </button>
        )}
        <button role="tab" aria-selected={tab === 'links' || isEntity} className={`tab ${tab === 'links' || isEntity ? 'active' : ''}`} onClick={() => setTab('links')}>
          {t('node.tabs.links')} <span className="faint tabular">({links})</span>
        </button>
        {!isEntity && isOperator && (
          <button role="tab" aria-selected={tab === 'debug'} className={`tab ${tab === 'debug' ? 'active' : ''}`} onClick={() => setTab('debug')}>
            {t('node.tabs.debug')}
          </button>
        )}
      </Track>
      )}
      {isEntity || tab === 'links' ? (
        <Connections edges={d.edges} rootId={d.node.id} />
      ) : tab === 'debug' && isOperator ? (
        <Debug d={d} />
      ) : (
        <>
          {!isNote && <Properties d={d} />}
          {!isNote && (realSummary || PAGE_TYPES.includes(d.node.type)) && <SummaryEditor id={d.node.id} summary={realSummary ? (d.node.summary ?? '') : ''} />}
          <Content d={d} />
        </>
      )}
    </div>
  );
}

export function TitleEditor({ id, title, placeholder }: { id: string; title: string; placeholder: string }) {
  const t = useT();
  const [value, setValue] = useState(title);
  const qc = useQueryClient();
  useEffect(() => setValue(title), [title]);
  const save = useMutation({
    mutationFn: () => api.updateNode(id, { title: value }),
    onSuccess: () => invalidateNode(qc, id),
  });
  return (
    <TitleField
      value={value}
      placeholder={placeholder}
      label={t('inbox.columns.title')}
      onChange={setValue}
      onCommit={() => value !== title && save.mutate()}
      onEscape={() => setValue(title)}
    />
  );
}

function ReviewButtons({ onConfirm, onReject, review }: { onConfirm: () => void; onReject: () => void; review: string }) {
  const t = useT();
  if (review !== 'unreviewed') return null;
  return (
    <span className="actions">
      <button className="icon-btn ok" title={t('common.confirm')} aria-label={t('common.confirm')} onClick={onConfirm}>
        <Check />
      </button>
      <button className="icon-btn no" title={t('common.wrong')} aria-label={t('common.wrong')} onClick={onReject}>
        <X />
      </button>
    </span>
  );
}

function Properties({ d }: { d: NodeDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  // A confirmed or removed tag/topic shows (or goes) everywhere this node appears.
  const refresh = () => invalidateNode(qc, d.node.id);
  const edgeReview = useMutation({
    mutationFn: ({ id, verdict }: { id: string; verdict: 'confirmed' | 'rejected' }) => api.reviewEdge(id, verdict),
    onSuccess: (_r, v) => {
      toast(v.verdict === 'confirmed' ? t('node.confirmedToast') : t('node.removedToast'));
      void refresh();
    },
  });
  // Touch screens show a field's actions after a tap on the row.
  const [openField, setOpenField] = useState<string | null>(null);
  const fieldReview = useMutation({
    mutationFn: ({ id, verdict, value }: { id: string; verdict: 'confirmed' | 'rejected' | 'corrected'; value?: { text?: string; num?: number; date?: string } }) =>
      api.reviewField(id, verdict, value),
    onSuccess: () => void refresh(),
    onError: (e) => toast((e as Error).message),
  });

  const stTags = useQuery({ queryKey: ['node-supertags', d.node.id], queryFn: () => stApi.ofNode(d.node.id), enabled: d.node.type !== 'supertag' });
  const topics = d.edges.filter((e) => e.kind === 'about_topic' && e.direction === 'out');
  const tags = d.edges.filter((e) => e.kind === 'tagged_with' && e.direction === 'out');
  const people = d.edges.filter((e) => (e.kind === 'sender' || e.kind === 'recipient') && e.direction === 'out');

  const correct = (f: Field) => {
    const current = f.value_date ? f.value_date.slice(0, 10) : (f.value_text ?? f.value_num ?? '');
    const input = window.prompt(t('node.correctPrompt', { field: fieldLabel(f.key) }), String(current));
    if (input === null || input.trim() === '') return;
    const value = f.value_date ? { date: input.trim() } : f.value_num !== null ? { num: Number(input.replace(',', '.')) } : { text: input.trim() };
    fieldReview.mutate({ id: f.id, verdict: 'corrected', value });
  };

  const fieldRow = (f: Field) => (
    <div className={`prop ${openField === f.id ? 'open' : ''}`} key={f.id} onClick={() => setOpenField(f.id)}>
      <div className="prop-key" title={f.key}>
        <span className={`dot ${f.review}`} /> {fieldLabel(f.key)}
      </div>
      <div className="prop-value" title={`${originLabel(f.origin)} · ${confidenceLabel(f.confidence)}${f.evidence?.[0]?.quote ? ` · ${t('common.quote', { text: f.evidence[0].quote })}` : ''}`}>
        <span style={f.review === 'rejected' ? { textDecoration: 'line-through', opacity: 0.5 } : undefined}>{fieldValue(f)}</span>
        {f.review === 'corrected' && <span className="faint" style={{ fontSize: 12 }}>{t('node.corrected')}</span>}
        <span className="actions">
          {f.review === 'unreviewed' && (
            <>
              <button className="icon-btn ok" title={t('common.confirm')} aria-label={t('common.confirm')} onClick={() => fieldReview.mutate({ id: f.id, verdict: 'confirmed' })}>
                <Check />
              </button>
              <button className="icon-btn no" title={t('common.wrong')} aria-label={t('common.wrong')} onClick={() => fieldReview.mutate({ id: f.id, verdict: 'rejected' })}>
                <X />
              </button>
            </>
          )}
          <button className="icon-btn" title={t('node.correct')} aria-label={t('node.correct')} onClick={() => correct(f)}>
            <Pencil />
          </button>
        </span>
      </div>
    </div>
  );
  // A key an applied supertag shows (with its review) is not repeated in the grid; only a
  // differing unreviewed candidate for it stays, so it can still be decided.
  const shownBy = new Map<string, string | null>();
  for (const st of stTags.data ?? []) for (const f of st.fields) if (!shownBy.has(f.key)) shownBy.set(f.key, f.value?.fieldId ?? null);
  const gridFields = d.fields.filter((f) => !shownBy.has(f.key) || (f.review === 'unreviewed' && f.id !== shownBy.get(f.key)));
  // Fields that only repeat a value shown above (Betrag / Pro Monat / Wiederkehrend) fold away.
  const seen = new Set<string>();
  const primary: Field[] = [];
  const repeats: Field[] = [];
  for (const f of gridFields) {
    const v = `${fieldValue(f)}`;
    if (f.review !== 'rejected' && seen.has(v)) repeats.push(f);
    else {
      seen.add(v);
      primary.push(f);
    }
  }
  // "Alle n Felder bestätigen" counts exactly the unreviewed values on screen: grid rows and supertag rows.
  const unreviewed = [
    ...new Set([
      ...gridFields.filter((f) => f.review === 'unreviewed').map((f) => f.id),
      ...(stTags.data ?? []).flatMap((st) => st.fields.filter((f) => f.value?.review === 'unreviewed').map((f) => f.value!.fieldId)),
    ]),
  ];

  const pill = (e: EdgeView, cls: string) => (
    <span key={e.id} className={`pill ${cls} ${e.review}`} title={`${originLabel(e.origin)} · ${confidenceLabel(e.confidence)} · ${e.review}`}>
      <Link to={`/n/${e.other_id}`}>{e.other_title}</Link>
      {e.review === 'unreviewed' && (
        <>
          <span className="x" onClick={() => edgeReview.mutate({ id: e.id, verdict: 'confirmed' })}>
            <Check size={12} />
          </span>
          <span className="x" onClick={() => edgeReview.mutate({ id: e.id, verdict: 'rejected' })}>
            <X size={12} />
          </span>
        </>
      )}
    </span>
  );

  const isNote = d.node.type === 'note';
  const isEntityType = ['topic', 'tag', 'person', 'org', 'domain', 'task'].includes(d.node.type);
  // A document leads with what you act on; everything else waits behind "Alle Felder".
  const compact = !isNote && !isEntityType;
  const keyFields = compact ? KEY_FIELDS.map((k) => d.fields.find((f) => f.key === k && f.review !== 'rejected')).filter((f): f is Field => !!f) : [];
  const keyIds = new Set(keyFields.map((f) => f.id));
  const rest = primary.filter((f) => !keyIds.has(f.id));
  const hasIban = d.fields.some((f) => f.key === 'iban' && f.review !== 'rejected');

  const giro = hasIban && (
    <div className="prop">
      <div className="prop-key">
        <QrCode /> {t('node.props.pay')}
      </div>
      <div className="prop-value">
        <details className="giro">
          <summary>
            {t('node.props.showGiro')} <ChevronDown />
          </summary>
          <img src={`/api/nodes/${d.node.id}/girocode.svg`} alt="GiroCode" className="girocode" />
        </details>
      </div>
    </div>
  );
  // "Normal" is silent: the status only shows while processing or after an error.
  const status = d.node.status !== 'ready' && (
    <div className="prop">
      <div className="prop-key">
        <Clock /> {t('node.props.status')}
      </div>
      <div className="prop-value">
        <StatusPill status={d.node.status} />
        {d.node.error && <span className="faint" style={{ fontSize: 12 }}>{d.node.error}</span>}
      </div>
    </div>
  );
  const details = (
    <>
      {!isNote && <NodeSupertags nodeId={d.node.id} nodeType={d.node.type} />}
      <div className="prop">
        <div className="prop-key">
          <Calendar /> {t('node.props.date')}
        </div>
        <div className="prop-value">{formatDate(d.node.occurred_at)}</div>
      </div>
      {topics.length > 0 && (
        <div className="prop">
          <div className="prop-key">
            <Tag /> {t('node.props.topics')}
          </div>
          <div className="prop-value">{topics.map((e) => pill(e, 'topic'))}</div>
        </div>
      )}
      {!['tag', 'domain'].includes(d.node.type) && (
        <div className="prop">
          <div className="prop-key">
            <Hash /> {t('node.props.tags')}
          </div>
          <div className="prop-value">
            {tags.map((e) => (
              <TagDrop key={e.id} name={e.other_title ?? ''}>
                {pill(e, 'tag')}
              </TagDrop>
            ))}
            <AddTag nodeId={d.node.id} />
          </div>
        </div>
      )}
      {people.length > 0 && (
        <div className="prop">
          <div className="prop-key">
            <LinkIcon /> {t('node.props.people')}
          </div>
          <div className="prop-value">{people.map((e) => pill(e, 'person'))}</div>
        </div>
      )}
      {unreviewed.length > 1 && (
        <div className="prop">
          <div className="prop-key" />
          <div className="prop-value">
            <button type="button" className="btn sm" onClick={() => unreviewed.forEach((id) => fieldReview.mutate({ id, verdict: 'confirmed' }))}>
              <Check /> {t('node.confirmAllFields', { count: unreviewed.length })}
            </button>
          </div>
        </div>
      )}
      <div className="props fields-grid">{rest.map(fieldRow)}</div>
      {repeats.length > 0 && (
        <details className="more-fields">
          <summary>
            {t('node.moreFields', { count: repeats.length })} <ChevronDown />
          </summary>
          <div className="props fields-grid">{repeats.map(fieldRow)}</div>
        </details>
      )}
    </>
  );

  return (
    <div className="props">
      <DomainRow d={d} />
      {status}
      {compact ? (
        <>
          {keyFields.length > 0 && <div className="props fields-grid key-fields">{keyFields.map(fieldRow)}</div>}
          {giro}
          <details className="more-fields all-fields">
            <summary>
              {t('node.allFields', { count: rest.length + repeats.length })} <ChevronDown />
            </summary>
            <div className="props">{details}</div>
          </details>
        </>
      ) : (
        <>
          {giro}
          {details}
        </>
      )}
    </div>
  );
}

/** The facts a document page leads with: what it costs, when, from whom, and where to pay. */
const KEY_FIELDS = ['amount_gross', 'due_date', 'issuer', 'iban'];

/**
 * A note's properties folded into one line ("Privat · 02.12. · 2 Tags ▸"), so the editor sits
 * right under the title. A click opens the full properties; processing and errors always show.
 */
function NoteMeta({ d }: { d: NodeDetail }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const domain = d.edges.find((e) => e.kind === 'in_domain' && e.direction === 'out' && e.review !== 'rejected');
  const tags = d.edges.filter((e) => e.kind === 'tagged_with' && e.direction === 'out' && e.review !== 'rejected').length;
  const date = d.node.occurred_at ? new Date(d.node.occurred_at) : null;
  const parts = [
    domain?.other_title,
    date ? date.toLocaleDateString(currentLocale() === 'de' ? 'de-DE' : 'en-GB', { day: '2-digit', month: '2-digit' }) : null,
    tags ? t('node.tagsCount', { count: tags }) : null,
  ].filter(Boolean);
  return (
    <div className="note-meta">
      <button type="button" className="note-meta-line" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {d.node.status === 'ingesting' && <span className="status ingesting">{t('node.processing')}</span>}
        {d.node.status === 'failed' && <span className="status failed">{t('node.failed')}</span>}
        <span>{parts.length ? parts.join(' · ') : t('node.details')}</span>
        <ChevronRight className="chev" />
      </button>
      {open && <Properties d={d} />}
    </div>
  );
}

// The block editor (TipTap) is loaded on first use, not with the app shell.
const PageEditor = lazy(() => import('../components/editor/PageEditor').then((m) => ({ default: m.PageEditor })));

/** Types with a user page next to their original (design doc §16j); a note's page is its content. */
const PAGE_TYPES = ['document', 'email', 'transcript'];

function Content({ d }: { d: NodeDetail }) {
  const page =
    d.node.type === 'note' ? (
      <PageEditor key={d.node.id} nodeId={d.node.id} mode="note" />
    ) : PAGE_TYPES.includes(d.node.type) ? (
      <PageEditor key={d.node.id} nodeId={d.node.id} mode="document" workingCopy={['text', 'html', 'office', 'email'].includes(d.node.content_kind ?? '')} />
    ) : null;
  // The original (viewer or text) comes first; your own page on top of it follows.
  return (
    <>
      {d.node.type !== 'note' && <OriginalContent d={d} />}
      {page && <Suspense fallback={<div className="ed-loading faint">…</div>}>{page}</Suspense>}
    </>
  );
}

function OriginalContent({ d }: { d: NodeDetail }) {
  const t = useT();
  const [params] = useSearchParams();
  const hl = params.get('hl');
  const text = (
    <div>
      {d.pages.length === 0 && <div className="empty">{t('node.noText')}</div>}
      {d.pages.map((p, i) => (
        <div key={i}>
          {p.page !== undefined && d.pages.length > 1 && <div className="page-label">{t('node.pageN', { page: p.page })}</div>}
          <div className="doc-text">
            <HighlightedText text={p.text} needle={hl} />
          </div>
        </div>
      ))}
    </div>
  );
  // The viewer keeps risky files download-only (canPreview) and lays out the original next to the text.
  return <DocumentViewer d={d} hl={hl} text={text} />;
}

function Connections({ edges, rootId }: { edges: EdgeView[]; rootId: string }) {
  const t = useT();
  // Without the map feature (group setting) the links show as a list only.
  const mapOk = useFeature('map');
  const [view, setView] = useState<'map' | 'list'>(() => {
    try {
      return localStorage.getItem('zettra.linksView') === 'list' ? 'list' : 'map';
    } catch {
      return 'map';
    }
  });
  const pickView = (v: 'map' | 'list') => {
    setView(v);
    try {
      localStorage.setItem('zettra.linksView', v);
    } catch {
      /* storage blocked */
    }
  };
  const toggle = mapOk && (
    <Track className="segmented view-toggle" role="group" aria-label={t('node.tabs.links')}>
      <button type="button" className={view === 'map' ? 'on' : ''} aria-pressed={view === 'map'} onClick={() => pickView('map')}>
        <Network size={13} /> {t('node.viewMap')}
      </button>
      <button type="button" className={view === 'list' ? 'on' : ''} aria-pressed={view === 'list'} onClick={() => pickView('list')}>
        <List size={13} /> {t('node.viewList')}
      </button>
    </Track>
  );
  const qc = useQueryClient();
  const review = useMutation({
    mutationFn: ({ id, verdict }: { id: string; verdict: 'confirmed' | 'rejected' }) => api.reviewEdge(id, verdict),
    onSuccess: () => qc.invalidateQueries(),
  });
  const groups = useMemo(() => {
    const m = new Map<string, EdgeView[]>();
    for (const e of edges) {
      const label = edgeLabel(e.kind, e.direction);
      m.set(label, [...(m.get(label) ?? []), e]);
    }
    return [...m.entries()];
  }, [edges, t]);
  if (view === 'map' && mapOk)
    return (
      <div>
        {toggle}
        <GraphMap rootId={rootId} mapKey={`node-${rootId}`} className="map-embed" />
      </div>
    );
  if (edges.length === 0)
    return (
      <div>
        {toggle}
        <div className="empty">{t('node.noLinks')}</div>
      </div>
    );
  return (
    <div>
      {toggle}
      {groups.map(([label, list]) => (
        <div key={label}>
          <h3>
            {label} <span className="faint">{list.length}</span>
          </h3>
          <div className="rows panel">
            {list.map((e) => (
              <div key={e.id} className="row prop" style={e.review === 'rejected' ? { opacity: 0.45 } : undefined} {...nodeDragProps({ id: e.other_id, type: e.other_type, title: e.other_title })}>
                <NodeIcon type={e.other_type} />
                <Link to={`/n/${e.other_id}`} className="row-title" style={e.review === 'rejected' ? { textDecoration: 'line-through' } : undefined}>
                  {e.other_title ?? t('common.untitled')}
                </Link>
                <span className={`dot ${e.review}`} title={e.review} />
                <span className="row-meta" title={confidenceLabel(e.confidence)}>
                  {e.evidence?.[0]?.reason ? `${reasonLabel(e.evidence[0].reason)}${e.evidence[0].quote ? ` ${t('common.quote', { text: e.evidence[0].quote })}` : ''} · ` : ''}
                  {e.origin === 'agent' ? t('node.agent', { name: e.evidence?.[0]?.agent ?? '' }) : originLabel(e.origin)}
                </span>
                <ReviewButtons
                  review={e.review}
                  onConfirm={() => review.mutate({ id: e.id, verdict: 'confirmed' })}
                  onReject={() => review.mutate({ id: e.id, verdict: 'rejected' })}
                />
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function Debug({ d }: { d: NodeDetail }) {
  const t = useT();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const toast = useToast();
  const reprocess = useMutation({
    mutationFn: () => api.reprocess(d.node.id),
    onSuccess: () => {
      toast(t('node.reprocessing'));
      void qc.invalidateQueries();
    },
  });
  const del = useDeleteNode({ returnTo: '/inbox' });
  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 16, flexWrap: 'wrap' }}>
        <button className="btn" onClick={() => reprocess.mutate()}>
          <RefreshCw /> {t('node.reprocess')}
        </button>
        <button className="btn danger" onClick={() => del.mutate(d.node.id)}>
          <Trash /> {t('node.delete')}
        </button>
      </div>
      <div className="table-wrap panel">
        <div className="table-scroll">
      <table className="grid kv">
        <tbody>
          <tr><td className="muted">ID</td><td className="mono">{d.node.id}</td></tr>
          <tr><td className="muted">MIME</td><td className="mono">{d.node.mime ?? '—'} ({d.node.content_kind ?? '—'})</td></tr>
          <tr><td className="muted">Blob</td><td className="mono">{d.node.blob_sha256 ?? '—'}</td></tr>
          <tr><td className="muted">{t('node.meta.source')}</td><td className="mono">{d.node.source}{d.node.source_ref ? ` · ${d.node.source_ref}` : ''}</td></tr>
          <tr><td className="muted">{t('node.meta.language')}</td><td>{d.node.lang ?? '—'}</td></tr>
          <tr><td className="muted">{t('node.meta.chunks')}</td><td>{t('node.meta.chunksValue', { count: d.chunks.count, embedded: d.chunks.embedded })}</td></tr>
          <tr><td className="muted">{t('node.meta.updated')}</td><td>{relativeTime(d.node.updated_at)}</td></tr>
        </tbody>
      </table>
        </div>
      </div>
      <h3>{t('node.extractions')}</h3>
      {d.extractions.map((x) => (
        <details key={x.id} style={{ marginBottom: 8 }}>
          <summary>
            <b>{x.step}</b> <span className="faint">{x.step_version}</span> · <span className={`status ${x.status === 'succeeded' ? 'ready' : x.status === 'skipped' ? 'ingesting' : 'failed'}`}>{x.status}</span>{' '}
            <span className="faint">{x.model ?? ''} · {relativeTime(x.started_at)}</span>
            {x.error && <span style={{ color: 'var(--danger-ink)', marginLeft: 8 }}>{x.error}</span>}
          </summary>
          <pre className="json">{JSON.stringify(x.output, null, 2)}</pre>
        </details>
      ))}
      <h3>{t('node.rawProps')}</h3>
      <pre className="json">{JSON.stringify(d.node.props, null, 2)}</pre>
    </div>
  );
}

const DOMAIN_TYPES = ['document', 'email', 'note', 'task', 'event', 'transcript', 'case', 'canvas'];

function DomainRow({ d }: { d: NodeDetail }) {
  const t = useT();
  const { domains } = useDomain();
  const qc = useQueryClient();
  const toast = useToast();
  const current = d.edges.find((e) => e.kind === 'in_domain' && e.direction === 'out' && e.review !== 'rejected');
  const set = useMutation({
    mutationFn: (key: string) => api.setDomain(d.node.id, key),
    onSuccess: (r) => {
      toast(r.reclassified > 0 ? t('node.domain.rememberedN', { count: r.reclassified }) : t('node.domain.remembered'));
      void qc.invalidateQueries();
    },
  });
  if (!DOMAIN_TYPES.includes(d.node.type) || domains.length === 0) return null;
  const reason = current?.evidence?.map((e) => e.reason).filter((r): r is string => !!r).map(reasonLabel).join(' · ');
  return (
    <div className="prop">
      <div className="prop-key">
        <Layers /> {t('node.props.domain')}
      </div>
      <div className="prop-value">
        <div className="seg">
          {domains.map((dm) => {
            // Optimistic: the clicked domain lights up at once; an error falls back to the server state.
            const on = set.isPending ? set.variables === dm.key : current?.other_id === dm.id;
            return (
              <button key={dm.key} className={`domain-btn ${on ? 'on' : ''}`} aria-pressed={on} style={domainStyle(dm.key)} onClick={() => set.mutate(dm.key)}>
                {dm.title}
              </button>
            );
          })}
        </div>
        {current && (
          // One plain sentence; how sure Zia was and why is in the tooltip.
          <span className="faint" style={{ fontSize: 12 }} title={current.origin === 'user' ? undefined : `${confidenceLabel(current.confidence)}${reason ? ` · ${reason}` : ''}`}>
            {current.origin === 'user'
              ? t('node.domain.setByYou')
              : current.review === 'unreviewed'
                ? t('node.domain.sortedBy', { domain: current.other_title ?? '' })
                : t('node.domain.confirmed')}
          </span>
        )}
      </div>
    </div>
  );
}

/** Wraps the first occurrence of `needle` (whitespace-insensitive) in <mark> and scrolls to it. */
function HighlightedText({ text, needle }: { text: string; needle: string | null }) {
  const ref = useRef<HTMLElement>(null);
  const range = useMemo(() => {
    if (!needle) return null;
    const probe = needle.replace(/\s+/g, ' ').trim().slice(0, 60);
    if (probe.length < 6) return null;
    const flat = text.replace(/\s+/g, ' ');
    const idx = flat.toLowerCase().indexOf(probe.toLowerCase());
    if (idx < 0) return null;
    // Map back from the flattened index to the original string.
    let orig = 0;
    let flatPos = 0;
    while (flatPos < idx && orig < text.length) {
      if (/\s/.test(text[orig]!)) {
        while (orig < text.length && /\s/.test(text[orig]!)) orig++;
        flatPos++;
      } else {
        orig++;
        flatPos++;
      }
    }
    const end = Math.min(text.length, orig + Math.max(needle.length, 120));
    return [orig, end] as const;
  }, [text, needle]);
  useEffect(() => {
    if (range) ref.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [range]);
  if (!range) return <>{text}</>;
  return (
    <>
      {text.slice(0, range[0])}
      <mark ref={ref} className="cited">
        {text.slice(range[0], range[1])}
      </mark>
      {text.slice(range[1])}
    </>
  );
}

function EventPanel({ d }: { d: NodeDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [text, setText] = useState('');
  const p = d.node.props as { start?: string; end?: string; allDay?: boolean; location?: string | null; description?: string | null; url?: string | null };
  const add = useMutation({
    mutationFn: () => api.eventNote(d.node.id, text),
    onSuccess: () => {
      setText('');
      toast(t('node.event.noteSaved'));
      void qc.invalidateQueries();
    },
  });
  const when = (() => {
    if (!p.start) return '—';
    if (p.allDay) return formatDate(p.start);
    const s = new Date(p.start);
    const e = p.end ? new Date(p.end) : undefined;
    return t('node.event.when', { day: formatLongDate(s), time: `${formatTime(s)}${e ? `–${formatTime(e)}` : ''}` });
  })();
  const people = d.edges.filter((e) => e.kind === 'participant' && e.direction === 'out');
  const notes = d.edges.filter((e) => e.kind === 'notes_of' && e.direction === 'in' && e.review !== 'rejected');
  const mails = d.edges.filter((e) => e.kind === 'invitation_for' && e.direction === 'in');
  return (
    <div className="event-panel panel">
      <div className="event-when">
        <Calendar size={16} /> {when}
        {p.location && <span className="faint"> · {p.location}</span>}
      </div>
      {people.length > 0 && (
        <div className="event-people">
          {people.map((e) => (
            <Link key={e.id} to={`/n/${e.other_id}`} className="pill person">
              {e.other_title}
            </Link>
          ))}
        </div>
      )}
      {p.description && <div className="event-desc">{p.description}</div>}
      <h3>
        {t('node.event.notes')} {notes.length > 0 && <span className="faint">{notes.length}</span>}
      </h3>
      <div className="rows">
        {notes.map((n) => (
          <div key={n.id} className="row">
            <NodeIcon type={n.other_type} />
            <Link to={`/n/${n.other_id}`} className="row-title">
              {n.other_title}
            </Link>
            <span className="row-meta">
              {n.origin === 'user' ? t('node.event.linkedByYou') : t('node.event.auto', { reasons: n.evidence?.map((x) => reasonLabel(x.reason ?? '')).join(' · ') ?? '' })}
            </span>
            {n.review === 'unreviewed' && <ReviewButtonsInline id={n.id} />}
          </div>
        ))}
        {notes.length === 0 && <div className="empty" style={{ padding: '4px 0' }}>{t('node.event.noNotes')}</div>}
      </div>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (text.trim()) add.mutate();
        }}
        className="event-form"
      >
        <textarea
          className="field"
          style={{ flex: 1, minHeight: 60 }}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t('node.event.notePlaceholder')}
          aria-label={t('node.event.notePlaceholder')}
        />
        <button className="btn primary" disabled={!text.trim() || add.isPending}>
          {t('common.save')}
        </button>
      </form>
      {mails.length > 0 && (
        <>
          <h3>{t('node.event.invitation')}</h3>
          {mails.map((m) => (
            <Link key={m.id} to={`/n/${m.other_id}`} className="row">
              <NodeIcon type="email" /> <span className="row-title">{m.other_title}</span>
            </Link>
          ))}
        </>
      )}
    </div>
  );
}

function ReviewButtonsInline({ id }: { id: string }) {
  const t = useT();
  const qc = useQueryClient();
  const review = useMutation({
    mutationFn: (verdict: 'confirmed' | 'rejected') => api.reviewEdge(id, verdict),
    onSuccess: () => void qc.invalidateQueries(),
  });
  return (
    <>
      <button className="icon-btn ok" title={t('common.confirm')} aria-label={t('common.confirm')} onClick={() => review.mutate('confirmed')}>
        <Check />
      </button>
      <button className="icon-btn no" title={t('node.event.notBelong')} aria-label={t('node.event.notBelong')} onClick={() => review.mutate('rejected')}>
        <X />
      </button>
    </>
  );
}

/** A tag pill that takes drops: nodes get the tag, files are uploaded with it. */
function TagDrop({ name, children }: { name: string; children: React.ReactNode }) {
  const actions = useDropActions();
  const drop = useDropTarget(name ? actions.ontoTagName(name) : null);
  return (
    <span className={`drop-target tag-drop ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      {children}
    </span>
  );
}

/** Inline "+ Tag" field: tags this node by name (the tag is created if new). */
function AddTag({ nodeId }: { nodeId: string }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const add = useMutation({
    mutationFn: () => api.tagNode(nodeId, name.trim()),
    onSuccess: () => {
      setName('');
      setOpen(false);
      void invalidateNode(qc, nodeId);
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  if (!open)
    return (
      <button type="button" className="add-chip" onClick={() => setOpen(true)}>
        + {t('node.addTag')}
      </button>
    );
  return (
    <form
      className="add-tag"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) add.mutate();
      }}
    >
      <input
        className="field"
        autoFocus
        value={name}
        onChange={(e) => setName(e.target.value)}
        onBlur={() => !name.trim() && setOpen(false)}
        onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
        placeholder={t('node.addTagPlaceholder')}
        aria-label={t('node.addTag')}
      />
    </form>
  );
}

/** "Teil von Vorgang …": one line per case this node belongs to; each also takes drops for its case. */
function CaseBanner({ d }: { d: NodeDetail }) {
  const cases = d.edges.filter((e) => e.kind === 'in_case' && e.direction === 'out' && e.review !== 'rejected');
  if (cases.length === 0) return null;
  return (
    <div className="case-banners">
      {cases.map((e) => (
        <CaseBannerItem key={e.id} e={e} />
      ))}
    </div>
  );
}

function CaseBannerItem({ e }: { e: EdgeView }) {
  const t = useT();
  const actions = useDropActions();
  const drop = useDropTarget(actions.ontoCase({ id: e.other_id, type: 'case', title: e.other_title }));
  return (
    <Link to={`/case/${e.other_id}`} className={`case-banner drop-target ${e.review === 'unreviewed' ? 'unreviewed' : ''} ${drop.over ? 'drop-over' : ''}`} {...drop.props}>
      <Briefcase />
      <span>
        {t('cases.partOf')} <b>{e.other_title ?? t('common.untitled')}</b>
      </span>
      {e.review === 'unreviewed' && <span className="chip-tone thread">{t('cases.suggested')}</span>}
      <ChevronRight className="cb-arrow" />
    </Link>
  );
}
