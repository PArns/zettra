import { useQueryClient } from '@tanstack/react-query';
import { ChevronRight } from 'lucide-react';
import { useMemo } from 'react';
import { Link } from 'react-router-dom';
import type { CaseDetail, NodeDetail } from '../api';
import { useT, type MessageKey } from '../i18n';
import { previousPath } from '../lib/trail';

const PAGE_LABEL: Record<string, MessageKey> = {
  '/': 'nav.zia',
  '/inbox': 'nav.inbox',
  '/notes': 'nav.notes',
  '/review': 'nav.review',
  '/calendar': 'nav.calendar',
  '/cases': 'nav.cases',
  '/map': 'nav.map',
  '/search': 'nav.search',
  '/memory': 'nav.memory',
};

type Crumb = { label: string; to?: string };

/**
 * A breadcrumb built from where the user actually came from, ending with the current title.
 * `fallback` is used on a fresh load (no previous page).
 */
export function Breadcrumb({ title, fallback }: { title: string; fallback: Crumb }) {
  const t = useT();
  const qc = useQueryClient();
  const crumbs = useMemo<Crumb[]>(() => {
    const prev = previousPath();
    if (!prev) return [fallback];
    const [path] = prev.split('?');
    const node = path?.match(/^\/n\/([^/]+)/)?.[1];
    if (node) {
      const d = qc.getQueryData<NodeDetail>(['node', node]);
      if (!d) return [fallback];
      const own = { label: d.node.title ?? t('common.untitled'), to: prev };
      return d.node.type === 'topic' ? [{ label: t('nav.topics') }, own] : [own];
    }
    const kase = path?.match(/^\/case\/([^/]+)/)?.[1];
    if (kase) {
      const c = qc.getQueryData<CaseDetail>(['case', kase]);
      return [{ label: t('nav.cases'), to: '/cases' }, { label: c?.title ?? t('cases.one'), to: prev }];
    }
    const key = PAGE_LABEL[path ?? ''];
    return key ? [{ label: t(key), to: prev }] : [fallback];
    // The trail is read once per page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <nav className="breadcrumb" aria-label={t('nav.breadcrumb')}>
      {crumbs.map((c, i) => (
        <span key={i} className="crumb">
          {c.to ? <Link to={c.to}>{c.label}</Link> : <span>{c.label}</span>}
          <ChevronRight size={14} aria-hidden="true" />
        </span>
      ))}
      <span className="crumb-current" aria-current="page">
        {title}
      </span>
    </nav>
  );
}
