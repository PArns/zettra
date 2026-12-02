import { extractDates, toIsoDate } from './dates.js';

/**
 * Due phrases ("bis Freitag", "morgen", "15.12.") resolved deterministically against a reference
 * day — a model only quotes the phrase, it never does date arithmetic (invariant 12). Free of other
 * dependencies, so the web editor imports it too (`@zettra/core/due`) for its date chips.
 */

const MONTHS: Record<string, number> = {
  januar: 1, jan: 1, january: 1, februar: 2, feb: 2, february: 2, märz: 3, maerz: 3, march: 3, mar: 3,
  april: 4, apr: 4, mai: 5, may: 5, juni: 6, june: 6, jun: 6, juli: 7, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, oktober: 10, october: 10, okt: 10, oct: 10, november: 11, nov: 11,
  dezember: 12, december: 12, dez: 12, dec: 12,
};
const WEEKDAYS: Record<string, number> = {
  sonntag: 0, sunday: 0, montag: 1, monday: 1, dienstag: 2, tuesday: 2, mittwoch: 3, wednesday: 3,
  donnerstag: 4, thursday: 4, freitag: 5, friday: 5, samstag: 6, saturday: 6,
};
const NUMBERS: Record<string, number> = {
  ein: 1, eine: 1, einen: 1, einer: 1, one: 1, a: 1, zwei: 2, two: 2, drei: 3, three: 3, vier: 4, four: 4,
  fünf: 5, fuenf: 5, five: 5, sechs: 6, six: 6, sieben: 7, seven: 7, acht: 8, eight: 8, zehn: 10, ten: 10, vierzehn: 14, fourteen: 14,
};
const WD = Object.keys(WEEKDAYS).join('|');
const NUM = `\\d{1,3}|${Object.keys(NUMBERS).join('|')}`;
const MON = Object.keys(MONTHS).join('|');

/** Every due phrase this module understands, longest forms first (also used to find the phrase in text). */
const DUE_PATTERNS: RegExp[] = [
  /\b\d{1,2}\.\d{1,2}\.(?:\d{2,4})?(?!\d)/iu,
  /\b\d{4}-\d{2}-\d{2}\b/u,
  new RegExp(`\\b\\d{1,2}\\.?\\s+(?:${MON})\\b(?:\\s+\\d{4})?`, 'iu'),
  /(?:ende|end of)\s+(?:nächster|naechster|kommender|next)\s+(?:woche|week)/iu,
  /(?:ende|end of)\s+(?:der|dieser|this|the)?\s*(?:woche|week)|diese woche|this week|eow\b/iu,
  /(?:nächste|naechste|kommende|nächster|naechster)\s+woche|next week/iu,
  /(?:ende|end of)\s+(?:des|dieses|this|the)?\s*(?:monats|month)|monatsende|eom\b/iu,
  /übermorgen|uebermorgen|day after tomorrow/iu,
  /\b(?:heute|today|eod)\b|end of (?:the )?day/iu,
  /\b(?:morgen|tomorrow)\b/iu,
  new RegExp(`\\b(?:in|within|innerhalb von|binnen)\\s+(?:${NUM})\\s+(?:tag(?:e|en)?|days?|woche(?:n)?|weeks?|monat(?:e|en)?|months?)\\b`, 'iu'),
  new RegExp(`\\b(?:(?:nächsten|naechsten|kommenden|next|this|diesen|am)\\s+)?(?:${WD})\\b`, 'iu'),
];

const day = (iso: string) => new Date(`${iso}T00:00:00Z`);
const iso = (d: Date) => d.toISOString().slice(0, 10);
const plus = (ref: string, days: number) => {
  const d = day(ref);
  d.setUTCDate(d.getUTCDate() + days);
  return iso(d);
};
/** Monday-based weekday offset: Monday 0 … Sunday 6. */
const mondayIndex = (ref: string) => (day(ref).getUTCDay() + 6) % 7;

/** Fallback zone when neither the person nor the tenant has one. */
export const DEFAULT_TIMEZONE = 'Europe/Berlin';

export function validTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

/** The calendar day (YYYY-MM-DD) an instant falls on in a time zone: 00:30 in Berlin is still that day. */
export function localDay(at: Date, timeZone: string = DEFAULT_TIMEZONE): string {
  const tz = validTimeZone(timeZone) ? timeZone : DEFAULT_TIMEZONE;
  return new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);
}

