import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Banknote, Briefcase, Building2, Calendar, Car, Check, FileText, Hash, House, Landmark, ListChecks, Receipt, Rocket, ShieldCheck, User, X, type LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useToast } from '../components/ui';
import { useT } from '../i18n';
import { confidenceLabel } from '../lib/format';
import { invalidateNode } from '../lib/refs';
import { stApi, type NodeSupertag } from './api';
import { FieldValueEdit } from './FieldValue';

type TagLook = { key: string; icon: string | null; color: string | null; builtin?: boolean };

/** Built-in supertags: lucide glyph and the emoji they were seeded with. */
const BUILTIN: Record<string, [LucideIcon, string]> = {
  invoice: [Receipt, '🧾'],
  contract: [FileText, '📄'],
  policy: [ShieldCheck, '🛡️'],
  payslip: [Banknote, '💶'],
  authority_letter: [Landmark, '🏛️'],
  person: [User, '👤'],
  org: [Building2, '🏢'],
  event: [Calendar, '📅'],
  task: [ListChecks, '✅'],
  case: [Briefcase, '🗂️'],
  project: [Rocket, '🚀'],
  car: [Car, '🚗'],
  home: [House, '🏠'],
};

/**
 * A supertag's icon tile: a lucide glyph in the colour the user picked for the type (built-in
 * ones too). An emoji only shows when the user chose one.
 */
export function SupertagIcon({ s, size = 'md' }: { s: TagLook; size?: 'sm' | 'md' }) {
  const b = s.builtin ? BUILTIN[s.key] : undefined;
  const emoji = s.icon && s.icon !== b?.[1] ? s.icon : null;
  const Icon = b?.[0] ?? Hash;
  return (
    <span className={`st-tile ${size}`} data-color={s.color ?? undefined} aria-hidden="true">
      {emoji ?? <Icon />}
    </span>
  );
}

/** `#Name` chip with the supertag's icon tile; dashed while it is a suggestion. */
export function SupertagChip({ s, children }: { s: TagLook & { id: string; name: string }; children?: React.ReactNode }) {
  return (
    <span className="st-chip">
      <Link to={`/types/${s.id}`}>
        <SupertagIcon s={s} size="sm" />
        {s.name}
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
  const qc = useQueryClient();
  const all = useQuery({ queryKey: ['supertags'], queryFn: () => stApi.list(), enabled: open, staleTime: 30_000 });
  const add = useMutation({
    mutationFn: (id: string) => stApi.apply(nodeId, id),
    onSuccess: () => {
      void invalidateNode(qc, nodeId);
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
              <SupertagIcon s={s} size="sm" /> {s.name}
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
  const qc = useQueryClient();
  const onError = (e: unknown) => toast(t('common.error', { message: (e as Error).message }));
  // A tag on or off: every chip, list and search hit of this node follows.
  const onSuccess = () => void invalidateNode(qc, nodeId);
  const confirm = useMutation({ mutationFn: (s: NodeSupertag) => stApi.apply(nodeId, s.id), onSuccess, onError });
  const remove = useMutation({ mutationFn: (s: NodeSupertag) => stApi.unapply(nodeId, s.id), onSuccess, onError });
  if (nodeType === 'supertag' || !q.data) return null;
  const tags = q.data;

  return (
    <>
      <div className="prop">
        <div className="prop-key">
          <span className="st-hash">#</span> {t('supertags.add')}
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
              {s.name}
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
