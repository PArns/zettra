import { describe, expect, it } from 'vitest';
import { parseQuestion } from './ask.js';
import { actionTitle, builtinTitle, fmtMoney, resolveLocale } from './locale.js';

describe('locale', () => {
  it('resolves the explicit choice first, then Accept-Language, default German', () => {
    expect(resolveLocale('en', 'de-DE,de;q=0.9')).toBe('en');
    expect(resolveLocale(undefined, 'en-US,en;q=0.9')).toBe('en');
    expect(resolveLocale(undefined, 'fr-FR, de;q=0.5')).toBe('de');
    expect(resolveLocale(undefined, undefined)).toBe('de');
  });

  it('renders task titles and money per language with plain spaces', () => {
    expect(actionTitle('pay', { name: 'Telekom', amount: 39.95 }, 'de')).toBe('Telekom bezahlen: 39,95 €');
    expect(actionTitle('pay', { name: 'Telekom', amount: 39.95 }, 'en')).toBe('Pay Telekom: €39.95');
    expect(actionTitle('cancel_review', { name: 'Allianz' }, 'en')).toBe('Allianz: cancel or keep?');
    expect(fmtMoney(1234.5, 'de')).toBe('1.234,50 €');
  });

  it('translates built-in titles only while the user has not renamed them', () => {
    expect(builtinTitle('arbeit', 'Arbeit', 'en')).toBe('Work');
    expect(builtinTitle('arbeit', 'Firma', 'en')).toBe('Firma');
    expect(builtinTitle('steuer', 'Steuer', 'de')).toBe('Steuer');
  });

  it('understands English questions', () => {
    expect(parseQuestion('What are my fixed costs?').kind).toBe('fixed_costs');
    expect(parseQuestion('Which contracts can I cancel?').kind).toBe('contracts');
    expect(parseQuestion('What do I have to do?').kind).toBe('tasks');
    expect(parseQuestion('What is due this week?')).toMatchObject({ kind: 'deadlines', horizonDays: 7 });
    expect(parseQuestion('How much did I spend on insurance last year?', new Date('2026-12-01'))).toMatchObject({ kind: 'spending', year: 2025 });
  });
});

describe('cancellation phrasing', async () => {
  const { parseContractTerms } = await import('./contract.js');
  it('reads "Kündigung bis … möglich" and "kündbar bis …" as the last day to cancel', () => {
    expect(parseContractTerms('Vertragsende: 15.01.2027. Kündigung bis 15.12.2026 möglich.', new Date('2026-12-01')).cancelBy).toBe('2026-12-15');
    expect(parseContractTerms('Der Vertrag ist kündbar bis 20.12.2026.', new Date('2026-12-01')).cancelBy).toBe('2026-12-20');
  });
});
