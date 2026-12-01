import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useToast } from '../components/ui';
import { useT } from '../i18n';
import { confidenceLabel, formatDate, formatMoney, formatNumber, originLabel } from '../lib/format';
import { stApi, type FieldValueView, type RefValue, type ResolvedStField, type StValue } from './api';

const isRef = (v: StValue): v is RefValue => !!v && typeof v === 'object';

/** A field value as text (for display and as the edit default). */
export function valueText(field: ResolvedStField, v: StValue): string {
  if (v === null || v === undefined) return '';
  if (isRef(v)) return v.title ?? '';
  if (typeof v === 'boolean') return v ? '✓' : '–';
  if (typeof v === 'number') return field.type === 'money' ? formatMoney(v) : formatNumber(v);
  if (field.type === 'date' && /^\d{4}-\d{2}-\d{2}/.test(v)) return formatDate(v);
  return v;
}

function Display({ field, v }: { field: ResolvedStField; v: StValue }) {
  if (isRef(v)) return <Link to={`/n/${v.id}`} onClick={(e) => e.stopPropagation()}>{v.title ?? '…'}</Link>;
  if (field.type === 'url' && typeof v === 'string')
    return (
      <a href={v} target="_blank" rel="noreferrer noopener" onClick={(e) => e.stopPropagation()}>
        {v.replace(/^https?:\/\//, '')}
      </a>
    );
  return <>{valueText(field, v)}</>;
}

/** Name type-ahead for person / org / node fields: pick a node, or keep the typed name. */
function RefInput({ field, initial, onCommit, onCancel }: { field: ResolvedStField; initial: string; onCommit: (v: unknown) => void; onCancel: () => void }) {
  const [q, setQ] = useState(initial);
  const hits = useQuery({ queryKey: ['suggest', q], queryFn: () => api.suggest(q), enabled: q.trim().length > 1, staleTime: 10_000 });
  const wanted = field.type === 'node' ? null : field.type;
  const options = (hits.data ?? []).filter((h) => h.type !== 'supertag' && (!wanted || h.type === wanted)).slice(0, 6);
  return (
    <span className="st-ref">
      <input
        className="field st-input"
        autoFocus
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Enter') onCommit(q.trim() ? q.trim() : null);
        }}
        onBlur={() => setTimeout(onCancel, 150)}
      />
      {options.length > 0 && (
        <span className="st-menu" role="listbox">
          {options.map((o) => (
            <button key={o.id} type="button" role="option" aria-selected={false} onMouseDown={(e) => e.preventDefault()} onClick={() => onCommit({ id: o.id })}>
              {o.title}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * One supertag field value, editable in place (node page properties and table cells).
 * Saving writes a user value the pipeline never overwrites; an empty value clears the field.
 */
export function FieldValueEdit({ nodeId, field, value, showConfidence = false }: { nodeId: string; field: ResolvedStField; value: FieldValueView | null; showConfidence?: boolean }) {
  const t = useT();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const save = useMutation({
    mutationFn: async (v: unknown): Promise<unknown> => (v === null || v === '' ? stApi.clearField(nodeId, field.key) : stApi.setField(nodeId, field.key, v)),
    onSuccess: () => setEditing(false),
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const v = value?.value ?? null;
  const unreviewed = value?.review === 'unreviewed';

  if (field.type === 'checkbox')
    return (
      <span className="st-value">
        <input type="checkbox" checked={v === true} aria-label={field.label} onChange={(e) => save.mutate(e.target.checked)} />
      </span>
    );

  if (editing) {
    const cancel = () => setEditing(false);
    if (field.type === 'person' || field.type === 'org' || field.type === 'node')
      return <RefInput field={field} initial={valueText(field, v)} onCommit={(x) => save.mutate(x)} onCancel={cancel} />;
    if (field.type === 'select')
      return (
        <select className="field st-input" autoFocus defaultValue={typeof v === 'string' ? v : ''} onChange={(e) => save.mutate(e.target.value || null)} onBlur={cancel} onKeyDown={(e) => e.key === 'Escape' && cancel()}>
          <option value="">–</option>
          {field.options?.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    const initial = typeof v === 'number' ? String(v).replace('.', ',') : typeof v === 'string' ? v : '';
    return (
      <input
        className="field st-input"
        autoFocus
        type={field.type === 'date' ? 'date' : field.type === 'url' ? 'url' : 'text'}
        inputMode={field.type === 'number' || field.type === 'money' ? 'decimal' : undefined}
        defaultValue={initial}
        aria-label={field.label}
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel();
          if (e.key === 'Enter') save.mutate((e.target as HTMLInputElement).value.trim() || null);
        }}
        onBlur={(e) => (e.target.value.trim() === initial ? cancel() : save.mutate(e.target.value.trim() || null))}
      />
    );
  }

  return (
    <span className={`st-value ${unreviewed ? 'unreviewed' : ''}`} title={value ? `${originLabel(value.origin)} · ${confidenceLabel(value.confidence)}` : undefined}>
      <button type="button" className="st-edit" onClick={() => setEditing(true)} aria-label={t('supertags.editField', { field: field.label })}>
        {v === null ? <span className="faint">{t('supertags.empty')}</span> : <Display field={field} v={v} />}
      </button>
      {unreviewed && showConfidence && <span className="faint st-conf">{confidenceLabel(value!.confidence)}</span>}
      {unreviewed && (
        <span className="st-actions">
          <button type="button" className="icon-btn ok" title={t('common.confirm')} aria-label={t('common.confirm')} onClick={() => save.mutate(isRef(v) ? { id: v.id } : v)}>
            <Check />
          </button>
          <button type="button" className="icon-btn no" title={t('common.wrong')} aria-label={t('common.wrong')} onClick={() => save.mutate(null)}>
            <X />
          </button>
        </span>
      )}
    </span>
  );
}
