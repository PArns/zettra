/**
 * Search queries in everyday language (design doc §7.2): "was habe ich zum Auto notiert",
 * "Stadtwerke Rechnung letzten Monat". Filler words are dropped and date phrases become a date
 * range that the search applies to typed date columns — no model involved (invariant 10).
 */

export interface DateRange {
  /** Inclusive, YYYY-MM-DD. */
  from: string;
  /** Exclusive, YYYY-MM-DD. */
  to: string;
}

export interface ParsedQuery {
  /** The words to match, filler and date phrases removed. Empty when only a date was asked for. */
  terms: string[];
  range?: DateRange;
}

const FILLER = new Set(
  (
    'was wer wie wo wann warum welche welcher welches welchen habe hab hatte hast ich mich mir mein meine meinen meinem meiner ' +
    'du dir dein der die das den dem des ein eine einen einem einer und oder aber zu zum zur vom von im in am an auf aus bei mit ' +
    'nach für fuer über ueber um bis ist sind war waren wird werden wurde hat haben gibt es noch schon auch nur mal etwas alle ' +
    'notiert notierte aufgeschrieben geschrieben gespeichert steht stand finde finden zeig zeige zeigen such suche bitte dazu da ' +
    'the a an of to on for my what did i about was is from'
  ).split(' '),
);

const MONTHS: Array<[RegExp, number]> = [
  [/^(januar|jänner|january|jan)$/, 0],
  [/^(februar|february|feb)$/, 1],
  [/^(märz|maerz|march|mär)$/, 2],
  [/^(april|apr)$/, 3],
  [/^(mai|may)$/, 4],
  [/^(juni|june|jun)$/, 5],
  [/^(juli|july|jul)$/, 6],
  [/^(august|aug)$/, 7],
  [/^(september|sept|sep)$/, 8],
  [/^(oktober|october|okt|oct)$/, 9],
  [/^(november|nov)$/, 10],
  [/^(dezember|december|dez|dec)$/, 11],
];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const day = (y: number, m: number, d: number) => new Date(y, m, d);
const span = (from: Date, to: Date): DateRange => ({ from: iso(from), to: iso(to) });
const monthRange = (y: number, m: number) => span(day(y, m, 1), day(y, m + 1, 1));

/** Relative phrases, longest first; each returns the range for `now`. */
const RELATIVE: Array<[RegExp, (now: Date) => DateRange]> = [
  [/\b(vorgestern)\b/, (n) => span(day(n.getFullYear(), n.getMonth(), n.getDate() - 2), day(n.getFullYear(), n.getMonth(), n.getDate() - 1))],
  [/\b(gestern|yesterday)\b/, (n) => span(day(n.getFullYear(), n.getMonth(), n.getDate() - 1), day(n.getFullYear(), n.getMonth(), n.getDate()))],
  [/\b(heute|today)\b/, (n) => span(day(n.getFullYear(), n.getMonth(), n.getDate()), day(n.getFullYear(), n.getMonth(), n.getDate() + 1))],
  [/\b((?:letzte|letzten|vorige|vorigen|vergangene|vergangenen)\s+woche|last\s+week)\b/, (n) => {
    const monday = day(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7));
    return span(day(monday.getFullYear(), monday.getMonth(), monday.getDate() - 7), monday);
  }],
  [/\b((?:diese|dieser|diesen)\s+woche|this\s+week)\b/, (n) => {
    const monday = day(n.getFullYear(), n.getMonth(), n.getDate() - ((n.getDay() + 6) % 7));
    return span(monday, day(monday.getFullYear(), monday.getMonth(), monday.getDate() + 7));
  }],
  [/\b((?:letzten|letzter|letzte|vorigen|voriger|vergangenen)\s+monat|im\s+vormonat|vormonat|last\s+month)\b/, (n) => monthRange(n.getFullYear(), n.getMonth() - 1)],
  [/\b((?:diesen|dieser|diesem)\s+monat|this\s+month)\b/, (n) => monthRange(n.getFullYear(), n.getMonth())],
  [/\b((?:letztes|letzten|voriges|vorigen|vergangenes)\s+jahr|im\s+vorjahr|vorjahr|last\s+year)\b/, (n) => span(day(n.getFullYear() - 1, 0, 1), day(n.getFullYear(), 0, 1))],
  [/\b((?:dieses|diesem)\s+jahr|heuer|this\s+year)\b/, (n) => span(day(n.getFullYear(), 0, 1), day(n.getFullYear() + 1, 0, 1))],
];

/**
 * Splits a query into terms and an optional date range. "Monat" names without a year mean the last
 * such month that has begun ("November" in March → last November). Quoted queries are left alone.
 */
export function parseSearchQuery(q: string, now: Date = new Date()): ParsedQuery {
  if (q.includes('"')) return { terms: q.trim() ? [q.trim()] : [] };
  let rest = q.toLowerCase();
  let range: DateRange | undefined;
  for (const [re, fn] of RELATIVE) {
    if (re.test(rest)) {
      range = fn(now);
      rest = rest.replace(re, ' ');
      break;
    }
  }
  const words = rest.replace(/[^\p{L}\p{N}\s.-]/gu, ' ').split(/\s+/).map((w) => w.replace(/^[.-]+|[.-]+$/g, '')).filter(Boolean);
  const terms: string[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const month = range ? undefined : MONTHS.find(([re]) => re.test(w))?.[1];
    // "mai" and short forms are words too; only a bare month name or "im <Monat>" counts.
    if (month !== undefined && (w.length > 3 || words[i - 1] === 'im' || words[i - 1] === 'in')) {
      const year = /^(19|20)\d{2}$/.test(words[i + 1] ?? '') ? Number(words[++i]) : month <= now.getMonth() ? now.getFullYear() : now.getFullYear() - 1;
      range = monthRange(year, month);
      continue;
    }
    if (FILLER.has(w)) continue;
    terms.push(w);
  }
  // Only filler ("was habe ich")? Then the words themselves are what was asked for.
  if (!terms.length && !range) return { terms: q.toLowerCase().split(/\s+/).filter(Boolean) };
  return { terms, ...(range ? { range } : {}) };
}
