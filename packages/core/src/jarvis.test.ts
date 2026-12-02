import { describe, expect, it } from 'vitest';
import {
  addPeriod,
  buildGiroCode,
  cancellationLetter,
  deterministicFacts,
  detectActions,
  detectIssuer,
  extractDates,
  extractRecurring,
  extractRelativeDue,
  extractiveAnswer,
  findAppointment,
  GiroCodeError,
  heuristicEnrichment,
  monthlyEquivalent,
  parseContractTerms,
  parseQuestion,
  pickDeadlines,
  validateCitations,
} from './index.js';

const NOW = new Date('2026-12-01T10:00:00Z');

describe('due-date phrasings', () => {
  it('understands "zu zahlen bis", "Abgabe bis" and friends', () => {
    const dates = extractDates('Betrag zu zahlen bis 15.12.2026. Abgabe bis 31.12.2026. Kunde seit 01.01.2010.');
    expect(pickDeadlines(dates).map((d) => [d.label, d.date])).toEqual([
      ['zu zahlen bis', '2026-12-15'],
      ['abgabe bis', '2026-12-31'],
    ]);
  });

  it('resolves immediate and relative deadlines', () => {
    expect(extractRelativeDue('Der Betrag ist sofort fällig.', '2026-11-20', NOW)).toMatchObject({ date: '2026-11-20', kind: 'immediate' });
    expect(extractRelativeDue('Heute fällig: 12,00 €', '2026-11-20', NOW)).toMatchObject({ date: '2026-12-01', kind: 'immediate' });
    expect(extractRelativeDue('Zahlbar innerhalb von 14 Tagen ohne Abzug.', '2026-11-20', NOW)).toMatchObject({ date: '2026-12-04', kind: 'relative' });
    expect(extractRelativeDue('Zahlungsziel: 30 Tage netto', '2026-11-30', NOW)!.date).toBe('2026-12-30');
    expect(extractRelativeDue('Vielen Dank für Ihren Einkauf.', '2026-11-30', NOW)).toBeUndefined();
  });

  it('feeds relative deadlines into the enrichment', () => {
    const e = heuristicEnrichment({ text: 'Rechnung\nRechnungsdatum: 20.11.2026\nGesamtbetrag 49,00 €\nZahlbar innerhalb von 14 Tagen.' });
    expect(e.fields.find((f) => f.key === 'due_date')?.valueDate).toBe('2026-12-04');
  });
});

describe('recurring costs + issuer', () => {
  it('finds monthly, yearly and quarterly amounts', () => {
    expect(extractRecurring('Ihr Tarif kostet monatlich 39,95 €')).toMatchObject({ amount: 39.95, interval: 'month' });
    expect(extractRecurring('Jahresbeitrag 684,20 €')).toMatchObject({ amount: 684.2, interval: 'year' });
    expect(extractRecurring('12,50 € pro Quartal')).toMatchObject({ amount: 12.5, interval: 'quarter' });
    expect(extractRecurring('Gesamtbetrag 10,00 €')).toBeUndefined();
    expect(monthlyEquivalent(684.2, 'year')).toBe(57.02);
  });

  it('detects the issuer from the letterhead', () => {
    expect(detectIssuer('Telekom Deutschland GmbH, Postfach 1234\nRechnung')).toBe('Telekom Deutschland GmbH');
    expect(detectIssuer('Finanzamt Berlin-Mitte\nBescheid')).toBe('Finanzamt Berlin-Mitte');
    expect(detectIssuer('Hallo Max,\nwie geht es dir?')).toBeUndefined();
  });
});

