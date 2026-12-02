import { AlarmClockCheck, CheckSquare2, Clock, Flag, Square, TrendingUp } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useT } from '../i18n';
import { accountHue, isOverdue, itemHref, itemTitle, type CalItem } from '../lib/calendar';
import { nodeDragProps, useDropTarget } from '../lib/dnd';
import { fieldLabel, formatTime } from '../lib/format';
import { useDropActions } from './drop';
import { NodeIcon } from './ui';

/**
 * One calendar entry, in the shape of its kind: an event is a source-coloured bar with its time,
 * a task a checkbox line (red when overdue), a deadline a flag, a document a quiet line. Tasks
 * drag to other days; events take files and nodes as notes.
 */
export function CalendarItem({ item, compact = false }: { item: CalItem; compact?: boolean }) {
  const t = useT();
  const navigate = useNavigate();
  const actions = useDropActions();
  const title = itemTitle(item) ?? t('common.untitled');
  const eventTarget = item.kind === 'event' ? { id: item.id, type: 'event', title: item.title } : null;
  const drop = useDropTarget(eventTarget ? actions.ontoNode(eventTarget) : null);
  const open = () => navigate(itemHref(item));

  const drag =
    item.kind === 'task'
      ? nodeDragProps({ id: item.id, type: 'task', title: item.title, bucket: 'calendar', due: item.date.slice(0, 10) })
      : item.kind === 'event'
        ? nodeDragProps({ id: item.id, type: 'event', title: item.title })
        : item.kind === 'deadline'
          ? nodeDragProps({ id: item.nodeId, type: 'document', title: item.nodeTitle })
          : nodeDragProps({ id: item.id, type: item.type, title: item.title });

  let icon = null;
  let meta = '';
  let style: React.CSSProperties | undefined;
  if (item.kind === 'event') {
    // A clock, so an event never reads as a checkbox (that is the task's icon).
    icon = <Clock />;
    meta = item.allDay ? t('calendar.allDay') : formatTime(new Date(item.start));
    style = { ['--src' as string]: String(accountHue(item)) };
  } else if (item.kind === 'task') {
    icon = item.done ? <CheckSquare2 /> : item.taskKind === 'price_change' ? <TrendingUp /> : isOverdue(item) ? <AlarmClockCheck /> : <Square />;
  } else if (item.kind === 'deadline') {
    icon = <Flag />;
    meta = fieldLabel(item.key);
  } else {
    icon = <NodeIcon type={item.type} size={13} />;
  }
  const cls = [
    'cal-item',
    `k-${item.kind}`,
    isOverdue(item) ? 'overdue' : '',
    item.kind === 'task' && item.done ? 'done' : '',
    compact ? 'compact' : '',
    drop.over ? 'drop-over' : '',
    eventTarget ? 'drop-target' : '',
  ].join(' ');
  const label = `${item.kind === 'deadline' ? `${fieldLabel(item.key)}: ` : ''}${title}`;
  return (
    <button
      type="button"
      className={cls}
      style={style}
      onClick={(e) => {
        e.stopPropagation();
        open();
      }}
      title={meta ? `${meta} · ${label}` : label}
      aria-label={label}
      {...drag}
      {...drop.props}
    >
      <span className="ci-ico">{icon}</span>
      {item.kind === 'event' && !compact && <span className="ci-time">{meta}</span>}
      <span className="ci-title">{title}</span>
      {item.kind === 'deadline' && !compact && <span className="ci-meta">{meta}</span>}
    </button>
  );
}
