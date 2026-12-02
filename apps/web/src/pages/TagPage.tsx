import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, FolderOpen, Hash, Plus, Search, Sparkles, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type FolderView, type TagDetail } from '../api';
import { Breadcrumb } from '../components/Breadcrumb';
import { useDropActions } from '../components/drop';
import { ResultRow } from '../components/ResultRow';
import { PageSkeleton, Track, useToast } from '../components/ui';
import { friendlyError } from '../components/useMe';
import { lookup, useT } from '../i18n';
import { useDropTarget } from '../lib/dnd';
import { folderUrl, searchUrl, sumsLabel, tagToken } from '../lib/tags';
import { TitleEditor } from './NodePage';

/**
 * A tag's own page (design §16k): name, the description that steers Zia's sorting, parent tag,
 * members filterable by year and type with an SQL sum, machine suggestions to accept or reject,
 * related tags, and bulk add/remove. Topics and free tags share it.
 */
export function TagPage() {
  const { id = '' } = useParams();
  const t = useT();
  const q = useQuery({ queryKey: ['tag', id], queryFn: () => api.tag(id) });
  if (q.error) return <div className="page"><div className="error-box">{(q.error as Error).message}</div></div>;
  if (!q.data) return <PageSkeleton />;
  return <TagView key={id} tag={q.data} t={t} />;
}

