import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, GripVertical, Hash, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { PageHeader, Track, useToast } from '../components/ui';
import { useT } from '../i18n';
import { formatDate } from '../lib/format';
import { invalidateNode } from '../lib/refs';
import { FIELD_TYPES, stApi, type FilterOp, type InstanceFilter, type StField, type Supertag } from '../supertags/api';
import { FieldValueEdit } from '../supertags/FieldValue';
import { SupertagChip, SupertagIcon } from '../supertags/NodeSupertags';

const COLORS = ['amber', 'blue', 'teal', 'green', 'slate', 'violet', 'indigo', 'sky', 'lime', 'orange', 'pink', 'red', 'brown'];
const PAGE = 50;

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/^(?=[^a-z])/, 'f_')
    .slice(0, 40);

/** "Typen": the supertag list, a definition editor and per supertag a table of its instances. */
export function TypesPage() {
  const t = useT();
  const { id } = useParams();
  const navigate = useNavigate();
  const [showHidden, setShowHidden] = useState(false);
  const list = useQuery({ queryKey: ['supertags', showHidden], queryFn: () => stApi.list(showHidden) });
  const current = list.data?.find((s) => s.id === id);
  const creating = id === 'new';

  return (
    <div className="page wide">
      <PageHeader icon={Hash} kicker={t('nav.workspace')} title={t('supertags.pageTitle')} lead={t('supertags.lead')} />
      <div className="st-layout">
        <nav className="st-list" aria-label={t('supertags.pageTitle')}>
          {list.data?.map((s) => (
            <Link key={s.id} to={`/types/${s.id}`} className={`st-list-item ${s.id === id ? 'on' : ''} ${s.hidden ? 'hidden' : ''}`} data-color={s.color ?? undefined}>
              <SupertagIcon s={s} />
              <span className="st-list-name">{s.name}</span>
              <span className="faint">{s.count ?? 0}</span>
            </Link>
          ))}
          <button type="button" className="btn ghost sm" onClick={() => navigate('/types/new')}>
            <Plus /> {t('supertags.new')}
          </button>
          <label className="st-check faint">
            <input type="checkbox" checked={showHidden} onChange={(e) => setShowHidden(e.target.checked)} /> {t('supertags.showHidden')}
          </label>
        </nav>
        <div className="st-main">
          {creating && <Editor all={list.data ?? []} onSaved={(nid) => navigate(`/types/${nid}`)} />}
          {current && <Detail key={current.id} s={current} all={list.data ?? []} />}
          {!creating && !current && <div className="empty st-pick">{t('supertags.pick')}</div>}
        </div>
      </div>
    </div>
  );
}

function Detail({ s, all }: { s: Supertag; all: Supertag[] }) {
  const t = useT();
  const [tab, setTab] = useState<'instances' | 'definition'>('instances');
  const parent = all.find((x) => x.id === s.parentId);
  return (
    <>
      <div className="st-detail-head">
        <h2>
          <SupertagChip s={s} />
        </h2>
        {parent && (
          <span className="faint">
            {t('supertags.extends')} <Link to={`/types/${parent.id}`}>#{parent.name}</Link>
          </span>
        )}
        <Track className="segmented" role="tablist">
          {(['instances', 'definition'] as const).map((k) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              {t(k === 'instances' ? 'supertags.instances' : 'supertags.definition')}
            </button>
          ))}
        </Track>
      </div>
      {tab === 'instances' ? <InstanceTable s={s} /> : <Editor s={s} all={all} />}
    </>
  );
}

// ---- instances ----------------------------------------------------------------------------

