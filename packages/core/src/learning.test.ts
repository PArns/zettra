/**
 * Learning challenge (pure logic): the rules that decide what Zettra learns from feedback and what
 * it must resist. Each test states the scenario and the expectation.
 */
import { describe, expect, it } from 'vitest';
import { decideDomain, emailDomains, evidenceVotes, isFreemail } from './domain.js';
import { planMerge } from './merge.js';
import { cosine, matchVoice, updateVoiceprint } from './speakers.js';
import { memoryKey } from './zia.js';

const unit = (v: number[]) => {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
};

describe('domain evidence (feedback → votes)', () => {
  it('one wrong user decision does not flip a well-established sender (feedback poisoning)', () => {
    const v = evidenceVotes([
      { domain: 'arbeit', confirmed: 9, unreviewed: 0 },
      { domain: 'privat', confirmed: 1, unreviewed: 0, latest: '2026-12-01' },
    ]);
    expect(v.get('arbeit')!).toBeGreaterThan(v.get('privat')! * 3);
  });

  it('100 confirmations against 3 outliers do not tie at the cap (majority is kept)', () => {
    const v = evidenceVotes([
      { domain: 'arbeit', confirmed: 100, unreviewed: 0 },
      { domain: 'privat', confirmed: 3, unreviewed: 0 },
    ]);
    expect(v.get('arbeit')!).toBeGreaterThan(2.5);
    expect(v.get('privat')!).toBeLessThan(0.2);
  });

  it('machine guesses never outvote a user decision, however many there are (invariant 14)', () => {
    const v = evidenceVotes([
      { domain: 'arbeit', confirmed: 0, unreviewed: 50 },
      { domain: 'privat', confirmed: 1, unreviewed: 0 },
    ]);
    expect([...v.keys()]).toEqual(['privat']);
  });

  it('guesses alone are weak (0.3 each) and capped', () => {
    expect(evidenceVotes([{ domain: 'arbeit', confirmed: 0, unreviewed: 1 }]).get('arbeit')).toBeCloseTo(0.3);
    expect(evidenceVotes([{ domain: 'arbeit', confirmed: 0, unreviewed: 1000 }]).get('arbeit')).toBe(3);
  });

  it('drift: on an even split the newest user decision wins; old decisions alone still count', () => {
    const tie = evidenceVotes([
      { domain: 'arbeit', confirmed: 3, unreviewed: 0, latest: '2026-01-01' },
      { domain: 'verein', confirmed: 3, unreviewed: 0, latest: '2026-06-01' },
    ]);
    expect(decideDomain([...tie].map(([domain, weight]) => ({ domain, weight, source: 'email_domain', reason: '' }))).domain).toBe('verein');
  });

  it('conflicting equal votes resolve deterministically (alphabetical), never randomly', () => {
    const votes = [
      { domain: 'privat', weight: 4, source: 'rule' as const, reason: 'a' },
      { domain: 'arbeit', weight: 4, source: 'rule' as const, reason: 'b' },
    ];
    expect(decideDomain(votes).domain).toBe('arbeit');
    expect(decideDomain([...votes].reverse()).domain).toBe('arbeit');
  });

  it('generic signals: freemail domains are never learning signals', () => {
    expect(emailDomains(['a@gmail.com', 'b@GMX.de', 'c@stadtwerke.de'])).toEqual(['stadtwerke.de']);
    expect(isFreemail('@Gmail.com')).toBe(true);
    expect(isFreemail('stadtwerke.de')).toBe(false);
  });
});