describe('contract radar', () => {
  it('computes cancel-by from end date and notice period', () => {
    const t = parseContractTerms('Vertragsende: 31.03.2027. Kündigungsfrist drei Monate.', NOW);
    expect(t).toMatchObject({ end: '2027-03-31', noticePeriod: { value: 3, unit: 'month' }, cancelBy: '2026-12-31' });
  });

  it('derives the end from start + minimum term and rolls forward with renewal', () => {
    const t = parseContractTerms(
      'Vertragsbeginn: 01.02.2024. Mindestlaufzeit 24 Monate. Der Vertrag verlängert sich automatisch um 12 Monate. Kündigungsfrist 1 Monat.',
      NOW,
    );
    expect(t.end).toBe('2026-01-31');
    expect(t.effectiveEnd).toBe('2027-01-31');
    expect(t.cancelBy).toBe('2026-12-31');
  });

  it('uses an explicit "spätestens bis" when no notice period is given', () => {
    expect(parseContractTerms('Kündigung zum 31.12.2026 möglich, spätestens bis 30.11.2026', NOW).cancelBy).toBe('2026-11-30');
  });

  it('clamps month arithmetic to month ends', () => {
    expect(addPeriod('2026-03-31', { value: 1, unit: 'month' }, -1)).toBe('2026-02-28');
  });

  it('drafts a cancellation letter', () => {
    const letter = cancellationLetter({ issuer: 'Telekom Deutschland GmbH', contractNo: 'V-1', effectiveEnd: '2027-01-31' });
    expect(letter).toContain('Vertragsnummer: V-1');
    expect(letter).toContain('zum 31.1.2027');
  });
});

describe('paper-to-action', () => {
  it('derives pay / respond / cancel / sign / appointment actions', () => {
    const pay = detectActions({ text: 'Rechnung, zahlbar bis 15.12.2026', docType: 'invoice', issuer: 'Telekom', amount: 39.95, iban: 'DE89370400440532013000', dueDate: '2026-12-15', today: '2026-12-01' });
    expect(pay).toEqual([expect.objectContaining({ kind: 'pay', title: 'Telekom bezahlen: 39,95 €', due: '2026-12-15' })]);

    const debit = detectActions({ text: 'Der Betrag wird per Lastschrift abgebucht.', docType: 'invoice', amount: 10, dueDate: '2026-12-15', today: '2026-12-01' });
    expect(debit).toEqual([]);

    const respond = detectActions({ text: 'Gegen diesen Bescheid kann Einspruch eingelegt werden.', docType: 'authority_letter', title: 'Steuerbescheid', dueDate: '2026-12-18', today: '2026-12-01' });
    expect(respond.map((a) => a.kind)).toEqual(['respond']);

    const misc = detectActions({ text: 'Bitte senden Sie das Formular unterschrieben zurück.', title: 'Formular', cancelBy: '2026-12-31', appointment: '2026-12-15', today: '2026-12-01' });
    expect(misc.map((a) => a.kind).sort()).toEqual(['appointment', 'cancel_review', 'sign']);
  });

  it('finds announced appointments', () => {
    expect(findAppointment('Termin wäre am 15.12.2026 möglich.')).toBe('2026-12-15');
  });
});

describe('GiroCode', () => {
  it('builds a valid EPC payload', () => {
    const p = buildGiroCode({ name: 'Telekom Deutschland GmbH', iban: 'DE89 3704 0044 0532 0130 00', amount: 39.95, remittance: 'RE 4711' });
    expect(p.split('\n')).toEqual(['BCD', '002', '1', 'SCT', '', 'Telekom Deutschland GmbH', 'DE89370400440532013000', 'EUR39.95', '', '', 'RE 4711']);
  });

  it('rejects invalid input', () => {
    expect(() => buildGiroCode({ name: 'X', iban: 'DE00 1234' })).toThrow(GiroCodeError);
    expect(() => buildGiroCode({ name: '', iban: 'DE89370400440532013000' })).toThrow(GiroCodeError);
  });
});

