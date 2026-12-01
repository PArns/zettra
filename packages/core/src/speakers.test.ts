import { describe, expect, it } from 'vitest';
import { alignMarks, assignSpeakers, matchVoice, pickSnippet, updateVoiceprint } from './speakers.js';

const unit = (v: number[]) => {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
};

describe('speakers', () => {
  it('assigns each transcript segment the speaker that overlaps it most', () => {
    const r = assignSpeakers(
      [
        { start: 0, end: 4, text: 'Hallo zusammen' },
        { start: 4, end: 9, text: 'Danke, ich fange an' },
        { start: 20, end: 22, text: 'Stille davor' },
      ],
      [
        { start: 0, end: 4.5, speaker: 'A' },
        { start: 4.5, end: 10, speaker: 'B' },
      ],
    );
    expect(r.map((s) => s.speaker)).toEqual(['A', 'B', null]);
  });

  it('matches known voices, asks when unsure or when two voices are close, and flags strangers', () => {
    const anna = unit([1, 0.1, 0]);
    const ben = unit([0.1, 1, 0]);
    const prints = [
      { personId: 'anna', embedding: anna, samples: 5 },
      { personId: 'ben', embedding: ben, samples: 5 },
    ];
    expect(matchVoice(unit([1, 0.15, 0.05]), prints)).toMatchObject({ decision: 'match', personId: 'anna' });
    expect(matchVoice(unit([0.7, 0.65, 0.3]), prints).decision).toBe('ask');
    expect(matchVoice(unit([0, 0, 1]), prints)).toMatchObject({ decision: 'unknown', personId: null });
    expect(matchVoice(unit([1, 0, 0]), []).decision).toBe('unknown');
  });

  it('voiceprints move towards new confirmed samples and stay normalised', () => {
    const v = updateVoiceprint(unit([1, 0]), 1, unit([0, 1]), 1);
    expect(v[0]).toBeCloseTo(Math.SQRT1_2, 5);
    expect(Math.hypot(v[0]!, v[1]!)).toBeCloseTo(1, 5);
  });

  it('picks a clear snippet of 3–12 s', () => {
    expect(pickSnippet([{ start: 0, end: 2, speaker: 'A' }, { start: 10, end: 40, speaker: 'A' }], 'A')).toEqual({ start: 19, end: 31 });
  });

  it('aligns notes with what was being said, or just before', () => {
    const utterances = [
      { start: 0, end: 5 },
      { start: 5, end: 12 },
      { start: 60, end: 70 },
    ];
    const m = alignMarks([{ id: 'a', t: 3 }, { id: 'b', t: 15 }, { id: 'c', t: 50 }], utterances);
    expect([m.get('a'), m.get('b'), m.get('c')]).toEqual([0, 1, undefined]);
  });
});
