import { NodeViewWrapper, type ReactNodeViewProps } from '@tiptap/react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CalendarDays, Check, ChevronDown, ExternalLink, FileInput, LinkHorizontal, ListChecks, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Suggestion } from '../../api';
import { DueChip } from '../../dash/due';
import { useT } from '../../i18n';
import { dueKind } from '../../lib/due';
import { useRefTitle } from '../../lib/refs';
import { daysUntil, edgeLabel, formatDate, formatMoney, formatShortDay, typeLabel } from '../../lib/format';
import { Thumb } from '../Thumb';
import { NodeIcon, Track } from '../ui';
import { blockApi, type TaskScope } from './pageApi';

const NOT_CONNECTIONS = new Set(['in_domain', 'tagged_with', 'about_topic', 'has_supertag']);
const pageOf = (extension: ReactNodeViewProps['extension']) => (extension.options as { nodeId: string | null }).nodeId;
export const nodeHref = (type: string, id: string) => (type === 'case' ? `/case/${id}` : `/n/${id}`);

/** A date chip: the short weekday date, red when past, amber today/tomorrow; a click picks another day. */
export function DateView({ node, updateAttributes, editor }: ReactNodeViewProps) {
  const t = useT();
  const input = useRef<HTMLInputElement>(null);
  const iso = String(node.attrs.date ?? '');
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(iso);
  const days = valid ? daysUntil(iso) : 0;
  const tone = !valid ? '' : days < 0 ? 'past' : days <= 1 ? 'soon' : '';
  return (
    <NodeViewWrapper as="span" className={`ed-date ${tone}`}>
      <button
        type="button"
        contentEditable={false}
        title={valid ? t('editor.dateChip', { date: formatDate(iso) }) : ''}
        onClick={() => {
          if (!editor.isEditable) return;
          try {
            input.current?.showPicker();
          } catch {
            input.current?.focus(); // older Safari: no showPicker
          }
        }}
      >
        <CalendarDays aria-hidden="true" />
        {valid ? formatShortDay(iso) : '—'}
      </button>
      <input
        ref={input}
        className="ed-date-input"
        type="date"
        tabIndex={-1}
        aria-label={t('editor.datePick')}
        value={valid ? iso : ''}
        onChange={(e) => e.target.value && updateAttributes({ date: e.target.value })}
      />
    </NodeViewWrapper>
  );
}

/** An `@`/`[[` mention: the node's live title; the stored label only for one gone or not visible. */
export function MentionView({ node }: ReactNodeViewProps) {
  const id = String(node.attrs.id ?? '');
  const title = useRefTitle(id);
  return (
    <NodeViewWrapper as="span">
      <a href={`/n/${id}`} className="mention" data-mention={id} contentEditable={false}>
        @{title ?? String(node.attrs.label ?? '')}
      </a>
    </NodeViewWrapper>
  );
}

/** An embedded node: a picker until one is chosen, then its live card. */
export function EmbedView(props: ReactNodeViewProps) {
  const id = props.node.attrs.id as string | null;
  return (
    <NodeViewWrapper className={`ed-embed-wrap ${props.selected ? 'is-selected' : ''}`}>
      {id ? <EmbedCard id={id} {...props} /> : <EmbedPicker {...props} />}
    </NodeViewWrapper>
  );
}

function EmbedPicker({ updateAttributes, deleteNode, editor, getPos, node }: ReactNodeViewProps) {
  const t = useT();
  const [q, setQ] = useState('');
  const [active, setActive] = useState(0);
  const [debounced, setDebounced] = useState('');
  useEffect(() => {
    const h = setTimeout(() => setDebounced(q.trim()), 150);
    return () => clearTimeout(h);
  }, [q]);
  const hits = useQuery({ queryKey: ['suggest', debounced], queryFn: () => api.suggest(debounced), enabled: debounced.length > 0, placeholderData: (p) => p });
  const items = debounced ? (hits.data ?? []).slice(0, 6) : [];
  const pick = (s: Suggestion) => {
    updateAttributes({ id: s.id, label: s.title });
    // Writing goes on below the card.
    const pos = getPos();
    if (typeof pos === 'number') editor.chain().focus().setTextSelection(Math.min(pos + node.nodeSize + 1, editor.state.doc.content.size)).run();
    else editor.commands.focus();
  };
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') setActive((a) => Math.min(a + 1, items.length - 1));
    else if (e.key === 'ArrowUp') setActive((a) => Math.max(a - 1, 0));
    else if (e.key === 'Enter' && items[active]) pick(items[active]);
    else if (e.key === 'Escape' || (e.key === 'Backspace' && !q)) {
      deleteNode();
      editor.commands.focus();
    } else return;
    e.preventDefault();
  };
  return (
    <div className="ed-embed ed-embed-picker" contentEditable={false}>
      <div className="ed-embed-search">
        <FileInput aria-hidden="true" />
        <input
          className="field"
          autoFocus={editor.isEditable}
          disabled={!editor.isEditable}
          value={q}
          placeholder={t('editor.embedSearch')}
          aria-label={t('editor.embedSearch')}
          onChange={(e) => {
            setQ(e.target.value);
            setActive(0);
          }}
          onKeyDown={onKey}
        />
      </div>
      {items.length > 0 && (
        <div className="ed-embed-hits" role="listbox">
          {items.map((s, i) => (
            <button key={s.id} type="button" role="option" aria-selected={i === active} className={i === active ? 'active' : ''} onMouseEnter={() => setActive(i)} onClick={() => pick(s)}>
              <NodeIcon type={s.type} kind={s.meta?.contentKind ?? null} size={15} />
              <span className="ed-embed-hit-title">{s.title}</span>
              <span className="faint">{typeLabel(s.type)}</span>
            </button>
          ))}
        </div>
      )}
      {debounced && hits.isSuccess && items.length === 0 && <div className="ed-embed-empty faint">{t('editor.embedNone')}</div>}
    </div>
  );
}