function TagView({ tag, t }: { tag: TagDetail; t: ReturnType<typeof useT> }) {
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [year, setYear] = useState<number | null>(null);
  const [type, setType] = useState<string | null>(null);
  const [sort, setSort] = useState<'desc' | 'asc'>('desc');
  const [limit, setLimit] = useState(100);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const base = useQuery({ queryKey: ['folder', 'tag', tag.id, sort, limit], queryFn: () => api.folder([tag.id], { tag: tag.id, sort, limit }), placeholderData: (prev) => prev });
  const narrowed = year !== null || type !== null;
  const filtered = useQuery({
    queryKey: ['folder', 'tag', tag.id, sort, year, type, limit],
    queryFn: () => api.folder([tag.id, ...(year ? [String(year)] : []), ...(type ? [`typ:${type}`] : [])], { tag: tag.id, sort, limit }),
    placeholderData: (prev) => prev,
    enabled: narrowed,
  });
  const view: FolderView | undefined = narrowed ? filtered.data : base.data;
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['tag', tag.id] });
    void qc.invalidateQueries({ queryKey: ['folder'] });
    void qc.invalidateQueries({ queryKey: ['topics'] });
  };
  const fail = (e: unknown) => toast(friendlyError(e) ?? t('common.error', { message: (e as Error).message }));
  const members = useMutation({
    mutationFn: (change: { add?: string[]; remove?: string[] }) => api.tagMembers(tag.id, change),
    onSuccess: (r) => {
      toast(r.removed ? t('tags.removedToast', { count: r.removed }) : t('tags.addedToast', { count: r.added }));
      setPicked(new Set());
      refresh();
    },
    onError: fail,
  });
  const review = useMutation({
    mutationFn: ({ id, verdict }: { id: string; verdict: 'confirmed' | 'rejected' }) => api.reviewEdge(id, verdict),
    onSuccess: refresh,
    onError: fail,
  });
  const actions = useDropActions();
  const drop = useDropTarget(actions.ontoNode({ id: tag.id, type: tag.type, title: tag.title }));
  const sums = view?.totals.sums ?? [];
  const segments = [tag.title.toLowerCase(), ...(year ? [String(year)] : []), ...(type ? [`typ:${type}`] : [])];
  const query = [tagToken(tag.title), ...(year ? [String(year)] : []), ...(type ? [`typ:${type}`] : [])].join(' ');

  return (
    <div className={`page wide tag-page drop-target ${drop.over ? 'drop-over page-drop' : ''}`} {...drop.props}>
      <Breadcrumb title={tag.title} fallback={{ label: t('folder.title'), to: '/ordner' }} />
      <header className="page-head">
        <div className="page-head-row">
          <span className="page-icon" style={tag.color ? { color: tag.color } : undefined}>
            <Hash />
          </span>
          <TitleEditor id={tag.id} title={tag.title} placeholder={t('tags.namePlaceholder')} />
        </div>
      </header>
      <div className="node-actions">
        <button type="button" className="btn ghost" onClick={() => navigate(searchUrl(query))}>
          <Search /> {t('tags.openInSearch')}
        </button>
        <button type="button" className="btn ghost" onClick={() => navigate(folderUrl(segments))}>
          <FolderOpen /> {t('tags.openAsFolder')}
        </button>
      </div>

      <Description tag={tag} onSaved={refresh} />

      <div className="props tag-props">
        <ParentPicker tag={tag} onSaved={refresh} />
        {tag.children.length > 0 && (
          <div className="prop">
            <div className="prop-key">{t('tags.children')}</div>
            <div className="prop-value">
              {tag.children.map((c) => (
                <Link key={c.id} className="pill tag" to={`/tag/${c.id}`}>
                  {c.title}
                </Link>
              ))}
            </div>
          </div>
        )}
        {(base.data?.tags.length ?? 0) > 0 && (
          <div className="prop">
            <div className="prop-key">{t('tags.related')}</div>
            <div className="prop-value">
              {base.data!.tags
                .filter((r) => !r.child)
                .slice(0, 8)
                .map((r) => (
                  <Link key={r.id} className="pill tag" to={`/tag/${r.id}`} title={t('tags.together', { count: r.count })}>
                    {r.title} <span className="faint tabular">{r.count}</span>
                  </Link>
                ))}
            </div>
          </div>
        )}
      </div>

      {tag.suggestions.length > 0 && (
        <section className="tag-section">
          <h2 className="section-title">
            <Sparkles /> {t('tags.suggestions', { count: tag.suggestions.length })}
            <button type="button" className="btn sm" onClick={() => tag.suggestions.forEach((s) => review.mutate({ id: s.id, verdict: 'confirmed' }))}>
              <Check /> {t('tags.acceptAll')}
            </button>
          </h2>
          <div className="results">
            {tag.suggestions.map((s) => (
              <ResultRow
                key={s.id}
                id={s.src}
                type={s.type}
                title={s.title ?? t('common.untitled')}
                date={s.occurred_at}
                onOpen={() => navigate(`/n/${s.src}`)}
                facts={<span title={s.evidence?.[0]?.hits?.join(', ')}>{reasonLabel(t, s.evidence?.[0]?.reason)}</span>}
                aside={
                  <span className="actions always">
                    <button type="button" className="icon-btn ok" title={t('common.confirm')} aria-label={t('common.confirm')} onClick={(e) => (e.preventDefault(), review.mutate({ id: s.id, verdict: 'confirmed' }))}>
                      <Check />
                    </button>
                    <button type="button" className="icon-btn no" title={t('common.wrong')} aria-label={t('common.wrong')} onClick={(e) => (e.preventDefault(), review.mutate({ id: s.id, verdict: 'rejected' }))}>
                      <X />
                    </button>
                  </span>
                }
              />
            ))}
          </div>
        </section>
      )}

      <section className="tag-section">
        <div className="tag-toolbar">
          <p className="meta-line tabular">
            {t('tags.entries', { count: view?.totals.count ?? 0 })}
            {sums.length > 0 && ` · ${year ? t('tags.sumYear', { year, sum: sumsLabel(sums) }) : t('tags.sum', { sum: sumsLabel(sums) })}`}
          </p>
          <Track className="segmented" role="group" aria-label={t('tags.sort')}>
            {(['desc', 'asc'] as const).map((s) => (
              <button key={s} type="button" className={sort === s ? 'on' : ''} aria-pressed={sort === s} onClick={() => setSort(s)}>
                {s === 'desc' ? t('tags.newest') : t('tags.oldest')}
              </button>
            ))}
          </Track>
        </div>
        {((base.data?.years.length ?? 0) > 1 || (base.data?.types.length ?? 0) > 0) && (
          <div className="chips facet-chips">
            {(base.data?.years ?? []).map((y) => (
              <button key={y.year} type="button" className={`chip ${year === y.year ? 'chip-on' : ''}`} aria-pressed={year === y.year} onClick={() => setYear(year === y.year ? null : y.year)}>
                {y.year} <b>{y.count}</b>
              </button>
            ))}
            {(base.data?.types ?? []).map((ty) => (
              <button key={ty.key} type="button" className={`chip ${type === ty.key ? 'chip-on' : ''}`} aria-pressed={type === ty.key} onClick={() => setType(type === ty.key ? null : ty.key)}>
                {docTypeLabel(ty.key)} <b>{ty.count}</b>
              </button>
            ))}
          </div>
        )}
        {picked.size > 0 && (
          <div className="bulk-bar">
            <span>{t('tags.selected', { count: picked.size })}</span>
            <button type="button" className="btn sm danger" onClick={() => members.mutate({ remove: [...picked] })}>
              <X /> {t('tags.removeFromTag')}
            </button>
            <button type="button" className="btn sm ghost" onClick={() => setPicked(new Set())}>
              {t('common.cancel')}
            </button>
          </div>
        )}
        <div className="results tag-members">
          {view?.items.map((i) => (
            <div key={i.id} className="member-row">
              <input
                type="checkbox"
                aria-label={t('tags.select', { title: i.title ?? t('common.untitled') })}
                checked={picked.has(i.id)}
                // A member through a sub-tag is removed there, on that tag's page.
                disabled={!!i.via}
                title={i.via ? t('tags.viaHint', { title: i.via.title }) : undefined}
                onChange={(e) => {
                  const next = new Set(picked);
                  if (e.target.checked) next.add(i.id);
                  else next.delete(i.id);
                  setPicked(next);
                }}
              />
              <ResultRow
                id={i.id}
                type={i.type}
                title={i.title ?? t('common.untitled')}
                date={i.occurredAt}
                meta={i.meta}
                onOpen={() => navigate(`/n/${i.id}`)}
                tabbable
                facts={
                  i.via ? (
                    <span className="faint">{t('tags.via', { title: i.via.title })}</span>
                  ) : i.review === 'unreviewed' ? (
                    <span className="faint">{t('tags.suggested')}</span>
                  ) : null
                }
              />
            </div>
          ))}
          {view && view.items.length === 0 && <div className="empty">{t('tags.noEntries')}</div>}
          {view && view.items.length < view.totals.count && (
            <button type="button" className="btn ghost load-more" onClick={() => setLimit((l) => l + 100)}>
              {t('common.loadMore', { count: view.totals.count - view.items.length })}
            </button>
          )}
        </div>
        <AddEntries onAdd={(ids) => members.mutate({ add: ids })} />
      </section>
    </div>
  );
}

