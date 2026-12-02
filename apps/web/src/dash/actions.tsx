import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Briefcase, ListPlus, NotebookPen, Plus } from 'lucide-react';
import { createContext, useContext, useMemo, useRef, useState, type ReactNode } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, type Attention } from '../api';
import { NewCaseDialog } from '../components/cases';
import { useDomain } from '../components/domain';
import { NodeIcon, Portal, useDialog, useToast } from '../components/ui';
import { useT } from '../i18n';
import { formatDate } from '../lib/format';
import { Peek } from './peek';

/** What a dashboard row hands to an action: enough to title a dialog without another fetch. */
export interface ActionNode {
  id: string;
  type: string;
  title: string | null;
  /** Mails: whether it is still unread for this person (opening it then marks it read). */
  unread?: boolean;
}

interface DashActions {
  /**
   * Opens the side panel (preview) for a node instead of navigating away. `list` is the card's
   * rows, so j/k (↑/↓) in the panel step to the previous/next one.
   */
  peek: (node: ActionNode, list?: ActionNode[]) => void;
  createTask: (node: ActionNode) => void;
  assignCase: (node: ActionNode) => void;
  eventNote: (node: ActionNode) => void;
  /** Read / done for this user; optimistic on the dashboard's mail list. */
  setState: (id: string, patch: { seen?: boolean; done?: boolean }) => Promise<unknown>;
}

const Ctx = createContext<DashActions | null>(null);

export function useDashActions(): DashActions {
  const c = useContext(Ctx);
  if (!c) throw new Error('useDashActions outside DashActionsProvider');
  return c;
}

type Dialog = { kind: 'task' | 'case' | 'note'; node: ActionNode } | null;

