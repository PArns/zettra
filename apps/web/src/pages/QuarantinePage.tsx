import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, Copy, FileArchive, RefreshCw, ShieldCheck, ShieldOff, Trash } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api, type QuarantineItem } from '../api';
import { PageHeader, PageSkeleton, useToast } from '../components/ui';
import { intlLocale, useT, type MessageKey } from '../i18n';
import { formatDate, relativeTime } from '../lib/format';
import { formatBytes } from '../lib/quota';
import { filterQuarantine, reasonsOf, REASONS, type QuarantineFilter, type Reason } from '../lib/quarantine';

const SOURCES: Array<QuarantineItem['source']> = ['upload', 'email', 'archive', 'folder', 'connector', 'agent', 'other'];
const PERIODS = [
  { days: 0, key: 'quarantinePage.filter.all' },
  { days: 7, key: 'quarantinePage.filter.d7' },
  { days: 30, key: 'quarantinePage.filter.d30' },
  { days: 365, key: 'quarantinePage.filter.d365' },
] as const;

const reasonKey = (r: Reason, part: 'title' | 'what' | 'todo') => `quarantinePage.reasons.${r}.${part}` as MessageKey;

/**
 * Quarantine: every security-blocked file the viewer may see (admins: the tenant's), why it was
 * blocked in plain words, and what to do — check again, delete for good, or (admins) release.
 * A blocked file is never opened, previewed or downloaded here.
 */