const reasonLabel = (t: ReturnType<typeof useT>, reason?: string) =>
  reason === 'description keywords' || reason === 'description similarity' || reason === 'tag description' ? t('tags.byDescription') : t('tags.byZia');

export const docTypeLabel = (key: string) => lookup(`docTypes.${key}`) ?? key;

/** The description, edited in place; saving offers (or starts) the scan for matching entries. */
function Description({ tag, onSaved }: { tag: TagDetail; onSaved: () => void }) {
  const t = useT();
  const toast = useToast();
  const [value, setValue] = useState(tag.description);
  useEffect(() => setValue(tag.description), [tag.description]);
  const save = useMutation({ mutationFn: () => api.updateTag(tag.id, { description: value }), onSuccess: onSaved });
  const scan = useMutation({
    mutationFn: async () => {
      if (value !== tag.description) await api.updateTag(tag.id, { description: value });
      return api.scanTag(tag.id);
    },
    onSuccess: (r) => {
      toast(r.current ? t('tags.scanCurrent') : t('tags.scanQueued'));
      onSaved();
    },
    onError: (e) => toast(friendlyError(e) ?? (e as Error).message),
  });
  const scanned = tag.lastScan?.current && value === tag.description;
  return (
    <section className="tag-description">
      <label className="prop-key" htmlFor="tag-desc">
        {t('tags.description')}
      </label>
      <textarea
        id="tag-desc"
        className="note-input"
        rows={3}
        value={value}
        placeholder={t('tags.descriptionPlaceholder')}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => value !== tag.description && save.mutate()}
      />
      <div className="tag-description-foot">
        <span className="faint">{t('tags.descriptionHint')}</span>
        <button type="button" className="btn sm" disabled={!value.trim() || scan.isPending || !!scanned} onClick={() => scan.mutate()}>
          <Sparkles /> {scanned ? t('tags.scanned', { count: tag.lastScan?.output?.suggested ?? 0 }) : t('tags.findMatching')}
        </button>
      </div>
    </section>
  );
}