export function DashActionsProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const toast = useToast();
  const t = useT();
  const { domain } = useDomain();
  const [peeked, setPeeked] = useState<{ node: ActionNode; list: ActionNode[] } | null>(null);
  const [dialog, setDialog] = useState<Dialog>(null);
  const state = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: { seen?: boolean; done?: boolean } }) => api.setNodeState(id, patch),
    onMutate: ({ id, patch }) => {
      // The unread dot follows at once; "done" rows leave via the card's own exit animation.
      if (patch.seen === undefined) return;
      qc.setQueryData<Attention>(['attention', domain], (a) =>
        a ? { ...a, mails: { ...a.mails, items: a.mails.items.map((m) => (m.id === id ? { ...m, unread: !patch.seen } : m)) } } : a,
      );
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
    onSettled: () => void qc.invalidateQueries({ queryKey: ['attention'] }),
  });
  const value = useMemo<DashActions>(
    () => ({
      peek: (node, list) => setPeeked({ node, list: list ?? [node] }),
      createTask: (node) => setDialog({ kind: 'task', node }),
      assignCase: (node) => setDialog({ kind: 'case', node }),
      eventNote: (node) => setDialog({ kind: 'note', node }),
      setState: (id, patch) => state.mutateAsync({ id, patch }),
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const close = () => setDialog(null);
  return (
    <Ctx.Provider value={value}>
      {children}
      {peeked && <Peek node={peeked.node} list={peeked.list} onStep={(node) => setPeeked({ ...peeked, node })} onClose={() => setPeeked(null)} />}
      {dialog?.kind === 'task' && <TaskDialog node={dialog.node} onClose={close} />}
      {dialog?.kind === 'case' && <CaseDialog node={dialog.node} onClose={close} />}
      {dialog?.kind === 'note' && <NoteDialog node={dialog.node} onClose={close} />}
    </Ctx.Provider>
  );
}

function DialogShell({ title, icon, onClose, onSubmit, children }: { title: string; icon: ReactNode; onClose: () => void; onSubmit?: () => void; children: ReactNode }) {
  const ref = useRef<HTMLFormElement>(null);
  useDialog(ref, onClose);
  return (
    <Portal>
      <div className="palette-backdrop" onMouseDown={onClose}>
        <form
          ref={ref}
          className="confirm-dialog panel"
          role="dialog"
          aria-modal="true"
          aria-label={title}
          onMouseDown={(e) => e.stopPropagation()}
          onSubmit={(e) => {
            e.preventDefault();
            onSubmit?.();
          }}
        >
          <h3 className="confirm-title plain">
            {icon} {title}
          </h3>
          {children}
        </form>
      </div>
    </Portal>
  );
}

function TaskDialog({ node, onClose }: { node: ActionNode; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [title, setTitle] = useState(t('dash.task.prefill', { title: node.title ?? t('common.untitled') }));
  const [due, setDue] = useState('');
  const save = useMutation({
    mutationFn: () => api.createTask({ title: title.trim(), forNode: node.id, ...(due ? { due } : {}) }),
    onSuccess: () => {
      toast(due ? t('dash.task.createdDue', { date: formatDate(due) }) : t('dash.task.created'));
      void qc.invalidateQueries();
      onClose();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  return (
    <DialogShell title={t('dash.task.title')} icon={<ListPlus />} onClose={onClose} onSubmit={() => title.trim() && save.mutate()}>
      <label className="dash-field">
        <span>{t('dash.task.name')}</span>
        <input className="field" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} maxLength={300} />
      </label>
      <label className="dash-field">
        <span>{t('dash.task.due')}</span>
        <input className="field" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
      </label>
      <div className="confirm-actions">
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="btn primary" disabled={!title.trim() || save.isPending}>
          {t('dash.task.create')}
        </button>
      </div>
    </DialogShell>
  );
}

/** Pick an open case for an entry (or start a new one): the keyboard way to drop it on a case. */
export function CaseDialog({ node, onClose }: { node: ActionNode; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [creating, setCreating] = useState(false);
  const cases = useQuery({ queryKey: ['cases', 'open-all'], queryFn: () => api.cases() });
  const rows = (cases.data ?? []).filter((c) => c.status !== 'closed' && (c.title ?? '').toLowerCase().includes(q.trim().toLowerCase())).slice(0, 8);
  const add = useMutation({
    mutationFn: (caseId: string) => api.addCaseMember(caseId, node.id),
    onSuccess: (_r, caseId) => {
      const c = cases.data?.find((x) => x.id === caseId);
      toast(t('dash.case.added', { title: c?.title ?? t('common.untitled') }), { label: t('dash.open'), run: () => navigate(`/case/${caseId}`) });
      void qc.invalidateQueries();
      onClose();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  if (creating) return <NewCaseDialog nodeIds={[node.id]} onClose={onClose} />;
  return (
    <DialogShell title={t('dash.case.title', { title: node.title ?? t('common.untitled') })} icon={<Briefcase />} onClose={onClose} onSubmit={() => rows[0] && !add.isPending && add.mutate(rows[0].id)}>
      <input className="field" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('dash.case.filter')} aria-label={t('dash.case.filter')} />
      <div className="dash-pick" role="list">
        {cases.isPending && <div className="skeleton dash-pick-skel" aria-hidden="true" />}
        {rows.map((c) => (
          <button key={c.id} type="button" role="listitem" className="dash-pick-row" disabled={add.isPending} onClick={() => add.mutate(c.id)}>
            <NodeIcon type="case" size={15} />
            <span className="t">{c.title ?? t('common.untitled')}</span>
            <span className="faint tabular">{t('dash.case.members', { count: c.members })}</span>
          </button>
        ))}
        {cases.data && rows.length === 0 && <div className="feed-empty">{t('dash.case.none')}</div>}
      </div>
      <div className="confirm-actions">
        <button type="button" className="btn ghost" onClick={() => setCreating(true)}>
          <Plus /> {t('cases.new')}
        </button>
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
      </div>
    </DialogShell>
  );
}

function NoteDialog({ node, onClose }: { node: ActionNode; onClose: () => void }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const [text, setText] = useState('');
  const save = useMutation({
    mutationFn: () => api.eventNote(node.id, text),
    onSuccess: (r) => {
      toast(t('node.event.noteSaved'), { label: t('dash.open'), run: () => navigate(`/n/${r.nodeId}`) });
      void qc.invalidateQueries();
      onClose();
    },
    onError: (e) => toast(t('common.error', { message: (e as Error).message })),
  });
  return (
    <DialogShell title={t('dash.note.title', { title: node.title ?? t('common.untitled') })} icon={<NotebookPen />} onClose={onClose} onSubmit={() => text.trim() && save.mutate()}>
      <textarea
        className="field dash-note"
        autoFocus
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey) && text.trim()) save.mutate();
        }}
        placeholder={t('node.event.notePlaceholder')}
        aria-label={t('node.event.notePlaceholder')}
      />
      <div className="confirm-actions">
        <button type="button" className="btn" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button type="submit" className="btn primary" disabled={!text.trim() || save.isPending}>
          {t('common.save')}
        </button>
      </div>
    </DialogShell>
  );
}
