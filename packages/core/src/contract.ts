/**
 * Contract radar (design doc §18 #3): notice periods, terms and renewal → the latest date to cancel.
 */

import { toIsoDate } from './dates.js';

export type PeriodUnit = 'day' | 'week' | 'month' | 'year';

export interface Period {
  value: number;
  unit: PeriodUnit;
}

export interface ContractTerms {
  start?: string;
  end?: string;
  minimumTermMonths?: number;
  noticePeriod?: Period;
  renewal?: Period;
  /** Latest date a cancellation must arrive (end − notice), rolled forward past `now` via renewal. */
  cancelBy?: string;
  /** The end date that `cancelBy` refers to. */
  effectiveEnd?: string;
}

const NUMBER_WORDS: Record<string, number> = {
  ein: 1, eine: 1, einen: 1, einem: 1, einer: 1, zwei: 2, drei: 3, vier: 4, fünf: 5, sechs: 6, acht: 8, neun: 9, zehn: 10, zwölf: 12, vierundzwanzig: 24,
};

function num(raw: string): number | undefined {
  const n = Number(raw);
  if (Number.isFinite(n) && n > 0) return n;
  return NUMBER_WORDS[raw.toLowerCase()];
}

function unitOf(raw: string): PeriodUnit {
  const u = raw.toLowerCase();
  if (u.startsWith('tag')) return 'day';
  if (u.startsWith('woche')) return 'week';
  if (u.startsWith('jahr')) return 'year';
  return 'month';
}

const QTY = String.raw`(\d{1,3}|ein(?:e[nmr]?)?|zwei|drei|vier|fünf|sechs|acht|neun|zehn|zwölf|vierundzwanzig)`;
const UNIT = String.raw`(tage?n?|wochen?|monate?n?|jahre?n?)`;
const DATE = String.raw`(\d{1,2})\.(\d{1,2})\.(\d{4})`;

function dateAfter(text: string, labels: string): string | undefined {
  const m = new RegExp(`(?:${labels})[^\\d\\n]{0,25}${DATE}`, 'iu').exec(text);
  return m ? (toIsoDate(Number(m[3]), Number(m[2]), Number(m[1])) ?? undefined) : undefined;
}

export function addPeriod(iso: string, p: Period, sign: 1 | -1): string {
  const d = new Date(`${iso}T00:00:00Z`);
  const n = p.value * sign;
  if (p.unit === 'day') d.setUTCDate(d.getUTCDate() + n);
  else if (p.unit === 'week') d.setUTCDate(d.getUTCDate() + 7 * n);
  else {
    const months = p.unit === 'year' ? 12 * n : n;
    const day = d.getUTCDate();
    d.setUTCDate(1);
    d.setUTCMonth(d.getUTCMonth() + months);
    // Clamp to month end (31.03. − 1 month = 28./29.02.).
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    d.setUTCDate(Math.min(day, last));
  }
  return d.toISOString().slice(0, 10);
}

export function formatPeriod(p: Period): string {
  const names: Record<PeriodUnit, [string, string]> = { day: ['Tag', 'Tage'], week: ['Woche', 'Wochen'], month: ['Monat', 'Monate'], year: ['Jahr', 'Jahre'] };
  return `${p.value} ${names[p.unit][p.value === 1 ? 0 : 1]}`;
}

