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
  /** Tag filters (lower-case names), ANDed: `#tag`, `#"two words"`, or a bare word naming a known tag. */
  tags?: string[];
  /** The subset of `tags` that came from a bare word: the word is also worth a text search when the filter finds nothing. */
  bareTags?: string[];
  /** Document type filters (doc_type keys): `typ:invoice`, or a bare word naming a known type ("Rechnungen"). */
  types?: string[];
}

export interface ParseOptions {
  /** Tag names (any case) a bare word may name; singular/plural are matched trivially. */
  tagNames?: string[];
  /** doc_type keys and the words that name them; none by default (the search passes DOC_TYPE_WORDS). */
  typeWords?: Record<string, string[]>;
}

/** Words that name a document type (doc_type key → lower-case singular and plural forms). */
export const DOC_TYPE_WORDS: Record<string, string[]> = {
  invoice: ['rechnung', 'rechnungen', 'invoice', 'invoices'],
  contract: ['vertrag', 'verträge', 'vertraege', 'contract', 'contracts'],
  policy: ['versicherungsschein', 'versicherungsscheine', 'police', 'policen', 'policy', 'policies'],
  payslip: ['lohnabrechnung', 'lohnabrechnungen', 'gehaltsabrechnung', 'gehaltsabrechnungen', 'payslip', 'payslips'],
  authority_letter: ['behördenschreiben', 'bescheid', 'bescheide'],
  statement: ['kontoauszug', 'kontoauszüge', 'kontoauszuege', 'statement', 'statements'],
  receipt: ['beleg', 'belege', 'quittung', 'quittungen', 'kassenbon', 'kassenbons', 'receipt', 'receipts'],
  letter: ['brief', 'briefe', 'letter', 'letters'],
};

/** Trivial singular/plural folding for matching a word to a tag name ("Arztrechnungen" = "Arztrechnung"). */
export function foldWord(w: string): string {
  const x = w.toLowerCase();
  return x.length > 4 ? x.replace(/(en|n|e|s)$/, '') : x;
}

/** A year (2025), a month (2024-03) or a quarter (Q1 2025 / Q1/2025) as a range; undefined otherwise. */
export function periodRange(token: string): DateRange | undefined {
  const t = token.trim().toLowerCase();
  let m = /^((?:19|20)\d{2})$/.exec(t);
  if (m) return span(day(Number(m[1]), 0, 1), day(Number(m[1]) + 1, 0, 1));
  m = /^((?:19|20)\d{2})-(0[1-9]|1[0-2])$/.exec(t);
  if (m) return monthRange(Number(m[1]), Number(m[2]) - 1);
  m = /^q([1-4])[\s/-]*((?:19|20)\d{2})$/.exec(t);
  if (m) return span(day(Number(m[2]), (Number(m[1]) - 1) * 3, 1), day(Number(m[2]), Number(m[1]) * 3, 1));
  return undefined;
}

/** The token for a range that `periodRange` reads back (year, month, quarter); undefined for any other range. */
export function periodToken(r: DateRange): string | undefined {
  const [fy, fm, fd] = r.from.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = r.to.split('-').map(Number) as [number, number, number];
  if (fd !== 1 || td !== 1) return undefined;
  const months = (ty - fy) * 12 + (tm - fm);
  if (months === 12 && fm === 1) return String(fy);
  if (months === 1) return `${fy}-${String(fm).padStart(2, '0')}`;
  if (months === 3 && (fm - 1) % 3 === 0) return `Q${(fm - 1) / 3 + 1} ${fy}`;
  return undefined;
}

/** The query text for parsed filters and words: the inverse of parseSearchQuery for chips (`#tag`, `typ:x`, year). */
export function formatSearchQuery(p: { terms?: string[]; tags?: string[]; types?: string[]; range?: DateRange }): string {
  const tag = (t: string) => (/^[\p{L}\p{N}_.-]+$/u.test(t) ? `#${t}` : `#"${t.replace(/"/g, '')}"`);
  const period = p.range ? periodToken(p.range) : undefined;
  return [...(p.terms ?? []), ...(p.tags ?? []).map(tag), ...(p.types ?? []).map((x) => `typ:${x}`), ...(period ? [period] : [])].join(' ');
}

