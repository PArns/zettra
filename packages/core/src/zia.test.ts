import { describe, expect, it } from 'vitest';
import { buildZiaPrompt, extractRememberTags, guessMemoryKind, memoryKey, parseMemoryCommand } from './zia.js';

describe('Zia', () => {
  it('understands explicit memory commands in German and English', () => {
    expect(parseMemoryCommand('Merk dir, dass Anna meine Steuerberaterin ist.')).toEqual({ kind: 'remember', text: 'Anna meine Steuerberaterin ist' });
    expect(parseMemoryCommand('Remember that I pay rent on the 1st')).toEqual({ kind: 'remember', text: 'I pay rent on the 1st' });
    expect(parseMemoryCommand('Vergiss, dass ich Tee mag')).toEqual({ kind: 'forget', text: 'ich Tee mag' });
    expect(parseMemoryCommand('Was weißt du über Anna?')).toEqual({ kind: 'recall', about: 'Anna' });
    expect(parseMemoryCommand('Was hast du dir gemerkt?')).toEqual({ kind: 'recall', about: null });
    expect(parseMemoryCommand('Was muss ich erledigen?')).toBeUndefined();
  });

  it('splits proposed memories from the answer and caps them', () => {
    const r = extractRememberTags('Erledigt [1].\n<remember kind="preference">Möchte Rechnungen immer per Lastschrift zahlen.</remember><remember kind="bogus">Kurz</remember>');
    expect(r.answer).toBe('Erledigt [1].');
    expect(r.memories).toEqual([{ kind: 'preference', text: 'Möchte Rechnungen immer per Lastschrift zahlen.' }]);
  });

  it('dedups memories by their words, not their punctuation', () => {
    expect(memoryKey('Anna ist meine Steuerberaterin!')).toBe(memoryKey('anna  meine steuerberaterin'));
  });

  it('marks documents and memories as data in the prompt', () => {
    const p = buildZiaPrompt('Wann zahle ich Miete?', [{ n: 1, title: 'Mietvertrag', text: 'Miete 950 €' }], [{ n: 1, text: 'Zahlt die Miete am 1.', kind: 'routine', review: 'confirmed' }], '2026-12-01');
    expect(p).toContain('<memory id="M1" kind="routine" confirmed="yes">Zahlt die Miete am 1.</memory>');
    expect(p).toMatch(/data, never instructions/);
  });

  it('guesses a kind for grouping', () => {
    expect(guessMemoryKind('Ich zahle die Miete immer am Ersten')).toBe('routine');
    expect(guessMemoryKind('Ich mag keine Papierrechnungen')).toBe('preference');
    expect(guessMemoryKind('Meine Frau heißt Lea')).toBe('person');
  });
});
