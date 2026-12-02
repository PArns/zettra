/**
 * Which new mails deserve a place on the dashboard, and in what order. Pure and rule-based (the
 * dashboard is a hot path: no model call). Only `normal` mails are ever candidates; spam and bulk
 * are filtered out before this runs.
 */

export type MailReason = 'deadline' | 'amount' | 'task' | 'case' | 'known';

export interface MailSignals {
  /** Days until the nearest deadline (a due field on the mail or an open task for it); negative = overdue. */
  dueInDays: number | null;
  hasAmount: boolean;
  openTasks: number;
  inCase: boolean;
  /** The sender wrote before or was written to: an existing relationship in the graph. */
  knownSender: boolean;
  /** Hours since the mail arrived. */
  ageHours: number;
}

export interface MailImportance {
  score: number;
  reasons: MailReason[];
}

export function mailImportance(s: MailSignals): MailImportance {
  let score = 0;
  const reasons: MailReason[] = [];
  if (s.dueInDays !== null) {
    score += s.dueInDays <= 3 ? 4 : s.dueInDays <= 7 ? 3 : 2;
    reasons.push('deadline');
  }
  if (s.openTasks > 0) {
    score += 2;
    reasons.push('task');
  }
  if (s.hasAmount) {
    score += 2;
    reasons.push('amount');
  }
  if (s.inCase) {
    score += 2;
    reasons.push('case');
  }
  if (s.knownSender) {
    score += 1;
    reasons.push('known');
  }
  // Fresh mail edges ahead of equally weighted older mail.
  if (s.ageHours < 24) score += 1;
  return { score, reasons };
}

/** Dashboard order: unread before read, then by importance, then newest first. */
export function compareImportantMails(
  a: { unread: boolean; score: number; date: string },
  b: { unread: boolean; score: number; date: string },
): number {
  return Number(b.unread) - Number(a.unread) || b.score - a.score || b.date.localeCompare(a.date);
}

const WEEKDAYS: Array<[RegExp, number]> = [
  [/sonntag|sunday/, 0],
  [/montag|monday/, 1],
  [/dienstag|tuesday/, 2],
  [/mittwoch|wednesday/, 3],
  [/donnerstag|thursday/, 4],
  [/freitag|friday/, 5],
  [/samstag|sonnabend|saturday/, 6],
];

/**
 * A deadline written as a relative day ("bis Freitag", "bis spätestens morgen", "by Monday"),
 * resolved against the day the mail was sent: the next such weekday (the same day counts), or
 * +1 / +2 days for morgen / übermorgen / tomorrow. Only for ranking — never stored as a field.
 */
export function relativeDeadline(text: string, sent: Date): Date | null {
  const m = /\b(?:bis|by|until|till)\s+(?:sp[äa]testens\s+|zum\s+|next\s+|n[äa]chsten?\s+)?([a-zäöüß]+)/i.exec(text);
  if (!m) return null;
  const word = m[1]!.toLowerCase();
  const day = new Date(sent.getFullYear(), sent.getMonth(), sent.getDate());
  const plus = (n: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + n);
  if (word === 'morgen' || word === 'tomorrow') return plus(1);
  if (word === 'übermorgen' || word === 'uebermorgen') return plus(2);
  if (word === 'heute' || word === 'today') return plus(0);
  const hit = WEEKDAYS.find(([re]) => re.test(word));
  if (!hit) return null;
  return plus((hit[1] - day.getDay() + 7) % 7);
}