function EmbedCard({ id, deleteNode, editor }: ReactNodeViewProps & { id: string }) {
  const t = useT();
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const card = useQuery({ queryKey: ['card', id], queryFn: () => blockApi.card(id), staleTime: 30_000, retry: false });
  if (card.isError)
    return (
      <div className="ed-embed is-gone" contentEditable={false}>
        <span className="ed-embed-thumb">
          <FileInput />
        </span>
        <span className="ed-embed-main faint">{t('editor.embedGone')}</span>
        {editor.isEditable && (
          <button type="button" className="icon-btn" aria-label={t('editor.blockMenu.delete')} title={t('editor.blockMenu.delete')} onClick={() => deleteNode()}>
            <Trash2 />
          </button>
        )}
      </div>
    );
  const c = card.data;
  const meta = c?.meta;
  const href = c ? nodeHref(c.type, c.id) : `/n/${id}`;
  const hasPreview = !!c && (!!meta?.thumb || !!c.excerpt);
  return (
    <div className={`ed-embed type-${c?.type ?? 'loading'}`} contentEditable={false}>
      <div className="ed-embed-row">
        <a
          className="ed-embed-main"
          href={href}
          onClick={(e) => {
            e.preventDefault();
            navigate(href);
          }}
        >
          <span className="ed-embed-thumb">{c ? <Thumb id={c.id} type={c.type} kind={meta?.contentKind ?? null} available={!!meta?.thumb} /> : <span className="skeleton" />}</span>
          <span className="ed-embed-text">
            <span className="ed-embed-title">{c ? c.title || typeLabel(c.type) : <span className="skeleton ed-skel-line" />}</span>
            <span className="ed-embed-meta">
              {c && (
                <>
                  <span>{typeLabel(c.type)}</span>
                  {meta?.from?.title && <span>{meta.from.title}</span>}
                  {meta?.amount != null && <span className="num">{formatMoney(meta.amount)}</span>}
                  {meta?.due && <DueChip iso={meta.due} kind={dueKind(null)} />}
                  {c.type === 'task' && <span>{c.done ? t('editor.taskDone') : t('editor.taskOpen')}</span>}
                  {c.status === 'processing' && <span>{t('editor.processing')}</span>}
                </>
              )}
            </span>
          </span>
        </a>
        {hasPreview && (
          <button type="button" className={`icon-btn ed-embed-expand ${open ? 'on' : ''}`} aria-expanded={open} aria-label={t(open ? 'editor.embedCollapse' : 'editor.embedExpand')} title={t(open ? 'editor.embedCollapse' : 'editor.embedExpand')} onClick={() => setOpen((o) => !o)}>
            <ChevronDown />
          </button>
        )}
        <a className="icon-btn" href={href} target="_blank" rel="noreferrer" aria-label={t('editor.embedOpenTab')} title={t('editor.embedOpenTab')}>
          <ExternalLink />
        </a>
      </div>
      {open && c && (
        <div className={`ed-embed-preview ${meta?.thumb && c.excerpt ? 'split' : ''}`}>
          {meta?.thumb && <img src={`/api/nodes/${c.id}/thumb`} alt={c.title ?? ''} loading="lazy" />}
          {c.excerpt && <p>{c.excerpt}</p>}
        </div>
      )}
    </div>
  );
}

const SOON = new Set(['overdue', 'today', 'week']);

