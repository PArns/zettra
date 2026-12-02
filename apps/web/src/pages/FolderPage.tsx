import { useQuery } from '@tanstack/react-query';
import { ArrowLeftRight, CalendarDays, FileText, Folder, FolderTree, Hash, Search, X } from 'lucide-react';
import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { api, type FolderFacet, type FolderView } from '../api';
import { useDropActions } from '../components/drop';
import { ResultRow } from '../components/ResultRow';
import { PageHeader } from '../components/ui';
import { useT } from '../i18n';
import { nodeDragProps, useDropTarget } from '../lib/dnd';
import { folderUrl, searchUrl, sumsLabel } from '../lib/tags';
import { docTypeLabel } from './TagPage';

/**
 * Tags as virtual folders (design §16k): `/ordner/arzt/2025` and `/ordner/2025/arzt` are the same
 * set — the AND of the path's facets, read by the same filter engine as the search. Each level
 * offers what still narrows the set (child tags first, co-occurring tags, years, types) and lists
 * its entries with the SQL sum. The root is the tag overview: drop a tag on another to nest it.
 */
export function FolderPage() {
  const t = useT();
  const navigate = useNavigate();
  const splat = useParams()['*'] ?? '';
  const segments = splat
    .split('/')
    .filter(Boolean)
    .map((s) => {
      try {
        return decodeURIComponent(s);
      } catch {
        return s;
      }
    });
  const [more, setMore] = useState({ path: splat, n: 0 });
  const extra = more.path === splat ? more.n : 0;
  const limit = (segments.length ? 100 : 20) + extra;
  const q = useQuery({ queryKey: ['folder', 'path', ...segments, limit], queryFn: () => api.folder(segments, { limit }), placeholderData: (prev) => prev });
  const v = q.data;
  const path = v?.path ?? [];
  const segs = path.map((p) => p.segment);
  const go = (next: string[]) => navigate(folderUrl(next));
  const open = (seg: string) => go([...segs, seg]);
  const root = segments.length === 0;
  const query = path.map((p) => (p.kind === 'tag' ? (/\s/.test(p.segment) ? `#"${p.segment}"` : `#${p.segment}`) : p.kind === 'type' ? p.segment : p.token)).join(' ');

  return (
    <div className="page wide folder-page">
      <PageHeader icon={FolderTree} kicker={t('nav.workspace')} title={t('folder.title')} lead={root ? t('folder.lead') : undefined} />
      <nav className="folder-path" aria-label={t('folder.path')}>
        <Link to="/ordner" className="crumb-root">
          <Folder /> {t('folder.all')}
        </Link>
        {path.map((p, i) => (
          <span key={p.segment} className="folder-crumb">
            {i > 0 && (
              <button type="button" className="icon-btn swap" title={t('folder.swap')} aria-label={t('folder.swap')} onClick={() => go(swap(segs, i))}>
                <ArrowLeftRight />
              </button>
            )}
            <span className={`chip facet-${p.kind}`}>
              <FacetIcon f={p} />
              <button type="button" className="chip-link" onClick={() => go(segs.slice(0, i + 1))}>
                {facetTitle(p)}
              </button>
              <button type="button" className="chip-x" title={t('folder.remove', { name: facetTitle(p) })} aria-label={t('folder.remove', { name: facetTitle(p) })} onClick={() => go(segs.filter((_, j) => j !== i))}>
                <X />
              </button>
            </span>
          </span>
        ))}
      </nav>
      {v && !root && (
        <div className="folder-totals">
          <span className="tabular">
            {t('tags.entries', { count: v.totals.count })}
            {v.totals.sums.length > 0 && ` · ${t('tags.sum', { sum: sumsLabel(v.totals.sums) })}`}
          </span>
          <button type="button" className="btn sm ghost" onClick={() => navigate(searchUrl(query))}>
            <Search /> {t('tags.openInSearch')}
          </button>
          {path.length === 1 && path[0]!.kind === 'tag' && path[0]!.ids?.[0] && (
            <Link className="btn sm ghost" to={`/tag/${path[0]!.ids[0]}`}>
              <Hash /> {t('folder.tagPage')}
            </Link>
          )}
        </div>
      )}
      {v && <Facets v={v} root={root} open={open} />}
      {v && v.items.length > 0 && (
        <section className="tag-section">
          <h2 className="section-title">{root ? t('folder.recent') : t('folder.entries')}</h2>
          <div className="results">
            {v.items.map((i) => (
              <ResultRow key={i.id} id={i.id} type={i.type} title={i.title ?? t('common.untitled')} date={i.occurredAt} meta={i.meta} onOpen={() => navigate(`/n/${i.id}`)} tabbable />
            ))}
          </div>
          {v.items.length < v.totals.count && (
            <button type="button" className="btn ghost load-more" onClick={() => setMore({ path: splat, n: extra + 100 })}>
              {t('common.loadMore', { count: v.totals.count - v.items.length })}
            </button>
          )}
        </section>
      )}
      {v && !root && v.items.length === 0 && <div className="empty">{t('tags.noEntries')}</div>}
    </div>
  );
}

