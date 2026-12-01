import { describe, expect, it } from 'vitest';
import { detectPriceChange, diffFacts, diffSentences } from './change.js';

describe('price changes', () => {
  it('reads "von … auf …", "statt … künftig …" and "… statt bisher …"', () => {
    expect(detectPriceChange('Ihr monatlicher Grundpreis ändert sich ab dem 01.02.2027 von 39,95 € auf 44,95 €.')).toMatchObject({ from: 39.95, to: 44.95, effective: '2027-02-01' });
    expect(detectPriceChange('Zum 1. März 2027 zahlen Sie statt 57,02 € künftig 61,40 € im Monat.')).toMatchObject({ from: 57.02, to: 61.4, effective: '2027-03-01' });
    expect(detectPriceChange('Neuer Beitrag: 18,90 EUR statt bisher 16,50 EUR, gültig ab 01.01.2027')).toMatchObject({ from: 16.5, to: 18.9, effective: '2027-01-01' });
    expect(detectPriceChange('Ihr Beitrag erhöht sich zum 01.04.2027 auf 120,00 €. Bisher zahlten Sie 108,00 €.')).toMatchObject({ from: 108, to: 120 });
  });

  it('finds the special right to cancel and its deadline', () => {
    const c = detectPriceChange(
      'Der Preis steigt ab dem 01.02.2027 von 39,95 € auf 44,95 €. Sie haben ein Sonderkündigungsrecht: Sie können bis zum 31.01.2027 kündigen.',
    );
    expect(c).toMatchObject({ effective: '2027-02-01', specialCancelBy: '2027-01-31' });
  });

  it('ignores letters without a price change', () => {
    expect(detectPriceChange('Rechnung über 39,95 €, zahlbar bis 20.12.2026.')).toBeUndefined();
    expect(detectPriceChange('Gesamtbetrag 84,00 € statt 84,00 €')).toBeUndefined();
  });
});

describe('version diff', () => {
  it('compares typed facts with direction and ratio', () => {
    const d = diffFacts({ monthly_cost: 39.95, notice_period: '1 Monat' }, { monthly_cost: 44.95, notice_period: '3 Monate', contract_end: '2027-12-31' });
    expect(d).toEqual([
      { key: 'monthly_cost', from: 39.95, to: 44.95, direction: 'up', ratio: 0.125 },
      { key: 'notice_period', from: '1 Monat', to: '3 Monate' },
    ]);
  });

  it('lists added and removed sentences', () => {
    const d = diffSentences(
      'Die Kündigungsfrist beträgt einen Monat. Zahlungen erfolgen monatlich. Es gilt deutsches Recht.',
      'Die Kündigungsfrist beträgt drei Monate. Zahlungen erfolgen monatlich. Es gilt deutsches Recht. Für Papierrechnungen fällt eine Gebühr von 2,50 € an.',
    );
    expect(d.removed).toEqual(['Die Kündigungsfrist beträgt einen Monat.']);
    expect(d.added).toEqual(['Die Kündigungsfrist beträgt drei Monate.', 'Für Papierrechnungen fällt eine Gebühr von 2,50 € an.']);
    expect(d.overlap).toBe(0.5);
  });
});

describe('recurring amounts next to dates', async () => {
  const { extractRecurring } = await import('./money.js');
  it('does not read "ab dem 01.02.2027" as an amount', () => {
    expect(extractRecurring('Ihr monatlicher Grundpreis ändert sich ab dem 01.02.2027.')).toBeUndefined();
    expect(extractRecurring('Monatlicher Grundpreis 39,95 €')?.amount).toBe(39.95);
  });
});
