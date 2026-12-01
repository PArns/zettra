import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Check, GitCompareArrows, History, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { api, type EdgeView, type NodeDetail, type VersionDiff as Diff } from '../api';
import { intlLocale, useT } from '../i18n';
import { confidenceLabel, fieldLabel, formatDate, formatMoney } from '../lib/format';
import { useToast } from './ui';

const MONEY = new Set(['monthly_cost', 'recurring_amount', 'price_old', 'price_new']);

function show(key: string, v: string | number | null): string {
  if (v === null || v === undefined || v === '') return '—';
  if (MONEY.has(key) && !Number.isNaN(Number(v))) return formatMoney(Number(v));
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v)) return formatDate(v);
  return String(v);
}

/** Change in percent for a price, signed ("+12,5 %"). */
function pct(key: string, from: string | number | null, to: string | number | null): string | null {
  if (!MONEY.has(key)) return null;
  const a = Number(from);
  const b = Number(to);
  if (!a || Number.isNaN(a) || Number.isNaN(b)) return null;
  const r = (b - a) / a;
  return `${r > 0 ? '+' : ''}${new Intl.NumberFormat(intlLocale(), { style: 'percent', maximumFractionDigits: 1 }).format(r)}`;
}

/**
 * "Änderungen gegenüber Vorversion" on the newer document: changed facts old → new, sentences
 * added and removed, a link to the previous version, and confirm/reject of the machine's link.
 * On the older document a line points to its newer version.
 */
export function VersionPanels({ d }: { d: NodeDetail }) {
  const prev = d.edges.find((e) => e.kind === 'follows_up' && e.direction === 'out' && e.review !== 'rejected' && e.evidence?.[0]?.changes);
  const newer = d.edges.filter((e) => e.kind === 'follows_up' && e.direction === 'in' && e.review !== 'rejected');
  return (
    <>
      {newer.map((e) => (
        <NewerLine key={e.id} e={e} />
      ))}
      {prev && <DiffPanel e={prev} />}
    </>
  );
}

function NewerLine({ e }: { e: EdgeView }) {
  const t = useT();
  return (
    <Link to={`/n/${e.other_id}`} className="case-banner version-banner">
      <History />
      <span>
        {t('diff.newer')} <b>{e.other_title ?? t('common.untitled')}</b>
      </span>
      <ArrowRight className="cb-arrow" />
    </Link>
  );
}

function DiffPanel({ e }: { e: EdgeView }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const ev = e.evidence![0]! as Partial<Diff>;
  const changes = ev.changes ?? [];
  const review = useMutation({
    mutationFn: (verdict: 'confirmed' | 'rejected') => api.reviewEdge(e.id, verdict),
    onSuccess: (_r, v) => {
      toast(v === 'confirmed' ? t('node.confirmedToast') : t('node.removedToast'));
      void qc.invalidateQueries();
    },
  });
  return (
    <section className={`diff-panel panel ${e.review === 'unreviewed' ? 'unreviewed' : ''}`}>
      <header className="diff-head">
        <GitCompareArrows />
        <h3 className="diff-title">{t('diff.title')}</h3>
        <Link to={`/n/${e.other_id}`} className="diff-prev">
          {t('diff.previous')} <b>{e.other_title ?? t('common.untitled')}</b>
        </Link>
        {e.review === 'unreviewed' ? (
          <span className="diff-review">
            <span className="faint">{t('diff.machine', { conf: confidenceLabel(e.confidence) })}</span>
            <button type="button" className="icon-btn ok" title={t('diff.confirm')} aria-label={t('diff.confirm')} onClick={() => review.mutate('confirmed')}>
              <Check />
            </button>
            <button type="button" className="icon-btn no" title={t('diff.reject')} aria-label={t('diff.reject')} onClick={() => review.mutate('rejected')}>
              <X />
            </button>
          </span>
        ) : (
          <span className="chip-tone success">{t('node.domain.confirmed')}</span>
        )}
      </header>
      {changes.length > 0 && (
        <div className="diff-facts">
          {changes.map((c) => {
            const p = pct(c.key, c.from, c.to);
            const dir = c.direction ?? (Number(c.to) > Number(c.from) ? 'up' : Number(c.to) < Number(c.from) ? 'down' : undefined);
            return (
              <div key={c.key} className={`diff-fact ${dir ?? ''}`}>
                <span className="diff-key">{fieldLabel(c.key)}</span>
                <span className="diff-vals">
                  <del>{show(c.key, c.from)}</del>
                  <ArrowRight size={14} />
                  <ins>{show(c.key, c.to)}</ins>
                  {p && <span className="diff-pct">{p}</span>}
                </span>
              </div>
            );
          })}
        </div>
      )}
      {((ev.added?.length ?? 0) > 0 || (ev.removed?.length ?? 0) > 0) && (
        <div className="diff-text">
          {(ev.removed ?? []).map((s, i) => (
            <p key={`r${i}`} className="diff-line del">
              <span aria-hidden="true">−</span>
              <del>{s}</del>
            </p>
          ))}
          {(ev.added ?? []).map((s, i) => (
            <p key={`a${i}`} className="diff-line ins">
              <span aria-hidden="true">+</span>
              <ins>{s}</ins>
            </p>
          ))}
        </div>
      )}
      {typeof ev.overlap === 'number' && <p className="small-note">{t('diff.overlap', { pct: confidenceLabel(ev.overlap) })}</p>}
    </section>
  );
}
