import { describe, expect, it } from 'vitest';
import { dueForBucket } from './dnd';

const daysFromToday = (iso: string) => Math.round((new Date(`${iso}T00:00:00`).getTime() - new Date(new Date().toDateString()).getTime()) / 86_400_000);

describe('dueForBucket', () => {
  it('keeps "soon" inside the reminder horizon and "later" past it', () => {
    expect(daysFromToday(dueForBucket('today'))).toBe(0);
    expect(daysFromToday(dueForBucket('week', 2))).toBeLessThanOrEqual(2);
    expect(daysFromToday(dueForBucket('week', 30))).toBeLessThanOrEqual(7);
    expect(daysFromToday(dueForBucket('later'))).toBe(14);
    expect(daysFromToday(dueForBucket('later', 30))).toBe(31);
  });
});
