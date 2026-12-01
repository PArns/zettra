import type { CalDeadline, CalDocument, CalEvent, CalTask, CalendarRange } from '../api';

/** Calendar maths on local `YYYY-MM-DD` strings: no time zones, no off-by-one at midnight. */

export function ymd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
export function parseYmd(s: string): Date {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y!, (m ?? 1) - 1, d ?? 1);
}
export function addDays(s: string, n: number): string {
  const d = parseYmd(s);
  d.setDate(d.getDate() + n);
  return ymd(d);
}
export function addMonths(s: string, n: number): string {
  const d = parseYmd(s);
  d.setDate(1);
  d.setMonth(d.getMonth() + n);
  return ymd(d);
}
/** Monday of the week containing `s`. */
export function startOfWeek(s: string): string {
  const d = parseYmd(s);
  const dow = (d.getDay() + 6) % 7;
  return addDays(s, -dow);
}
export function startOfMonth(s: string): string {
  return `${s.slice(0, 7)}-01`;
}
export const today = () => ymd(new Date());

export type CalItem = CalEvent | CalTask | CalDeadline | CalDocument;
export type CalKind = CalItem['kind'];
export const CAL_KINDS: CalKind[] = ['event', 'task', 'deadline', 'document'];

/** The local day an item belongs to. */
export function dayOf(item: CalItem): string {
  return item.kind === 'event' ? ymd(new Date(item.start)) : item.date.slice(0, 10);
}

/** Items per day, events first (by time), then deadlines, tasks, documents. */
export function groupByDay(r: CalendarRange | undefined, show: Set<CalKind>): Map<string, CalItem[]> {
  const out = new Map<string, CalItem[]>();
  if (!r) return out;
  const order: Record<CalKind, number> = { event: 0, deadline: 1, task: 2, document: 3 };
  const all: CalItem[] = [...r.events, ...r.deadlines, ...r.tasks, ...r.documents].filter((i) => show.has(i.kind));
  for (const i of all) {
    const d = dayOf(i);
    const list = out.get(d) ?? [];
    list.push(i);
    out.set(d, list);
  }
  for (const list of out.values())
    list.sort((a, b) => order[a.kind] - order[b.kind] || (a.kind === 'event' && b.kind === 'event' ? a.start.localeCompare(b.start) : 0));
  return out;
}

/** Where an item opens: its own node, or the node it is about. */
export function itemHref(i: CalItem): string {
  if (i.kind === 'task') return `/n/${i.nodeId ?? i.id}`;
  if (i.kind === 'deadline') return `/n/${i.nodeId}`;
  return `/n/${i.id}`;
}

export function itemTitle(i: CalItem): string | null {
  return i.kind === 'deadline' ? i.nodeTitle : i.title;
}

export function isOverdue(i: CalItem, now = today()): boolean {
  return i.kind === 'task' && !i.done && i.date.slice(0, 10) < now;
}

/** A stable colour per calendar account, so each source reads as one hue. */
export function accountHue(e: CalEvent): number {
  const key = e.accountId ?? e.accountName ?? 'local';
  let h = 0;
  for (const c of key) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