export function QuarantinePage() {
  const t = useT();
  const [params, setParams] = useSearchParams();
  const open = params.get('id');
  const list = useQuery({ queryKey: ['quarantine'], queryFn: api.quarantine });
  const [filter, setFilter] = useState<QuarantineFilter>({ reason: 'all', source: 'all', days: 0 });
  const items = useMemo(() => filterQuarantine(list.data?.items ?? [], filter), [list.data, filter]);
  // Only offer the reasons and sources that occur.
  const reasons = useMemo(() => [...REASONS, 'other' as const].filter((r) => (list.data?.items ?? []).some((i) => reasonsOf(i).includes(r))), [list.data]);
  const sources = useMemo(() => SOURCES.filter((s) => (list.data?.items ?? []).some((i) => i.source === s)), [list.data]);
  const admin = !!list.data?.admin;

  useEffect(() => {
    if (open && list.data) document.getElementById(`q-${open}`)?.scrollIntoView({ block: 'nearest' });
  }, [open, list.data]);

  const toggle = (id: string) => setParams(open === id ? {} : { id }, { replace: true });

  if (list.isLoading) return <PageSkeleton />;
  return (
    <div className="page wide quarantine-page">
      <PageHeader icon={ShieldOff} title={t('quarantinePage.title')} lead={admin ? t('quarantinePage.lead') : t('quarantinePage.leadMine')} />
      {list.error && <div className="error-box">{(list.error as Error).message}</div>}
      {list.data && list.data.items.length === 0 && (
        <div className="empty q-empty">
          <ShieldCheck />
          <b>{t('quarantinePage.empty')}</b>
          <span>{t('quarantinePage.emptyHint')}</span>
        </div>
      )}
      {list.data && list.data.items.length > 0 && (
        <>
          <div className="q-filters">
            <label>
              <span>{t('quarantinePage.filter.reason')}</span>
              <select className="field" value={filter.reason} onChange={(e) => setFilter({ ...filter, reason: e.target.value as QuarantineFilter['reason'] })}>
                <option value="all">{t('quarantinePage.filter.all')}</option>
                {reasons.map((r) => (
                  <option key={r} value={r}>
                    {t(reasonKey(r, 'title'), { signature: '' }).replace(/:\s*$/, '')}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('quarantinePage.filter.source')}</span>
              <select className="field" value={filter.source} onChange={(e) => setFilter({ ...filter, source: e.target.value as QuarantineFilter['source'] })}>
                <option value="all">{t('quarantinePage.filter.all')}</option>
                {sources.map((s) => (
                  <option key={s} value={s}>
                    {t(`quarantinePage.source.${s}` as MessageKey)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>{t('quarantinePage.filter.period')}</span>
              <select className="field" value={filter.days} onChange={(e) => setFilter({ ...filter, days: Number(e.target.value) })}>
                {PERIODS.map((p) => (
                  <option key={p.days} value={p.days}>
                    {t(p.key)}
                  </option>
                ))}
              </select>
            </label>
            <span className="q-count faint">{t('quarantinePage.count', { count: items.length })}</span>
          </div>
          {items.length === 0 && <div className="empty">{t('quarantinePage.noMatch')}</div>}
          <ul className="q-list">
            {items.map((i) => (
              <QuarantineRow key={i.id} item={i} open={open === i.id} onToggle={() => toggle(i.id)} showOwner={admin} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

function QuarantineRow({ item, open, onToggle, showOwner }: { item: QuarantineItem; open: boolean; onToggle: () => void; showOwner: boolean }) {
  const t = useT();
  const first = reasonsOf(item)[0]!;
  const title = t(reasonKey(first, 'title'), { signature: item.av?.signature ?? '' });
  return (
    <li className={`q-item panel ${open ? 'open' : ''}`} id={`q-${item.id}`}>
      <button type="button" className="q-row" aria-expanded={open} aria-controls={`qd-${item.id}`} onClick={onToggle}>
        <span className="q-ico" aria-hidden="true">
          <ShieldOff />
        </span>
        <span className="q-main">
          <span className="q-name">{item.name}</span>
          <span className="q-meta">
            <span className="chip-tone danger">{title}</span>
            <span>{t(`quarantinePage.source.${item.source}` as MessageKey)}</span>
            <span>{relativeTime(item.receivedAt)}</span>
          </span>
        </span>
        <ChevronDown className="chev" aria-hidden="true" />
      </button>
      {open && <QuarantineDetail item={item} showOwner={showOwner} />}
    </li>
  );
}

function QuarantineDetail({ item, showOwner }: { item: QuarantineItem; showOwner: boolean }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [, setParams] = useSearchParams();
  const done = (message: string, close = true) => {
    toast(message);
    if (close) setParams({}, { replace: true });
    void qc.invalidateQueries({ queryKey: ['quarantine'] });
    void qc.invalidateQueries({ queryKey: ['quarantine-count'] });
    void qc.invalidateQueries({ queryKey: ['nodes'] });
  };
  const fail = (e: Error) => toast(t('common.error', { message: e.message }));
  const rescan = useMutation({ mutationFn: () => api.rescanQuarantined(item.id), onSuccess: (r) => done(t(`quarantinePage.rescanned.${r.verdict}` as MessageKey), r.verdict !== 'quarantined'), onError: fail });
  const purge = useMutation({ mutationFn: () => api.purgeQuarantined(item.id), onSuccess: () => done(t('quarantinePage.deleted')), onError: fail });
  const release = useMutation({ mutationFn: () => api.releaseQuarantined(item.id), onSuccess: () => done(t('quarantinePage.released')), onError: fail });
  // Password ZIP (admins): the browser saves the file, the password is shown here once.
  const [zipPassword, setZipPassword] = useState('');
  const zip = useMutation({
    mutationFn: () => api.quarantineZip(item.id),
    onSuccess: ({ blob, password, filename }) => {
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setZipPassword(password);
    },
    onError: fail,
  });
  const reasons = reasonsOf(item);
  const tag = intlLocale();
  const from = item.parent
    ? item.parent.type === 'email'
      ? item.parent.from
        ? t('quarantinePage.from.emailFrom', { title: item.parent.title ?? '—', from: item.parent.from })
        : t('quarantinePage.from.email', { title: item.parent.title ?? '—' })
      : t('quarantinePage.from.archive', { title: item.parent.title ?? '—' })
    : null;
  // Older scans stored no engine: a clean/infected verdict can only have come from the scanner.
  const scanned = item.av?.engine === 'clamav' || item.av?.status === 'infected' || item.av?.status === 'clean';
  const scanner = scanned ? (item.av?.version ?? 'ClamAV') : t('quarantinePage.heuristic');
  return (
    <div className="q-detail" id={`qd-${item.id}`} role="region" aria-label={t('quarantinePage.details', { name: item.name })}>
      <section className="q-findings">
        <h3>{t('quarantinePage.findings')}</h3>
        {reasons.map((r) => (
          <div key={r} className="q-reason">
            <b>{t(reasonKey(r, 'title'), { signature: item.av?.signature ?? '' })}</b>
            <p>{t(reasonKey(r, 'what'))}</p>
            <p className="q-todo">
              <span>{t('quarantinePage.whatToDo')}</span> {t(reasonKey(r, 'todo'))}
            </p>
          </div>
        ))}
        {item.reasons.length > 0 && (
          <ul className="q-raw faint">
            {item.reasons.map((r) => (
              <li key={r}>{r}</li>
            ))}
          </ul>
        )}
      </section>
      <dl className="q-facts">
        <dt>{t('quarantinePage.received')}</dt>
        <dd>{formatDate(item.receivedAt)}</dd>
        <dt>{t('quarantinePage.filter.source')}</dt>
        <dd>
          {t(`quarantinePage.source.${item.source}` as MessageKey)}
          {from && (
            <>
              {' · '}
              {item.parent?.type === 'email' ? <Link to={`/n/${item.parent.id}`}>{from}</Link> : from}
            </>
          )}
        </dd>
        <dt>{t('quarantinePage.size')}</dt>
        <dd className="tabular">{item.sizeBytes == null ? '—' : item.sizeBytes < 1024 ? `${item.sizeBytes} B` : formatBytes(item.sizeBytes, tag)}</dd>
        <dt>{t('quarantinePage.type')}</dt>
        <dd>{item.mime ?? '—'}</dd>
        {showOwner && item.owner && (
          <>
            <dt>{t('quarantinePage.owner')}</dt>
            <dd>{item.owner}</dd>
          </>
        )}
        <dt>{t('quarantinePage.scanner')}</dt>
        <dd>
          {scanner}
          {item.scannedAt && <span className="faint"> · {t('quarantinePage.scannedAt', { time: relativeTime(item.scannedAt) })}</span>}
        </dd>
        {item.sha256 && (
          <>
            <dt>{t('quarantinePage.sha')}</dt>
            <dd className="mono q-sha">{item.sha256}</dd>
          </>
        )}
      </dl>
      <p className="faint q-note">{t(showOwner ? 'quarantinePage.noPreviewAdmin' : 'quarantinePage.noPreview')}</p>
      <div className="q-actions">
        <button type="button" className="btn" disabled={rescan.isPending} onClick={() => rescan.mutate()}>
          <RefreshCw className={rescan.isPending ? 'spin' : ''} /> {t('quarantinePage.rescan')}
        </button>
        <button type="button" className="btn danger" disabled={purge.isPending} onClick={() => window.confirm(t('quarantinePage.deleteConfirm', { name: item.name })) && purge.mutate()}>
          <Trash /> {t('quarantinePage.delete')}
        </button>
        {item.canRelease && (
          <button type="button" className="btn ghost" disabled={release.isPending} onClick={() => window.confirm(t('quarantinePage.releaseConfirm', { name: item.name })) && release.mutate()}>
            <ShieldCheck /> {t('quarantinePage.release')}
          </button>
        )}
        {showOwner && (
          <button type="button" className="btn ghost" disabled={zip.isPending} onClick={() => window.confirm(t('quarantinePage.zipConfirm', { name: item.name })) && zip.mutate()}>
            <FileArchive /> {t('quarantinePage.zip')}
          </button>
        )}
        {!item.canRelease && item.av?.status === 'infected' && <span className="faint q-note">{t('quarantinePage.releaseSuperOnly')}</span>}
      </div>
      {zipPassword && (
        <div className="notice q-zip" role="status">
          <span>{t('quarantinePage.zipPassword')}</span>
          <code className="mono q-zip-pw">{zipPassword}</code>
          <button
            type="button"
            className="btn ghost"
            onClick={() => void navigator.clipboard?.writeText(zipPassword).then(() => toast(t('auth.copied')), () => undefined)}
          >
            <Copy /> {t('quarantinePage.zipCopy')}
          </button>
        </div>
      )}
    </div>
  );
}
