import { useMutation, useQuery } from '@tanstack/react-query';
import { Check, X } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../components/ui';
import { useT } from '../i18n';
import { confidenceLabel } from '../lib/format';
import { stApi, type NodeSupertag } from './api';
import { FieldValueEdit } from './FieldValue';

/** `#Name` chip; colour from the definition (a token name), dashed while it is a suggestion. */
export function SupertagChip({ s, children }: { s: { id: string; name: string; icon: string | null; color: string | null }; children?: React.ReactNode }) {
  return (
    <span className="st-chip" data-color={s.color ?? undefined}>
      <Link to={`/types/${s.id}`}>
        {s.icon ? `${s.icon} ` : ''}#{s.name}
      </Link>
      {children}
    </span>
  );
}

/** Type-ahead over the tenant's supertags; Enter or click applies one. */
function AddSupertag({ nodeId, applied }: { nodeId: string; applied: string[] }) {
  const t = useT();
  const toast = useToast();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const all = useQuery({ queryKey: ['supertags'], queryFn: () => stApi.list(), enabled: open, staleTime: 30_000 });
  const add = useMutation({
    mutationFn: (id: string) => stApi.apply(nodeId, id),
    onSuccess: () => {
      setQ('');
      setOpen(false);
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  const needle = q.trim().toLowerCase().replace(/^#/, '');
  const options = (all.data ?? []).filter((s) => !applied.includes(s.id) && !s.nodeType && s.name.toLowerCase().includes(needle)).slice(0, 8);
  if (!open)
    return (
      <button type="button" className="add-chip" onClick={() => setOpen(true)}>
        + {t('supertags.add')}
      </button>
    );
  return (
    <span className="st-ref">
      <input
        className="field st-input"
        autoFocus
        value={q}
        placeholder={t('supertags.addPlaceholder')}
        aria-label={t('supertags.add')}
        role="combobox"
        aria-expanded={options.length > 0}
        onChange={(e) => {
          setQ(e.target.value);
          setSel(0);
        }}
        onBlur={() => setTimeout(() => setOpen(false), 150)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'ArrowDown') setSel((s) => Math.min(s + 1, options.length - 1));
          if (e.key === 'ArrowUp') setSel((s) => Math.max(s - 1, 0));
          if (e.key === 'Enter' && options[sel]) add.mutate(options[sel]!.id);
        }}
      />
      {options.length > 0 && (
        <span className="st-menu" role="listbox">
          {options.map((s, i) => (
            <button key={s.id} type="button" role="option" aria-selected={i === sel} className={i === sel ? 'on' : ''} onMouseDown={(e) => e.preventDefault()} onClick={() => add.mutate(s.id)}>
              {s.icon} #{s.name}
            </button>
          ))}
        </span>
      )}
    </span>
  );
}

/**
 * Supertags of a node (Tana-style): chips to add / confirm / remove, then each supertag's fields
 * as editable properties. Machine suggestions are dashed until confirmed; removing keeps them out.
 */
export function NodeSupertags({ nodeId, nodeType }: { nodeId: string; nodeType: string }) {
  const t = useT();
  const toast = useToast();
  const q = useQuery({ queryKey: ['node-supertags', nodeId], queryFn: () => stApi.ofNode(nodeId) });
  const onError = (e: unknown) => toast(t('common.error', { message: (e as Error).message }));
  const confirm = useMutation({ mutationFn: (s: NodeSupertag) => stApi.apply(nodeId, s.id), onError });
  const remove = useMutation({ mutationFn: (s: NodeSupertag) => stApi.unapply(nodeId, s.id), onError });
  if (nodeType === 'supertag' || !q.data) return null;
  const tags = q.data;

  return (
    <>
      <div className="prop">
        <div className="prop-key">
          <span className="st-hash">#</span> {t('supertags.title')}
        </div>
        <div className="prop-value">
          {tags.map((s) => (
            <SupertagChip key={s.id} s={s}>
              {s.edge?.review === 'unreviewed' && (
                <span className="x" role="button" tabIndex={0} title={`${t('supertags.suggested')} · ${confidenceLabel(s.edge.confidence)}`} aria-label={t('common.confirm')} onClick={() => confirm.mutate(s)}>
                  <Check size={12} />
                </span>
              )}
              {!s.intrinsic && (
                <span className="x" role="button" tabIndex={0} aria-label={t('supertags.remove', { name: s.name })} title={t('supertags.remove', { name: s.name })} onClick={() => remove.mutate(s)}>
                  <X size={12} />
                </span>
              )}
            </SupertagChip>
          ))}
          <AddSupertag nodeId={nodeId} applied={tags.map((s) => s.id)} />
        </div>
      </div>
      {tags
        .filter((s) => s.fields.length > 0)
        .map((s) => (
          <div className={`st-group ${s.edge?.review === 'unreviewed' ? 'suggested' : ''}`} key={s.id} data-color={s.color ?? undefined}>
            <div className="st-group-head">
              {s.icon} {s.name}
            </div>
            {s.fields.map((f) => (
              <div className="prop" key={f.key}>
                <div className="prop-key" title={f.key}>
                  <span className={`dot ${f.value?.review ?? ''}`} /> {f.label}
                  {f.required && !f.value && <span className="st-required" title={t('supertags.required')}>*</span>}
                </div>
                <div className="prop-value">
                  <FieldValueEdit nodeId={nodeId} field={f} value={f.value} />
                </div>
              </div>
            ))}
          </div>
        ))}
    </>
  );
}