const FILLER = new Set(
  (
    'was wer wie wo wann warum welche welcher welches welchen habe hab hatte hast ich mich mir mein meine meinen meinem meiner ' +
    'du dir dein der die das den dem des ein eine einen einem einer und oder aber zu zum zur vom von im in am an auf aus bei mit ' +
    'nach für fuer über ueber um bis ist sind war waren wird werden wurde hat haben gibt es noch schon auch nur mal etwas alle ' +
    'notiert notierte aufgeschrieben geschrieben gespeichert steht stand finde finden zeig zeige zeigen such suche bitte dazu da ' +
    'alles everything all ' +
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
export function parseSearchQuery(q: string, now: Date = new Date(), opts: ParseOptions = {}): ParsedQuery {
  const tags: string[] = [];
  const types: string[] = [];
  const addTag = (name: string) => {
    const n = name.trim().toLowerCase();
    if (n && !tags.includes(n)) tags.push(n);
  };
  // Explicit filters first: #"two words", #tag, typ:key — the rest is read as before.
  let text = q
    .replace(/(^|\s)#"([^"]+)"/g, (_, pre: string, name: string) => (addTag(name), pre))
    .replace(/(^|\s)#([\p{L}\p{N}_.-]+)/gu, (_, pre: string, name: string) => (addTag(name), pre))
    .replace(/(^|\s)(?:typ|type):([a-z_]+)/gi, (_, pre: string, key: string) => (types.includes(key.toLowerCase()) || types.push(key.toLowerCase()), pre));
  // "Q1 2025" spans two words; it becomes one token so the word loop sees it whole.
  text = text.replace(/\b[qQ]([1-4])[\s/]+((?:19|20)\d{2})\b/g, 'q$1-$2');
  const bare: string[] = [];
  const bareAt: number[] = [];
  const filters = (base: ParsedQuery): ParsedQuery => ({
    ...base,
    ...(tags.length ? { tags } : {}),
    ...(bare.length ? { bareTags: bare } : {}),
    ...(types.length ? { types } : {}),
  });
  if (text.includes('"')) return filters({ terms: text.trim() ? [text.trim()] : [] });
  const tagByFold = new Map((opts.tagNames ?? []).map((n) => [foldWord(n), n.toLowerCase()]));
  const typeByWord = new Map(Object.entries(opts.typeWords ?? {}).flatMap(([key, words]) => words.map((w) => [w, key] as const)));
  let rest = text.toLowerCase();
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
    const period = range ? undefined : periodRange(w.replace(/^q([1-4])-/, 'q$1 '));
    if (period) {
      range = period;
      continue;
    }
    // A type word wins over a tag of the same name ("Rechnungen 2025" is typ:invoice).
    const type = typeByWord.get(w);
    if (type) {
      if (!types.includes(type)) types.push(type);
      continue;
    }
    const tag = w.length >= 3 ? tagByFold.get(foldWord(w)) : undefined;
    if (tag) {
      bare.push(tag);
      bareAt.push(terms.length);
      terms.push(w);
      continue;
    }
    terms.push(w);
  }
  // A bare word naming a tag filters only next to another filter ("Arztrechnungen 2025", "Rechnungen
  // Telekom"); alone or among other words ("zum Auto notiert", "Telekom Deutsch") it stays a word.
  if (bare.length && (range || types.length || tags.length)) {
    for (const b of bare) if (!tags.includes(b)) tags.push(b);
    for (const i of bareAt.reverse()) terms.splice(i, 1);
  } else bare.length = 0;
  // Only filler ("was habe ich")? Then the words themselves are what was asked for.
  if (!terms.length && !range && !tags.length && !types.length) return { terms: text.toLowerCase().split(/\s+/).filter(Boolean) };
  return filters({ terms, ...(range ? { range } : {}) });
}
