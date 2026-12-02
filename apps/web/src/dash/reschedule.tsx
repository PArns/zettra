import { CalendarClock } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { TaskItem } from '../api';
import { useDropActions } from '../components/drop';
import { useT, type MessageKey } from '../i18n';
import { dueForBucket } from '../lib/dnd';
import { useSoonDays } from '../components/ReminderFields';

export const BUCKET_LABEL: Record<'today' | 'week' | 'later', MessageKey> = {
  today: 'dnd.moveToday',
  week: 'dnd.moveWeek',
  later: 'dnd.moveLater',
};

/** The click alternative to dragging a task between buckets. */
export function RescheduleButton({ task, className = 'icon-btn', label = false }: { task: Pick<TaskItem, 'id' | 'title'>; className?: string; label?: boolean }) {
  const t = useT();
  const actions = useDropActions();
  const soonDays = useSoonDays();
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);
  const node = { id: task.id, type: 'task', title: task.title };
  return (
    <div className="menu-wrap" ref={ref}>
      <button type="button" className={className} tabIndex={label ? 0 : -1} title={t('dnd.reschedule')} aria-label={t('dnd.reschedule')} aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <CalendarClock /> {label && t('dnd.reschedule')}
      </button>
      {open && (
        <div className="menu" role="menu">
          {(['today', 'week', 'later'] as const).map((b) => (
            <button
              key={b}
              role="menuitem"
              type="button"
              onClick={() => {
                setOpen(false);
                void actions.reschedule(node, dueForBucket(b, soonDays), t(`zia.feed.buckets.${b}`));
              }}
            >
              {t(BUCKET_LABEL[b])}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