function InstanceTable({ s }: { s: Supertag }) {
  const t = useT();
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' }>({ key: 'occurred_at', dir: 'desc' });
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<InstanceFilter | null>(null);
  const [offset, setOffset] = useState(0);
  useEffect(() => setOffset(0), [sort, q, filter]);
  const data = useQuery({
    queryKey: ['supertag-instances', s.id, sort, q, filter, offset],
    queryFn: () => stApi.instances(s.id, { sort: sort.key, dir: sort.dir, q, filters: filter ? [filter] : [], limit: PAGE, offset }),
    placeholderData: keepPreviousData,
  });
  const cols = data.data?.columns ?? s.allFields;
  // Fade the edge the table continues past, so a cut-off column reads as "scroll for more".
  const wrap = useRef<HTMLDivElement>(null);
  const edges = () => {
    const el = wrap.current;
    if (!el) return;
    el.classList.toggle('more-l', el.scrollLeft > 1);
    el.classList.toggle('more-r', el.scrollLeft + el.clientWidth < el.scrollWidth - 1);
  };
  useEffect(() => {
    edges();
    const ro = new ResizeObserver(edges);
    if (wrap.current) ro.observe(wrap.current);
    return () => ro.disconnect();
  }, [data.data]);
  const header = (key: string, label: string) => (
    <th key={key} aria-sort={sort.key === key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : 'none'}>
      <button type="button" className="st-sort" onClick={() => setSort((p) => ({ key, dir: p.key === key && p.dir === 'desc' ? 'asc' : 'desc' }))}>
        {label} {sort.key === key && (sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
      </button>
    </th>
  );
  return (
    <div className="st-instances">
      <div className="st-toolbar">
        <input className="field" placeholder={t('supertags.searchTitle')} aria-label={t('supertags.searchTitle')} value={q} onChange={(e) => setQ(e.target.value)} />
        <FilterEditor fields={cols} value={filter} onChange={setFilter} />
        <span className="faint">{t('supertags.count', { count: data.data?.total ?? 0 })}</span>
      </div>
      {data.error && <div className="empty">{(data.error as Error).message}</div>}
      <div className="panel st-table-wrap" ref={wrap} onScroll={edges}>
        <table className="grid st-table">
          <thead>
            <tr>
              {header('title', t('supertags.colTitle'))}
              {header('occurred_at', t('supertags.colDate'))}
              {cols.map((c) => header(c.key, c.label))}
            </tr>
          </thead>
          <tbody>
            {data.data?.rows.map((r) => (
              <tr key={r.node.id} className={r.via?.review === 'unreviewed' ? 'suggested' : ''}>
                <td>
                  <Link to={`/n/${r.node.id}`}>{r.node.title ?? t('common.untitled')}</Link>
                </td>
                <td className="faint">{formatDate(r.node.occurredAt)}</td>
                {cols.map((c) => (
                  <td key={c.key}>
                    <FieldValueEdit nodeId={r.node.id} field={c} value={r.values[c.key] ?? null} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {data.data && data.data.rows.length === 0 && <div className="empty">{t('supertags.noInstances')}</div>}
      </div>
      {data.data && data.data.total > PAGE && (
        <div className="st-pager">
          <button type="button" className="btn sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - PAGE))}>
            {t('supertags.prev')}
          </button>
          <span className="faint">
            {offset + 1}–{Math.min(offset + PAGE, data.data.total)} / {data.data.total}
          </span>
          <button type="button" className="btn sm" disabled={offset + PAGE >= data.data.total} onClick={() => setOffset(offset + PAGE)}>
            {t('supertags.next')}
          </button>
        </div>
      )}
    </div>
  );
}

const OPS: FilterOp[] = ['contains', 'eq', 'gt', 'lt', 'set', 'empty'];

/** One filter at a time: field, operator, value (applied on Enter / change). */
function FilterEditor({ fields, value, onChange }: { fields: Supertag['allFields']; value: InstanceFilter | null; onChange: (f: InstanceFilter | null) => void }) {
  const t = useT();
  const [key, setKey] = useState(value?.key ?? '');
  const [op, setOp] = useState<FilterOp>(value?.op ?? 'contains');
  const [v, setV] = useState('');
  const field = fields.find((f) => f.key === key);
  const apply = (next: { key?: string; op?: FilterOp; v?: string }) => {
    const k = next.key ?? key;
    const o = next.op ?? op;
    const val = next.v ?? v;
    if (!k) return onChange(null);
    if (o === 'set' || o === 'empty') return onChange({ key: k, op: o });
    if (!val.trim()) return onChange(null);
    const f = fields.find((x) => x.key === k);
    onChange({ key: k, op: o, value: f?.type === 'checkbox' ? val === 'true' : val.trim() });
  };
  return (
    <span className="st-filter">
      <select className="field" aria-label={t('supertags.filterField')} value={key} onChange={(e) => (setKey(e.target.value), apply({ key: e.target.value }))}>
        <option value="">{t('supertags.filter')}</option>
        {fields.map((f) => (
          <option key={f.key} value={f.key}>
            {f.label}
          </option>
        ))}
      </select>
      {field && (
        <>
          <select className="field" aria-label={t('supertags.filterOp')} value={op} onChange={(e) => (setOp(e.target.value as FilterOp), apply({ op: e.target.value as FilterOp }))}>
            {OPS.map((o) => (
              <option key={o} value={o}>
                {t(`supertags.ops.${o}`)}
              </option>
            ))}
          </select>
          {op !== 'set' && op !== 'empty' && (
            <input
              className="field"
              type={field.type === 'date' ? 'date' : 'text'}
              aria-label={t('supertags.filterValue')}
              value={v}
              onChange={(e) => setV(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && apply({})}
              onBlur={() => apply({})}
            />
          )}
        </>
      )}
    </span>
  );
}

// ---- definition editor --------------------------------------------------------------------

/** Create or edit a definition. Fields reorder by dragging the handle (or the arrow buttons). */
function Editor({ s, all, onSaved }: { s?: Supertag; all: Supertag[]; onSaved?: (id: string) => void }) {
  const t = useT();
  const toast = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [name, setName] = useState(s?.name ?? '');
  const [icon, setIcon] = useState(s?.icon ?? '');
  const [color, setColor] = useState(s?.color ?? 'blue');
  const [parentId, setParentId] = useState(s?.parentId ?? '');
  const [fields, setFields] = useState<StField[]>(s?.fields ?? []);
  const [dragFrom, setDragFrom] = useState<number | null>(null);
  const [showKeys, setShowKeys] = useState(false);
  const inherited = s ? s.allFields.filter((f) => f.from !== s.id) : (all.find((x) => x.id === parentId)?.allFields ?? []);
  const onError = (e: unknown) => toast(t('common.error', { message: (e as Error).message }));
  const body = { name: name.trim(), icon: icon.trim() || null, color, parentId: parentId || null, fields };
  const save = useMutation({
    // Untouched names/labels are not sent, so a built-in shown in English keeps its stored German text.
    mutationFn: async () =>
      s
        ? (await stApi.update(s.id, {
            ...body,
            ...(body.name === s.name ? { name: undefined } : {}),
            ...(JSON.stringify(fields) === JSON.stringify(s.fields) ? { fields: undefined } : {}),
          }),
          s.id)
        : (await stApi.create(body)).id,
    onSuccess: (id) => {
      toast(t('supertags.saved'));
      // A renamed supertag: its chips, mentions and lists everywhere show the new name.
      void invalidateNode(qc, id);
      onSaved?.(id);
    },
    onError,
  });
  const hide = useMutation({ mutationFn: () => stApi.update(s!.id, { hidden: !s!.hidden }), onError });
  const del = useMutation({ mutationFn: () => stApi.remove(s!.id), onSuccess: () => navigate('/types'), onError });

  const patch = (i: number, p: Partial<StField>) => setFields((fs) => fs.map((f, j) => (j === i ? { ...f, ...p } : f)));
  const move = (from: number, to: number) =>
    setFields((fs) => {
      if (to < 0 || to >= fs.length) return fs;
      const next = [...fs];
      const [x] = next.splice(from, 1);
      next.splice(to, 0, x!);
      return next;
    });
  const taken = new Set([...inherited.map((f) => f.key), ...fields.map((f) => f.key)]);
  const addField = () => {
    let key = 'field';
    for (let n = 2; taken.has(key); n++) key = `field_${n}`;
    setFields((fs) => [...fs, { key, label: '', type: 'text' }]);
  };
  // Descendants cannot become the parent (no cycles).
  const blocked = new Set<string>(s ? [s.id] : []);
  for (let grew = true; grew; ) {
    grew = false;
    for (const x of all) if (x.parentId && blocked.has(x.parentId) && !blocked.has(x.id)) (blocked.add(x.id), (grew = true));
  }

  return (
    <form
      className="st-editor"
      onSubmit={(e) => {
        e.preventDefault();
        save.mutate();
      }}
    >
      <div className="st-editor-row">
        <label>
          {t('supertags.name')}
          <input className="field" required value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label className="st-narrow">
          {t('supertags.icon')}
          <input className="field" value={icon} maxLength={4} onChange={(e) => setIcon(e.target.value)} />
        </label>
        <label>
          {t('supertags.color')}
          <span className="st-color-field" data-color={color}>
            <select className="field" value={color} onChange={(e) => setColor(e.target.value)}>
              {COLORS.map((c) => (
                <option key={c} value={c}>
                  {t(`supertags.colors.${c}` as 'supertags.colors.blue')}
                </option>
              ))}
            </select>
          </span>
        </label>
        <label>
          {t('supertags.parent')}
          <select className="field" value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">–</option>
            {all
              .filter((x) => !blocked.has(x.id))
              .map((x) => (
                <option key={x.id} value={x.id}>
                  #{x.name}
                </option>
              ))}
          </select>
        </label>
      </div>

      {inherited.length > 0 && (
        <p className="meta-line">
          {t('supertags.inherited')}: {inherited.map((f) => f.label).join(', ')}
        </p>
      )}

      <div className="st-fields" role="list">
        {fields.map((f, i) => (
          <div
            key={i}
            role="listitem"
            className={`st-field-row ${dragFrom === i ? 'dragging' : ''}`}
            onDragOver={(e) => dragFrom !== null && e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (dragFrom !== null) move(dragFrom, i);
              setDragFrom(null);
            }}
          >
            <span className="st-grip" draggable onDragStart={(e) => (e.dataTransfer.setData('text/x-zettra-field', String(i)), setDragFrom(i))} onDragEnd={() => setDragFrom(null)} aria-hidden>
              <GripVertical />
            </span>
            <input
              className="field"
              placeholder={t('supertags.fieldLabel')}
              aria-label={t('supertags.fieldLabel')}
              value={f.label}
              onChange={(e) => {
                // A new field's key follows its label until saved; existing keys stay (they address stored values).
                const isNew = !s?.fields.some((x) => x.key === f.key);
                patch(i, { label: e.target.value, ...(isNew && e.target.value ? { key: slug(e.target.value) } : {}) });
              }}
            />
            {showKeys && <code className="faint st-key">{f.key}</code>}
            <select className="field" aria-label={t('supertags.fieldType')} value={f.type} onChange={(e) => patch(i, { type: e.target.value as StField['type'] })}>
              {FIELD_TYPES.map((ty) => (
                <option key={ty} value={ty}>
                  {t(`supertags.fieldTypes.${ty}`)}
                </option>
              ))}
            </select>
            {f.type === 'select' && (
              <input
                className="field"
                placeholder={t('supertags.options')}
                aria-label={t('supertags.options')}
                value={(f.options ?? []).join(', ')}
                onChange={(e) => patch(i, { options: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) })}
              />
            )}
            <label className="st-check">
              <input type="checkbox" checked={!!f.required} onChange={(e) => patch(i, { required: e.target.checked })} /> {t('supertags.required')}
            </label>
            <button type="button" className="icon-btn" aria-label={t('supertags.moveUp')} onClick={() => move(i, i - 1)}>
              <ArrowUp />
            </button>
            <button type="button" className="icon-btn" aria-label={t('supertags.moveDown')} onClick={() => move(i, i + 1)}>
              <ArrowDown />
            </button>
            <button type="button" className="icon-btn no" aria-label={t('supertags.removeField')} onClick={() => setFields((fs) => fs.filter((_, j) => j !== i))}>
              <Trash2 />
            </button>
          </div>
        ))}
        <div className="st-fields-foot">
          <button type="button" className="btn ghost sm" onClick={addField}>
            <Plus /> {t('supertags.addField')}
          </button>
          <button type="button" className="btn ghost sm" aria-pressed={showKeys} title={t('supertags.keysHint')} onClick={() => setShowKeys((k) => !k)}>
            {t('supertags.advanced')}
          </button>
        </div>
      </div>

      <div className="st-editor-actions">
        <button className="btn primary" disabled={save.isPending || !name.trim()}>
          {s ? t('supertags.save') : t('supertags.create')}
        </button>
        {s?.builtin && (
          <button type="button" className="btn" onClick={() => hide.mutate()}>
            {s.hidden ? t('supertags.unhide') : t('supertags.hide')}
          </button>
        )}
        {s && !s.builtin && (
          <button type="button" className="btn danger" onClick={() => window.confirm(t('supertags.deleteConfirm', { name: s.name })) && del.mutate()}>
            <Trash2 /> {t('supertags.delete')}
          </button>
        )}
        {s?.builtin && <span className="faint">{t('supertags.builtinHint')}</span>}
      </div>
    </form>
  );
}
