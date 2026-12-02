import { CalendarClock } from 'lucide-react';
import { useCallback, useRef, useState } from 'react';
import { useDismiss, useMenuKeys } from '../components/ui';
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
  const close = useCallback(() => setOpen(false), []);
  useDismiss(open, close, ref);
  const keys = useMenuKeys(open, close);
  const node = { id: task.id, type: 'task', title: task.title };
  return (
    <div className="menu-wrap" ref={ref}>
      <button type="button" className={className} tabIndex={label ? 0 : -1} title={t('dnd.reschedule')} aria-label={t('dnd.reschedule')} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <CalendarClock /> {label && t('dnd.reschedule')}
      </button>
      {open && (
        <div className="menu" role="menu" {...keys}>
          {(['today', 'week', 'later'] as const).map((b) => (
            <button
              key={b}
              role="menuitem"
              type="button"
              tabIndex={-1}
              onClick={() => {
                setOpen(false);
                ref.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus();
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

