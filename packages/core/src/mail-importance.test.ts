import { describe, expect, it } from 'vitest';
import { compareImportantMails, mailImportance, relativeDeadline, type MailSignals } from './mail-importance.js';

const plain: MailSignals = { dueInDays: null, hasAmount: false, openTasks: 0, inCase: false, knownSender: false, ageHours: 48 };

describe('mail importance', () => {
  it('a plain old mail from a stranger scores zero, with no reasons', () => {
    expect(mailImportance(plain)).toEqual({ score: 0, reasons: [] });
  });

  it('a near deadline outweighs a distant one, and overdue counts as near', () => {
    const near = mailImportance({ ...plain, dueInDays: 2 }).score;
    const week = mailImportance({ ...plain, dueInDays: 6 }).score;
    const far = mailImportance({ ...plain, dueInDays: 30 }).score;
    const overdue = mailImportance({ ...plain, dueInDays: -1 }).score;
    expect(near).toBeGreaterThan(week);
    expect(week).toBeGreaterThan(far);
    expect(overdue).toBe(near);
  });

  it('adds up every signal and names it', () => {
    const r = mailImportance({ dueInDays: 1, hasAmount: true, openTasks: 2, inCase: true, knownSender: true, ageHours: 3 });
    expect(r.reasons).toEqual(['deadline', 'task', 'amount', 'case', 'known']);
    expect(r.score).toBe(4 + 2 + 2 + 2 + 1 + 1);
  });

  it('a fresh mail edges ahead of the same mail a day later', () => {
    expect(mailImportance({ ...plain, ageHours: 2 }).score).toBeGreaterThan(mailImportance(plain).score);
  });

  it('orders unread first, then by score, then newest', () => {
    const rows = [
      { id: 'read-high', unread: false, score: 9, date: '2026-12-02' },
      { id: 'unread-low-old', unread: true, score: 1, date: '2026-11-30' },
      { id: 'unread-low-new', unread: true, score: 1, date: '2026-12-01' },
      { id: 'unread-high', unread: true, score: 5, date: '2026-11-20' },
    ];
    expect(rows.sort(compareImportantMails).map((r) => r.id)).toEqual(['unread-high', 'unread-low-new', 'unread-low-old', 'read-high']);
  });

  it('reads relative deadlines against the day the mail was sent', () => {
    const monday = new Date(2026, 10, 30, 22, 24); // Mon 30.11.2026
    const ymd = (d: Date | null) => d && `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    expect(ymd(relativeDeadline('Bitte gib mir bis Freitag Rückmeldung.', monday))).toBe('2026-12-4');
    expect(ymd(relativeDeadline('Angebot – bitte bis spätestens Montag prüfen', monday))).toBe('2026-11-30');
    expect(ymd(relativeDeadline('Please reply by Wednesday', monday))).toBe('2026-12-2');
    expect(ymd(relativeDeadline('bis morgen', monday))).toBe('2026-12-1');
    expect(relativeDeadline('bis bald, Jana', monday)).toBeNull();
    expect(relativeDeadline('Schönes Wochenende', monday)).toBeNull();
  });
});
