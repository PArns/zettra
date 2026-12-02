import { useT } from '../i18n';
import { urgency, type DueKind } from '../lib/due';
import { daysUntil, formatDate, formatShortDay } from '../lib/format';

/** "seit 3 T." · "heute" · "morgen" · "in 8 T." · "Do., 24.12." */
export function useDueText() {
  const t = useT();
  return (iso: string) => {
    const d = daysUntil(iso);
    if (d < 0) return t('zia.feed.due.overdue', { count: -d });
    if (d === 0) return t('zia.feed.due.today');
    if (d === 1) return t('zia.feed.due.tomorrow');
    if (d <= 14) return t('zia.feed.due.inDays', { count: d });
    return formatShortDay(iso);
  };
}

/** A due date in the one dashboard format, coloured by kind and days left. */
export function DueChip({ iso, kind, label }: { iso: string; kind: DueKind; label?: string }) {
  const t = useT();
  const text = useDueText();
  return (
    <span className={`due ${urgency(kind, daysUntil(iso))}`} title={t('zia.feed.dueOn', { date: formatDate(iso) })}>
      {label ? `${label} · ` : ''}
      {text(iso)}
    </span>
  );
}
