import { describe, expect, it } from 'vitest';
import { calendarDays, dueKind, urgency } from './due';

describe('due helpers', () => {
  it('colours by kind and days left', () => {
    expect(urgency(dueKind('cancel_review'), 13)).toBe('today');
    expect(urgency(dueKind('cancel_review'), 20)).toBe('soon');
    expect(urgency(dueKind('pay'), 1)).toBe('soon');
    expect(urgency(dueKind('pay'), 8)).toBe('');
    expect(urgency(dueKind('todo'), -3)).toBe('today');
    expect(urgency(dueKind('todo'), 8)).toBe('');
  });

  it('counts calendar days, not 24-hour blocks', () => {
    expect(calendarDays(new Date(2026, 10, 30, 22, 24), new Date(2026, 11, 2, 8, 0))).toBe(2);
    expect(calendarDays(new Date(2026, 11, 1, 23, 59), new Date(2026, 11, 2, 0, 1))).toBe(1);
    expect(calendarDays(new Date(2026, 11, 2, 1, 0), new Date(2026, 11, 2, 23, 0))).toBe(0);
  });
});