/** "Offene Aufgaben": open tasks of this note, of what it links to, or all; ✓ finishes one. */
export function OpenTasksView({ node, updateAttributes, extension, editor }: ReactNodeViewProps) {
  const t = useT();
  const navigate = useNavigate();
  const nodeId = pageOf(extension);
  const scope = (node.attrs.scope as TaskScope) ?? 'note';
  const [soon, setSoon] = useState(false);
  const [done, setDone] = useState<Set<string>>(new Set());
  const tasks = useQuery({ queryKey: ['tasks-block', nodeId, scope], queryFn: () => blockApi.tasks(nodeId!, scope), enabled: !!nodeId, placeholderData: (p) => p });
  const finish = useMutation({ mutationFn: (id: string) => api.updateTask(id, { done: true }) });
  const rows = (tasks.data ?? []).filter((x) => !soon || SOON.has(x.bucket));
  const shown = rows.slice(0, 8);
  return (
    <NodeViewWrapper className="ed-live">
      <div className="ed-live-box" contentEditable={false}>
        <div className="ed-live-head">
          <ListChecks aria-hidden="true" />
          <b>{t('editor.slash.openTasks')}</b>
          <span className="faint num">{rows.length}</span>
          <Track className="segmented ed-live-scope" role="group" aria-label={t('editor.tasksScope')}>
            {(['note', 'linked', 'all'] as const).map((s) => (
              <button key={s} type="button" className={scope === s ? 'on' : ''} aria-pressed={scope === s} disabled={!editor.isEditable} onClick={() => updateAttributes({ scope: s })}>
                {t(`editor.scope.${s}`)}
              </button>
            ))}
          </Track>
          <button type="button" className={`chip ed-live-soon ${soon ? 'on' : ''}`} aria-pressed={soon} onClick={() => setSoon((x) => !x)}>
            {t('editor.dueSoon')}
          </button>
        </div>
        {tasks.isSuccess && rows.length === 0 && <div className="ed-live-empty faint">{t('editor.tasksNone')}</div>}
        <ul className="ed-live-list">
          {shown.map((task) => (
            <li key={task.id} className={done.has(task.id) ? 'is-done' : ''}>
              <button
                type="button"
                className="ed-task-check"
                aria-label={t('editor.taskFinish', { title: task.title })}
                title={t('editor.taskFinish', { title: task.title })}
                disabled={done.has(task.id)}
                onClick={() => {
                  setDone((d) => new Set(d).add(task.id));
                  finish.mutate(task.id, { onError: () => setDone((d) => (d.delete(task.id), new Set(d))) });
                }}
              >
                <Check />
              </button>
              <span className="ed-live-title">{task.title}</span>
              {task.docId && task.docId !== nodeId && (
                <a className="ed-live-doc faint" href={`/n/${task.docId}`} onClick={(e) => (e.preventDefault(), navigate(`/n/${task.docId}`))}>
                  {task.docTitle}
                </a>
              )}
              {task.due && <DueChip iso={task.due} kind={dueKind(task.kind)} />}
            </li>
          ))}
        </ul>
        {rows.length > shown.length && <div className="ed-live-more faint">{t('editor.more', { count: rows.length - shown.length })}</div>}
      </div>
    </NodeViewWrapper>
  );
}

/** "Verknüpfte Dokumente": the note's live links (not its area, tags or topic). */
export function LinkedView({ extension }: ReactNodeViewProps) {
  const t = useT();
  const navigate = useNavigate();
  const nodeId = pageOf(extension);
  const detail = useQuery({ queryKey: ['node', nodeId], queryFn: () => api.node(nodeId!), enabled: !!nodeId });
  const seen = new Set<string>();
  const links = (detail.data?.edges ?? []).filter((e) => !NOT_CONNECTIONS.has(e.kind) && e.review !== 'rejected' && e.other_type !== 'task' && !seen.has(e.other_id) && seen.add(e.other_id));
  return (
    <NodeViewWrapper className="ed-live">
      <div className="ed-live-box" contentEditable={false}>
        <div className="ed-live-head">
          <LinkHorizontal aria-hidden="true" />
          <b>{t('editor.slash.linked')}</b>
          <span className="faint num">{links.length}</span>
        </div>
        {detail.isSuccess && links.length === 0 && <div className="ed-live-empty faint">{t('editor.linkedNone')}</div>}
        <ul className="ed-live-list">
          {links.slice(0, 12).map((e) => (
            <li key={e.other_id}>
              <a className="ed-live-link" href={nodeHref(e.other_type, e.other_id)} onClick={(ev) => (ev.preventDefault(), navigate(nodeHref(e.other_type, e.other_id)))}>
                <NodeIcon type={e.other_type} kind={e.other_kind ?? null} size={15} />
                <span className="ed-live-title">{e.other_title ?? typeLabel(e.other_type)}</span>
                <span className="faint">{edgeLabel(e.kind, e.direction)}</span>
              </a>
            </li>
          ))}
        </ul>
        {links.length > 12 && <div className="ed-live-more faint">{t('editor.more', { count: links.length - 12 })}</div>}
      </div>
    </NodeViewWrapper>
  );
}