/** "Übergeordneter Tag": an explicit choice (invariant 14); cycles are refused by the server. */
function ParentPicker({ tag, onSaved }: { tag: TagDetail; onSaved: () => void }) {
  const t = useT();
  const toast = useToast();
  const all = useQuery({ queryKey: ['tags', 'all'], queryFn: () => api.tags('', 500) });
  // The tag itself and its descendants would make a cycle: not offered.
  const below = new Set([tag.id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const x of all.data ?? []) if (x.parentId && below.has(x.parentId) && !below.has(x.id)) (below.add(x.id), (grew = true));
  }
  const set = useMutation({
    mutationFn: (parentId: string | null) => api.updateTag(tag.id, { parentId }),
    onSuccess: onSaved,
    onError: (e) => toast(/less visible/.test((e as Error).message) ? t('tags.parentPersonal') : t('tags.parentCycle')),
  });
  return (
    <div className="prop">
      <label className="prop-key" htmlFor="tag-parent">
        {t('tags.parent')}
      </label>
      <div className="prop-value">
        <select id="tag-parent" className="field" value={tag.parentId ?? ''} onChange={(e) => set.mutate(e.target.value || null)}>
          <option value="">{t('tags.noParent')}</option>
          {(all.data ?? [])
            .filter((x) => !below.has(x.id))
            .map((x) => (
              <option key={x.id} value={x.id}>
                {x.title}
              </option>
            ))}
        </select>
      </div>
    </div>
  );
}

/** Bulk add: search, tick results, add them to the tag (as the user, confirmed). */
function AddEntries({ onAdd }: { onAdd: (ids: string[]) => void }) {
  const t = useT();
  const [q, setQ] = useState('');
  const [sent, setSent] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const r = useQuery({ queryKey: ['search', 'tag-add', sent], queryFn: () => api.search(sent), enabled: sent.length > 0 });
  const hits = (r.data?.hits ?? []).filter((h) => !['tag', 'topic'].includes(h.node.type));
  return (
    <details className="more-fields add-entries">
      <summary>
        <Plus /> {t('tags.addEntries')}
      </summary>
      <form
        className="add-entries-form"
        onSubmit={(e) => {
          e.preventDefault();
          setSent(q.trim());
          setPicked(new Set());
        }}
      >
        <input className="field" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('tags.addSearch')} aria-label={t('tags.addSearch')} />
        <button type="submit" className="btn sm ghost">
          <Search /> {t('nav.search')}
        </button>
      </form>
      {hits.length > 0 && (
        <>
          <div className="results">
            {hits.map((h) => (
              <label key={h.node.id} className="member-row pick">
                <input
                  type="checkbox"
                  checked={picked.has(h.node.id)}
                  onChange={(e) => {
                    const next = new Set(picked);
                    if (e.target.checked) next.add(h.node.id);
                    else next.delete(h.node.id);
                    setPicked(next);
                  }}
                />
                <span className="pick-title">{h.node.title ?? t('common.untitled')}</span>
              </label>
            ))}
          </div>
          <button type="button" className="btn sm" disabled={!picked.size} onClick={() => (onAdd([...picked]), setPicked(new Set()))}>
            <Plus /> {t('tags.addSelected', { count: picked.size })}
          </button>
        </>
      )}
    </details>
  );
}