describe('ask', () => {
  it('routes questions to intents', () => {
    expect(parseQuestion('Was muss ich diese Woche erledigen?', NOW).kind).toBe('tasks');
    expect(parseQuestion('Welche Fristen laufen bald ab?', NOW)).toEqual({ kind: 'deadlines', horizonDays: 60 });
    expect(parseQuestion('Was sind meine Fixkosten?', NOW).kind).toBe('fixed_costs');
    expect(parseQuestion('Welche Verträge kann ich kündigen?', NOW).kind).toBe('contracts');
    expect(parseQuestion('Wie viel habe ich 2026 für Versicherungen ausgegeben?', NOW)).toEqual({ kind: 'spending', year: 2026, topicKeys: ['versicherung'], terms: [] });
    expect(parseQuestion('Wann läuft mein Mietvertrag aus?', NOW).kind).toBe('retrieval');
  });

  it('keeps only citations of provided sources', () => {
    expect(validateCitations('Fällig am 12.12. [1]. Betrag 39,95 € [2, 7]. Erfunden [9].', [1, 2])).toEqual({
      answer: 'Fällig am 12.12. [1]. Betrag 39,95 € [2]. Erfunden.',
      used: [1, 2],
    });
  });

  it('answers extractively without a model', () => {
    const r = extractiveAnswer('Wie hoch ist die Kaution?', [
      { n: 1, title: 'Mietvertrag', text: 'Monatliche Miete 1.150 €. Kaution: drei Monatsmieten.' },
    ]);
    expect(r.answer).toBe('Kaution: drei Monatsmieten [1].');
    expect(r.used).toEqual([1]);
    expect(r.quotes[1]).toBe('Kaution: drei Monatsmieten.');
  });

  it('prefers sentences that answer over sentences that only name the document', () => {
    const r = extractiveAnswer('Welche Kündigungsfrist hat der Telekom Vertrag?', [
      { n: 1, title: 'Telekom Vertrag', text: 'Telekom Deutschland GmbH\nVertragsnummer: MM-1\nKündigungsfrist 1 Monat' },
    ]);
    expect(r.answer).toBe('Kündigungsfrist 1 Monat [1].');
  });

  it('does not cut a sentence at an abbreviation or a day number', () => {
    const r = extractiveAnswer('Stadtwerke Rechnung letzten Monat', [
      { n: 1, title: 'Mahnung Stadtwerke', text: 'Zahlungserinnerung – Rechnung Nr. 2026-1187 vom 3. November über 84,00 €. Bitte zahlen Sie bis zum 29.11.2026.' },
    ]);
    expect(r.quotes[1]).toBe('Zahlungserinnerung – Rechnung Nr. 2026-1187 vom 3. November über 84,00 €.');
  });

  it('adds deterministic facts', () => {
    const facts = deterministicFacts('Allianz Versicherungs-AG\nJahresbeitrag 684,20 €\nTermin am 15.12.2026', NOW);
    expect(Object.fromEntries(facts.map((f) => [f.key, f.valueText ?? f.valueNum ?? f.valueDate]))).toMatchObject({
      issuer: 'Allianz Versicherungs-AG',
      recurring_amount: 684.2,
      recurring_interval: 'year',
      monthly_cost: 57.02,
      appointment: '2026-12-15',
    });
  });
});

import { DEFAULT_DOMAINS, decideDomain, emailDomains, hintVotes } from './index.js';

describe('domains', () => {
  it('lets graph evidence beat weak hints and reports reasons', () => {
    const d = decideDomain([
      { domain: 'privat', weight: 0.6, source: 'keyword', reason: 'Stichworte: urlaub' },
      { domain: 'arbeit', weight: 2, source: 'neighbor', reason: '3 Dokumente von Acme GmbH sind Arbeit' },
      { domain: 'arbeit', weight: 3, source: 'email_domain', reason: '@acme.de → Arbeit' },
    ]);
    expect(d.domain).toBe('arbeit');
    expect(d.confidence).toBeGreaterThan(0.75);
    expect(d.reasons[0]).toBe('@acme.de → Arbeit');
  });

  it('is unsure with little evidence and falls back to the default', () => {
    expect(decideDomain([])).toEqual({ domain: 'privat', confidence: 0.35, reasons: ['Standardbereich'] });
    expect(decideDomain([{ domain: 'verein', weight: 0.6, source: 'keyword', reason: 'x' }]).confidence).toBeLessThan(0.3);
  });

  it('derives keyword/topic votes and work e-mail domains', () => {
    const votes = hintVotes('Einladung zur Mitgliederversammlung, Mitgliedsbeitrag 2027', [], DEFAULT_DOMAINS);
    expect(votes.map((v) => v.domain)).toEqual(['verein']);
    expect(hintVotes('Lohnabrechnung November', ['arbeit'], DEFAULT_DOMAINS).every((v) => v.domain === 'arbeit')).toBe(true);
    expect(emailDomains(['Max@ACME.de', 'me@gmail.com', 'x@acme.de'])).toEqual(['acme.de']);
    expect(hintVotes('Kundennummer: 123', [], DEFAULT_DOMAINS)).toEqual([]);
    expect(hintVotes('Angebot für den Kunden', [], DEFAULT_DOMAINS).map((v) => v.domain)).toEqual(['arbeit']);
  });
});