export function parseContractTerms(text: string, now: Date = new Date()): ContractTerms {
  const terms: ContractTerms = {};
  const notice = new RegExp(`kündigungsfrist(?:\\s+(?:von|beträgt|:))?\\s*(?:von\\s+)?${QTY}\\s+${UNIT}`, 'iu').exec(text);
  if (notice) {
    const v = num(notice[1]!);
    if (v) terms.noticePeriod = { value: v, unit: unitOf(notice[2]!) };
  }
  const minTerm = new RegExp(`mindest(?:vertrags)?laufzeit(?:\\s+(?:von|beträgt|:))?\\s*(?:von\\s+)?${QTY}\\s+${UNIT}`, 'iu').exec(text);
  if (minTerm) {
    const v = num(minTerm[1]!);
    if (v) terms.minimumTermMonths = unitOf(minTerm[2]!) === 'year' ? v * 12 : v;
  }
  const renewal = new RegExp(`verlängert\\s+sich\\s+(?:automatisch\\s+|stillschweigend\\s+)?(?:jeweils\\s+)?um\\s+(?:weitere\\s+)?${QTY}\\s+${UNIT}`, 'iu').exec(text);
  if (renewal) {
    const v = num(renewal[1]!);
    if (v) terms.renewal = { value: v, unit: unitOf(renewal[2]!) };
  }
  const start = dateAfter(text, 'vertragsbeginn|mietbeginn|versicherungsbeginn|beginn(?:t)?(?:\\s+am)?|gültig\\s+ab|laufzeit\\s+ab');
  if (start) terms.start = start;
  const end = dateAfter(text, 'vertragsende|endet\\s+am|läuft\\s+bis|laufzeit\\s+bis|befristet\\s+bis|kündbar\\s+zum|kündigung\\s+zum|ablauf(?:datum)?');
  if (end) terms.end = end;
  else if (terms.start && terms.minimumTermMonths) {
    terms.end = addPeriod(addPeriod(terms.start, { value: terms.minimumTermMonths, unit: 'month' }, 1), { value: 1, unit: 'day' }, -1);
  }

  // An explicit "spätestens bis" deadline beats any computation.
  const latest = dateAfter(text, 'spätestens(?:\\s+bis)?(?:\\s+zum)?|kündigung\\s+muss\\s+bis|kündigung\\s+(?:ist\\s+)?(?:noch\\s+)?bis|kündbar\\s+bis|kündigen\\s+bis');
  if (terms.end && terms.noticePeriod) {
    let effectiveEnd = terms.end;
    let cancelBy = addPeriod(effectiveEnd, terms.noticePeriod, -1);
    const today = now.toISOString().slice(0, 10);
    // Missed the window? With automatic renewal the next window counts.
    for (let i = 0; terms.renewal && cancelBy < today && i < 50; i++) {
      effectiveEnd = addPeriod(effectiveEnd, terms.renewal, 1);
      cancelBy = addPeriod(effectiveEnd, terms.noticePeriod, -1);
    }
    terms.effectiveEnd = effectiveEnd;
    terms.cancelBy = cancelBy;
  } else if (latest) {
    terms.cancelBy = latest;
    if (terms.end) terms.effectiveEnd = terms.end;
  }
  return terms;
}

/** Cancellation letter draft — never sent automatically (invariant 11). */
export function cancellationLetter(input: {
  issuer?: string;
  contractNo?: string;
  customerNo?: string;
  effectiveEnd?: string;
  subject?: string;
}): string {
  const end = input.effectiveEnd ? new Date(`${input.effectiveEnd}T00:00:00Z`).toLocaleDateString('de-DE', { timeZone: 'UTC' }) : 'zum nächstmöglichen Zeitpunkt';
  const refs = [input.contractNo ? `Vertragsnummer: ${input.contractNo}` : '', input.customerNo ? `Kundennummer: ${input.customerNo}` : '']
    .filter(Boolean)
    .join('\n');
  return [
    input.issuer ?? '[Anbieter]',
    '',
    `Kündigung${input.subject ? ` – ${input.subject}` : ''}`,
    refs,
    '',
    'Sehr geehrte Damen und Herren,',
    '',
    `hiermit kündige ich den oben genannten Vertrag fristgerecht ${input.effectiveEnd ? `zum ${end}` : end}, hilfsweise zum nächstmöglichen Termin.`,
    'Bitte bestätigen Sie mir den Eingang dieser Kündigung sowie das Vertragsende schriftlich.',
    '',
    'Mit freundlichen Grüßen',
    '',
    '[Name]',
  ]
    .filter((l, i, a) => !(l === '' && a[i - 1] === ''))
    .join('\n');
}
