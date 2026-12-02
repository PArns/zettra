/**
 * One way to say "when" and "how urgent" on the dashboard: relative text ("seit 3 T.", "heute",
 * "morgen", "in 8 T.", then "Do., 10.12.") and a colour by kind and days left.
 */
export type DueKind = 'cancel' | 'pay' | 'other';
export type Urgency = '' | 'soon' | 'today';

export function dueKind(taskKind: string | null | undefined): DueKind {
  return taskKind === 'cancel_review' || taskKind === 'cancel' ? 'cancel' : taskKind === 'pay' ? 'pay' : 'other';
}

/** Red for overdue, a cancellation window of two weeks or less, or a payment due today; amber shortly before. */
export function urgency(kind: DueKind, days: number): Urgency {
  if (days < 0) return 'today';
  if (kind === 'cancel') return days <= 14 ? 'today' : days <= 30 ? 'soon' : '';
  if (kind === 'pay') return days === 0 ? 'today' : days <= 3 ? 'soon' : '';
  return days === 0 ? 'today' : days <= 2 ? 'soon' : '';
}

/** Whole calendar days from `from` to `to` (local time): Monday 22:24 → Wednesday 08:00 is 2. */
export function calendarDays(from: Date, to: Date): number {
  const a = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const b = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}
