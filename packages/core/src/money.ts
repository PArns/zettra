/**
 * Recurring costs and issuer detection — the raw material for the "life ledger" (design doc §18 #1).
 */

import { parseAmount } from './fields.js';

export type Interval = 'month' | 'quarter' | 'half_year' | 'year';

export interface RecurringAmount {
  amount: number;
  interval: Interval;
  quote: string;
}

// Not part of a date or a longer number: "ab dem 01.02.2027" must not read as 1,02 €.
const AMOUNT = String.raw`(?<![\d.,])(\d{1,3}(?:\.\d{3})*,\d{2}|\d+,\d{2}|\d+\.\d{2}|\d+)(?![.,]?\d)\s*(?:€|eur(?:o)?)?`;

const PATTERNS: Array<{ interval: Interval; label: string }> = [
  { interval: 'month', label: String.raw`monatlich(?:e[nrms]?)?|mtl\.?|pro\s+monat|im\s+monat|je\s+monat|/\s*monat|monatsbeitrag|grundgebühr|monatsmiete|miete` },
  { interval: 'quarter', label: String.raw`vierteljährlich(?:e[nrms]?)?|pro\s+quartal|je\s+quartal|/\s*quartal|quartalsbeitrag` },
  { interval: 'half_year', label: String.raw`halbjährlich(?:e[nrms]?)?|pro\s+halbjahr|/\s*halbjahr` },
  { interval: 'year', label: String.raw`jährlich(?:e[nrms]?)?|pro\s+jahr|je\s+jahr|/\s*jahr|p\.\s?a\.|jahresbeitrag|jahresprämie|jahresgebühr|beitrag\s+pro\s+jahr` },
];

const PER_MONTH: Record<Interval, number> = { month: 1, quarter: 1 / 3, half_year: 1 / 6, year: 1 / 12 };

export function monthlyEquivalent(amount: number, interval: Interval): number {
  return Math.round(amount * PER_MONTH[interval] * 100) / 100;
}

/** Finds the most specific recurring amount ("Jahresbeitrag 684,20 €", "39,95 € / Monat"). */
/** The billing interval a text talks about ("monatlich", "pro Quartal" …), if any. */
export function detectInterval(text: string): Interval | undefined {
  for (const p of PATTERNS) if (new RegExp(`(?<![\\p{L}])(${p.label})(?![\\p{L}])`, 'iu').test(text)) return p.interval;
  return undefined;
}

export function extractRecurring(text: string): RecurringAmount | undefined {
  const candidates: Array<RecurringAmount & { index: number }> = [];
  for (const p of PATTERNS) {
    const before = new RegExp(`(?<![\\p{L}])(${p.label})[^\\d\\n]{0,40}?${AMOUNT}`, 'giu');
    const after = new RegExp(`${AMOUNT}\\s*(?:${p.label})(?![\\p{L}])`, 'giu');
    for (const m of text.matchAll(before)) {
      const amount = parseAmount(m[2]!);
      if (amount !== null && amount > 0) candidates.push({ amount, interval: p.interval, quote: m[0].trim(), index: m.index });
    }
    for (const m of text.matchAll(after)) {
      const amount = parseAmount(m[1]!);
      if (amount !== null && amount > 0) candidates.push({ amount, interval: p.interval, quote: m[0].trim(), index: m.index });
    }
  }
  if (candidates.length === 0) return undefined;
  // Prefer amounts with cents (real prices) and the earliest mention.
  candidates.sort((a, b) => Number(/[,.]\d{2}/.test(b.quote)) - Number(/[,.]\d{2}/.test(a.quote)) || a.index - b.index);
  const { index: _i, ...best } = candidates[0]!;
  return best;
}

const LEGAL_FORM = /(?<![\p{L}])(GmbH(?:\s*&\s*Co\.?\s*KG)?|mbH|AG|SE|KGaA|KG|OHG|GbR|e\.\s?V\.|eG|Ltd\.?|Inc\.?|S\.A\.|B\.V\.|Versicherungs-AG|VVaG)(?![\p{L}])/u;
const INSTITUTION =
  /^(Finanzamt|Stadtwerke|Stadt|Gemeinde|Landratsamt|Bürgeramt|Amtsgericht|Landgericht|Jobcenter|Agentur für Arbeit|Deutsche Rentenversicherung|Familienkasse|Krankenkasse|Praxis|Zahnarztpraxis|Klinikum|Autohaus|Hausverwaltung|Sparkasse|Volksbank|Kanzlei)\b.{0,60}$/iu;

/** Detects the sender organisation from the letterhead (first lines). */
export function detectIssuer(text: string): string | undefined {
  const lines = text
    .split('\n')
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter((l) => l.length >= 3)
    .slice(0, 10);
  for (const line of lines) {
    if (line.length <= 80 && (LEGAL_FORM.test(line) || INSTITUTION.test(line))) {
      // Cut trailing address parts ("Telekom GmbH, Postfach 1234").
      return line.split(/[,|•·]/)[0]!.trim();
    }
  }
  return undefined;
}
