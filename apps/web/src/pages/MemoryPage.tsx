import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Brain, Check, Pencil, Pin, PinOff, Search, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api, type Memory } from '../api';
import { PageHeader, useLeaving, useToast } from '../components/ui';
import { useT, type MessageKey } from '../i18n';

const KIND_LABEL: Record<string, MessageKey> = {
  fact: 'memory.kinds.fact',
  preference: 'memory.kinds.preference',
  person: 'memory.kinds.person',
  place: 'memory.kinds.place',
  routine: 'memory.kinds.routine',
  other: 'memory.kinds.misc',
};
const ORIGIN_LABEL: Record<string, MessageKey> = { user: 'memory.origin.user', zia: 'memory.origin.zia', agent: 'memory.origin.agent' };

/** Zia's memory: what Zia knows about the user, grouped by kind; confirm, edit, pin or forget. */
export function MemoryPage() {
  const t = useT();
  const [q, setQ] = useState('');
  const [dq, setDq] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setDq(q.trim()), 200);
    return () => clearTimeout(id);
  }, [q]);
  const list = useQuery({ queryKey: ['memory', dq], queryFn: () => api.memories(dq || undefined), placeholderData: keepPreviousData, retry: false });
  const { leaving, gone, remove, restore } = useLeaving();
  const items = (list.data ?? []).filter((m) => !gone.has(m.id) && m.review !== 'rejected');
  // Pinned first, then grouped by kind in a stable order.
  const kinds = [...new Set(items.map((m) => m.kind))].sort((a, b) => Object.keys(KIND_LABEL).indexOf(a) - Object.keys(KIND_LABEL).indexOf(b));
  const pinned = items.filter((m) => m.pinned);

  return (
    <div className="page wide">
      <PageHeader icon={Brain} title={t('memory.title')} lead={t('memory.lead')} />
      <label className="memory-search">
        <Search />
        <input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t('memory.search')} aria-label={t('memory.search')} />
      </label>
      {list.error && <div className="error-box">{(list.error as Error).message}</div>}
      {list.isSuccess && items.length === 0 && <div className="empty">{dq ? t('memory.emptySearch') : t('memory.empty')}</div>}
      {pinned.length > 0 && (
        <MemoryGroup title={t('memory.pin')} items={pinned} leaving={leaving} onGone={remove} onBack={restore} />
      )}
      {kinds.map((k) => (
        <MemoryGroup
          key={k}
          title={KIND_LABEL[k] ? t(KIND_LABEL[k]!) : k}
          items={items.filter((m) => m.kind === k && !m.pinned)}
          leaving={leaving}
          onGone={remove}
          onBack={restore}
        />
      ))}
    </div>
  );
}

function MemoryGroup({ title, items, leaving, onGone, onBack }: { title: string; items: Memory[]; leaving: ReadonlySet<string>; onGone: (id: string) => void; onBack: (id: string) => void }) {
  if (items.length === 0) return null;
  return (
    <section className="memory-group">
      <h3>{title}</h3>
      <div className="panel memory-list">
        {items.map((m) => (
          <MemoryRow key={m.id} m={m} leaving={leaving.has(m.id)} onGone={onGone} onBack={onBack} />
        ))}
      </div>
    </section>
  );
}

function MemoryRow({ m, leaving, onGone, onBack }: { m: Memory; leaving: boolean; onGone: (id: string) => void; onBack: (id: string) => void }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(m.text);
  const fail = (e: unknown) => toast(t('common.error', { message: (e as Error).message }));
  const update = useMutation({
    mutationFn: (patch: Parameters<typeof api.updateMemory>[1]) => api.updateMemory(m.id, patch),
    onSuccess: (_r, patch) => {
      if (patch.review === 'confirmed') toast(t('memory.confirmedToast'));
      else if (patch.text) toast(t('memory.saved'));
      void qc.invalidateQueries({ queryKey: ['memory'] });
    },
    onError: fail,
  });
  const forget = useMutation({
    mutationFn: () => api.forgetMemory(m.id),
    onMutate: () => onGone(m.id),
    onSuccess: () => {
      toast(t('memory.forgotten'));
      void qc.invalidateQueries({ queryKey: ['memory'] });
    },
    onError: (e) => {
      onBack(m.id);
      fail(e);
    },
  });
  const unconfirmed = m.review === 'unreviewed' && m.origin !== 'user';
  const originKey = ORIGIN_LABEL[m.origin];
  return (
    <div className={`memory-row ${unconfirmed ? 'unconfirmed' : ''} ${leaving ? 'leaving' : ''}`}>
      {editing ? (
        <form
          className="memory-edit"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim() && text.trim() !== m.text) update.mutate({ text: text.trim() });
            setEditing(false);
          }}
        >
          <input className="field" autoFocus value={text} onChange={(e) => setText(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setEditing(false)} aria-label={t('memory.edit')} />
          <button type="submit" className="btn sm primary">
            {t('memory.save')}
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setEditing(false)}>
            {t('memory.cancel')}
          </button>
        </form>
      ) : (
        <>
          <div className="memory-body">
            <div className="memory-text">{m.text}</div>
            <div className="memory-meta">
              {originKey ? t(originKey) : m.origin}
              {unconfirmed && <span className="memory-flag">{t('memory.unconfirmed')}</span>}
            </div>
          </div>
          <div className="memory-actions">
            {unconfirmed && (
              <button type="button" className="btn sm" onClick={() => update.mutate({ review: 'confirmed' })}>
                <Check /> {t('memory.confirm')}
              </button>
            )}
            <button type="button" className="icon-btn" aria-label={t('memory.edit')} title={t('memory.edit')} onClick={() => setEditing(true)}>
              <Pencil />
            </button>
            <button type="button" className="icon-btn" aria-label={m.pinned ? t('memory.unpin') : t('memory.pin')} title={m.pinned ? t('memory.unpin') : t('memory.pin')} onClick={() => update.mutate({ pinned: !m.pinned })}>
              {m.pinned ? <PinOff /> : <Pin />}
            </button>
            <button type="button" className="icon-btn no" aria-label={t('memory.forget')} title={t('memory.forget')} onClick={() => forget.mutate()}>
              <X />
            </button>
          </div>
        </>
      )}
    </div>
  );
}