/** The first due phrase in a text ("bis Freitag" → "Freitag"), or undefined. */
export function findDuePhrase(text: string): string | undefined {
  let best: { index: number; raw: string } | undefined;
  for (const re of DUE_PATTERNS) {
    const m = re.exec(text);
    if (m && (!best || m.index < best.index || (m.index === best.index && m[0].length > best.raw.length))) best = { index: m.index, raw: m[0] };
  }
  return best?.raw.trim();
}

/**
 * Resolves a due phrase relative to the meeting date (`ref`, YYYY-MM-DD). German and English:
 * "heute", "morgen", "übermorgen", "Freitag" / "nächsten Freitag" (the next one after the meeting),
 * "diese Woche" / "Ende der Woche" (its Friday), "nächste Woche" (its Monday), "Ende nächster Woche",
 * "in 3 Tagen" / "in two weeks", "Ende des Monats", "15.12.", "15.12.2026", "15. Dezember".
 * Returns undefined for anything it does not understand — then the task has no due date.
 */
export function parseDuePhrase(phrase: string, ref: string): string | undefined {
  const p = phrase.toLowerCase().trim();
  if (!p || !/^\d{4}-\d{2}-\d{2}$/.test(ref)) return undefined;
  const year = Number(ref.slice(0, 4));
  const explicit = extractDates(p)[0];
  if (explicit) return explicit.date;
  // Day and month without a year: the next such day on or after the meeting.
  const dm = /\b(\d{1,2})\.(\d{1,2})\.(?!\d)/.exec(p) ?? null;
  const dName = new RegExp(`\\b(\\d{1,2})\\.?\\s+(${MON})\\b`, 'iu').exec(p);
  const dayMonth = dm ? [Number(dm[1]), Number(dm[2])] : dName ? [Number(dName[1]), MONTHS[dName[2]!.toLowerCase()]!] : undefined;
  if (dayMonth) {
    const d = toIsoDate(year, dayMonth[1]!, dayMonth[0]!);
    if (!d) return undefined;
    return d >= ref ? d : (toIsoDate(year + 1, dayMonth[1]!, dayMonth[0]!) ?? undefined);
  }
  const monday = plus(ref, -mondayIndex(ref));
  if (/(?:ende|end of)\s+(?:nächster|naechster|kommender|next)\s+(?:woche|week)/.test(p)) return plus(monday, 11);
  if (/(?:ende|end of)\s+(?:der|dieser|this|the)?\s*(?:woche|week)|diese woche|this week|\beow\b/.test(p)) {
    const friday = plus(monday, 4);
    return friday >= ref ? friday : ref;
  }
  if (/(?:nächste|naechste|kommende|nächster|naechster)\s+woche|next week/.test(p)) return plus(monday, 7);
  if (/(?:ende|end of)\s+(?:des|dieses|this|the)?\s*(?:monats|month)|monatsende|\beom\b/.test(p)) {
    const d = day(ref);
    return iso(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)));
  }
  if (/übermorgen|uebermorgen|day after tomorrow/.test(p)) return plus(ref, 2);
  if (/\b(?:heute|today|eod)\b|end of (?:the )?day/.test(p)) return ref;
  if (/\b(?:morgen|tomorrow)\b/.test(p)) return plus(ref, 1);
  const rel = new RegExp(`(${NUM})\\s+(tag|day|woche|week|monat|month)`, 'iu').exec(p);
  if (rel) {
    const n = Number(rel[1]) || NUMBERS[rel[1]!.toLowerCase()] || 0;
    const unit = rel[2]!.toLowerCase();
    if (n <= 0 || n > 365) return undefined;
    if (unit === 'monat' || unit === 'month') {
      const d = day(ref);
      d.setUTCMonth(d.getUTCMonth() + n);
      return iso(d);
    }
    return plus(ref, unit === 'tag' || unit === 'day' ? n : 7 * n);
  }
  const wd = new RegExp(`\\b(${WD})\\b`, 'iu').exec(p);
  if (wd) {
    // "Freitag" said on a Friday means next week's Friday: always the next one after the meeting.
    const delta = (WEEKDAYS[wd[1]!.toLowerCase()]! - day(ref).getUTCDay() + 7) % 7 || 7;
    return plus(ref, delta);
  }
  return undefined;
}
