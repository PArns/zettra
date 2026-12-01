/**
 * Deterministic date extraction for German and ISO formats. Used as heuristic fallback when no
 * LLM is configured, and as a cross-check for model output.
 */

export interface FoundDate {
  /** ISO date `YYYY-MM-DD`. */
  date: string;
  index: number;
  raw: string;
  /** Keyword right before the date that hints at its meaning, lower-cased. */
  label?: string;
}

const MONTHS: Record<string, number> = {
  januar: 1, jan: 1, jänner: 1,
  februar: 2, feb: 2,
  märz: 3, maerz: 3, mär: 3, mrz: 3,
  april: 4, apr: 4,
  mai: 5,
  juni: 6, jun: 6,
  juli: 7, jul: 7,
  august: 8, aug: 8,
  september: 9, sep: 9, sept: 9,
  oktober: 10, okt: 10,
  november: 11, nov: 11,
  dezember: 12, dez: 12,
  january: 1, february: 2, march: 3, may: 5, june: 6, july: 7, october: 10, december: 12,
};

const LABELS = [
  'fällig',
  'faellig',
  'zahlbar bis',
  'zahlbar am',
  'zu zahlen bis',
  'zu zahlen am',
  'zahlungsziel',
  'zahlungsfrist',
  'überweisung bis',
  'abgabe bis',
  'abgabefrist',
  'einzureichen bis',
  'einreichen bis',
  'rückmeldung bis',
  'antwort bis',
  'frist',
  'bis zum',
  'spätestens',
  'kündbar zum',
  'kündigung zum',
  'rechnungsdatum',
  'datum',
  'vom',
  'due',
  'date',
];

function pad(n: number): string {
  return n.toString().padStart(2, '0');
}

export function toIsoDate(year: number, month: number, day: number): string | null {
  if (year < 100) year += year >= 70 ? 1900 : 2000;
  if (year < 1900 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const d = new Date(Date.UTC(year, month - 1, day));
  if (d.getUTCMonth() !== month - 1 || d.getUTCDate() !== day) return null;
  return `${year}-${pad(month)}-${pad(day)}`;
}

function labelBefore(text: string, index: number): string | undefined {
  // Only look back within the current sentence/line: "Abgabe bis 31.12. Kunde seit 01.01.2010"
  // must not label the second date as a deadline.
  const before = (text.slice(Math.max(0, index - 40), index).toLowerCase().split(/[.;!?]\s|\n/).pop() ?? '');
  let best: { label: string; pos: number } | undefined;
  for (const l of LABELS) {
    const pos = before.lastIndexOf(l);
    // Compare by end position so "rechnungsdatum" beats its own suffix "datum".
    const end = pos + l.length;
    if (pos !== -1 && (!best || end > best.pos || (end === best.pos && l.length > best.label.length))) {
      best = { label: l, pos: end };
    }
  }
  return best?.label;
}

export function extractDates(text: string): FoundDate[] {
  const found: FoundDate[] = [];
  const push = (index: number, raw: string, iso: string | null) => {
    if (!iso) return;
    const label = labelBefore(text, index);
    found.push(label ? { date: iso, index, raw, label } : { date: iso, index, raw });
  };

  // 31.12.2026 / 31.12.26 / 31/12/2026
  for (const m of text.matchAll(/\b(\d{1,2})[./](\d{1,2})[./](\d{4}|\d{2})\b/g)) {
    push(m.index, m[0], toIsoDate(Number(m[3]), Number(m[2]), Number(m[1])));
  }
  // 2026-12-31
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) {
    push(m.index, m[0], toIsoDate(Number(m[1]), Number(m[2]), Number(m[3])));
  }
  // 31. Dezember 2026 / 1 März 2026
  for (const m of text.matchAll(/\b(\d{1,2})\.?\s+([A-Za-zÄÖÜäöü]{3,9})\.?\s+(\d{4})\b/g)) {
    const month = MONTHS[m[2]!.toLowerCase()];
    if (month) push(m.index, m[0], toIsoDate(Number(m[3]), month, Number(m[1])));
  }
  return found.sort((a, b) => a.index - b.index);
}

/** Picks the most likely "document date": a labelled date first, else the first plausible one. */
export function pickDocumentDate(dates: FoundDate[], now: Date = new Date()): string | undefined {
  const horizon = new Date(now.getTime() + 366 * 24 * 3600 * 1000).toISOString().slice(0, 10);
  const plausible = dates.filter((d) => d.date <= horizon);
  const labelled = plausible.find((d) => d.label === 'rechnungsdatum' || d.label === 'datum' || d.label === 'date');
  return (labelled ?? plausible[0])?.date;
}

/** Dates labelled as deadlines (due / respond-by / cancel-by). */
export function pickDeadlines(dates: FoundDate[]): FoundDate[] {
  const deadlineLabels = new Set([
    'fällig',
    'faellig',
    'zahlbar bis',
    'zahlbar am',
    'zu zahlen bis',
    'zu zahlen am',
    'zahlungsziel',
    'zahlungsfrist',
    'überweisung bis',
    'abgabe bis',
    'abgabefrist',
    'einzureichen bis',
    'einreichen bis',
    'rückmeldung bis',
    'antwort bis',
    'frist',
    'bis zum',
    'spätestens',
    'kündbar zum',
    'kündigung zum',
    'due',
  ]);
  return dates.filter((d) => d.label !== undefined && deadlineLabels.has(d.label));
}

export interface RelativeDue {
  date: string;
  quote: string;
  kind: 'immediate' | 'relative';
}

const NUM_WORDS: Record<string, number> = { sieben: 7, zehn: 10, vierzehn: 14, einundzwanzig: 21, dreißig: 30, dreissig: 30 };

/**
 * Deadlines without an explicit date: "sofort fällig", "heute fällig", "zahlbar innerhalb von
 * 14 Tagen", "Zahlungsziel: 30 Tage netto" — resolved against the document date (or today).
 */
export function extractRelativeDue(text: string, baseDate: string | undefined, today: Date = new Date()): RelativeDue | undefined {
  const base = baseDate ?? today.toISOString().slice(0, 10);
  const immediate = /(sofort\s+(?:fällig|zahlbar)|(?:heute|umgehend)\s+(?:fällig|zahlbar|zu\s+zahlen)|zahlbar\s+(?:sofort|umgehend)|ohne\s+abzug\s+sofort)/iu.exec(text);
  if (immediate) {
    const isToday = /heute/i.test(immediate[0]);
    return { date: isToday ? today.toISOString().slice(0, 10) : base, quote: immediate[0], kind: 'immediate' };
  }
  const rel =
    /(?:(?:zahlbar|zu\s+zahlen|fällig|überweisen\s+sie\s+den\s+betrag|zahlungsziel:?)\s+(?:innerhalb\s+(?:von\s+)?|binnen\s+|in\s+)?|(?:innerhalb|binnen)\s+(?:von\s+)?)(\d{1,3}|sieben|zehn|vierzehn|einundzwanzig|dreißig|dreissig)\s+tag(?:e|en)?/iu.exec(text);
  if (rel) {
    const raw = rel[1]!.toLowerCase();
    const days = Number(raw) || NUM_WORDS[raw];
    if (days && days <= 120) {
      const d = new Date(`${base}T00:00:00Z`);
      d.setUTCDate(d.getUTCDate() + days);
      return { date: d.toISOString().slice(0, 10), quote: rel[0], kind: 'relative' };
    }
  }
  return undefined;
}