const swap = (segs: string[], i: number) => segs.map((s, j) => (j === i ? segs[i - 1]! : j === i - 1 ? segs[i]! : s));

function facetTitle(f: FolderFacet): string {
  return f.kind === 'type' ? docTypeLabel(f.key) : f.title;
}

function FacetIcon({ f }: { f: FolderFacet }) {
  return f.kind === 'tag' ? <Hash /> : f.kind === 'period' ? <CalendarDays /> : <FileText />;
}

function Facets({ v, root, open }: { v: FolderView; root: boolean; open: (seg: string) => void }) {
  const t = useT();
  return (
    <div className="folder-facets">
      {v.tags.length > 0 && (
        <section>
          <h2 className="section-title">{root ? t('folder.tags') : t('folder.narrowTags')}</h2>
          <div className="folder-grid">
            {v.tags.map((tag) => (
              <TagTile key={tag.id} tag={tag} onOpen={() => open(tag.segment)} />
            ))}
          </div>
        </section>
      )}
      {v.years.length > 0 && (
        <section>
          <h2 className="section-title">{t('folder.years')}</h2>
          <div className="folder-grid">
            {v.years.map((y) => (
              <button key={y.year} type="button" className="folder-tile" onClick={() => open(String(y.year))}>
                <CalendarDays /> <span className="folder-name">{y.year}</span> <span className="count">{y.count}</span>
              </button>
            ))}
          </div>
        </section>
      )}
      {v.types.length > 0 && (
        <section>
          <h2 className="section-title">{t('folder.types')}</h2>
          <div className="folder-grid">
            {v.types.map((ty) => (
              <button key={ty.key} type="button" className="folder-tile" onClick={() => open(`typ:${ty.key}`)}>
                <FileText /> <span className="folder-name">{docTypeLabel(ty.key)}</span> <span className="count">{ty.count}</span>
              </button>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}

/** A tag folder: opens a level deeper; entries dropped on it get the tag, a tag dropped on it nests. */
function TagTile({ tag, onOpen }: { tag: FolderView['tags'][number]; onOpen: () => void }) {
  const actions = useDropActions();
  const drop = useDropTarget(actions.ontoNode({ id: tag.id, type: tag.type, title: tag.title }));
  return (
    <button
      type="button"
      className={`folder-tile drop-target ${tag.child ? 'child' : ''} ${drop.over ? 'drop-over' : ''}`}
      title={tag.title}
      onClick={onOpen}
      {...drop.props}
      {...nodeDragProps({ id: tag.id, type: tag.type, title: tag.title })}
    >
      <Folder /> <span className="folder-name">{tag.title}</span> <span className="count">{tag.count}</span>
    </button>
  );
}