describe('merge plan (user decisions survive re-runs)', () => {
  const ex = (id: string, identity: string, review: 'unreviewed' | 'confirmed' | 'corrected' | 'rejected', origin = 'model') => ({ id, identity, slot: identity.split(/[:=]/)[0]!, review, origin });

  it('a rejected value is never re-created (invariant 4)', () => {
    const p = planMerge([ex('1', 'tagged_with:t1', 'rejected')], [{ identity: 'tagged_with:t1', slot: 'tagged_with' }], { managedSlots: ['tagged_with'] });
    expect(p.insert).toEqual([]);
    expect(p.suppressed).toHaveLength(1);
  });

  it('a corrected single-valued field blocks every new machine value for that slot (invariant 5)', () => {
    const p = planMerge([ex('1', 'amount=12', 'corrected', 'user')], [{ identity: 'amount=99', slot: 'amount' }], { managedSlots: ['amount'] });
    expect(p.insert).toEqual([]);
    expect(p.remove).toEqual([]);
  });

  it('agent proposals are neither confirmed nor withdrawn by a pipeline run (invariant 13)', () => {
    const p = planMerge([ex('1', 'tagged_with:t9', 'unreviewed', 'agent')], [], { managedSlots: ['tagged_with'] });
    expect(p.remove).toEqual([]);
    expect(p.update).toEqual([]);
  });

  it('is idempotent: the same proposal twice changes nothing the second time', () => {
    const first = planMerge([], [{ identity: 'tagged_with:t1', slot: 'tagged_with' }], { managedSlots: ['tagged_with'] });
    expect(first.insert).toHaveLength(1);
    const second = planMerge([ex('1', 'tagged_with:t1', 'unreviewed')], [{ identity: 'tagged_with:t1', slot: 'tagged_with' }], { managedSlots: ['tagged_with'] });
    expect(second.insert).toEqual([]);
    expect(second.remove).toEqual([]);
  });
});

describe('memory keys (dedup without merging different meanings)', () => {
  it('case, punctuation, articles and whitespace collapse to one meaning', () => {
    expect(memoryKey('Die Miete wird am Ersten bezahlt.')).toBe(memoryKey('miete  wird am ersten bezahlt'));
  });
  it('a different number or a swapped role is a different memory (no fuzzy merge)', () => {
    expect(memoryKey('Zahlt die Miete am 1.')).not.toBe(memoryKey('Zahlt die Miete am 3.'));
    expect(memoryKey('Anna schuldet Ben 50 €')).not.toBe(memoryKey('Ben schuldet Anna 50 €'));
  });
});

describe('voices', () => {
  const dims = 16;
  const axis = (i: number, noise = 0) => unit(Array.from({ length: dims }, (_x, k) => (k === i ? 1 : noise * Math.sin(k + i))));

  it('two similar voices are asked about, never matched', () => {
    const anna = axis(0);
    const sister = unit(anna.map((v, k) => v + (k === 1 ? 0.25 : 0)));
    const sample = unit(anna.map((v, k) => v + (k === 1 ? 0.12 : 0)));
    expect(cosine(sample, anna)).toBeGreaterThan(0.75);
    expect(cosine(sample, sister)).toBeGreaterThan(0.75);
    const m = matchVoice(sample, [
      { personId: 'anna', embedding: anna, samples: 60 },
      { personId: 'sister', embedding: sister, samples: 60 },
    ]);
    expect(m.decision).toBe('ask');
  });

  it('one long wrong sample does not hijack an established voiceprint (quantified)', () => {
    const anna = axis(0);
    const ben = axis(1);
    // 120 s of Anna, then a wrong answer attributes 600 s of Ben to her.
    const after = updateVoiceprint(anna, 120, ben, 600);
    // Before the fix the print moved ~98 % towards Ben (cos to Anna 0.196) and then matched Ben.
    expect(cosine(after, anna)).toBeGreaterThan(0.85);
    expect(cosine(after, ben)).toBeLessThan(0.5);
    expect(matchVoice(anna, [{ personId: 'anna', embedding: after, samples: 2 }]).decision).toBe('match');
    expect(matchVoice(ben, [{ personId: 'anna', embedding: after, samples: 2 }]).decision).not.toBe('match');
  });

  it('a young print still learns fast, and consistent samples win over one wrong one', () => {
    const anna = axis(0);
    const ben = axis(1);
    // A 5 s print is replaced quickly by 30 s of real speech.
    expect(cosine(updateVoiceprint(ben, 5, anna, 30), anna)).toBeGreaterThan(0.95);
    let p = updateVoiceprint(null, 0, anna, 20);
    let seconds = 20;
    p = updateVoiceprint(p, seconds, ben, 20);
    seconds += 20;
    for (let i = 0; i < 6; i++) {
      p = updateVoiceprint(p, seconds, anna, 20);
      seconds += 20;
    }
    expect(cosine(p, anna)).toBeGreaterThan(0.95);
  });
});
