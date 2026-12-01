/**
 * Version diff (design doc §18 #6): what changed between two versions of a contract, policy or
 * terms — price changes, the date they take effect, a special right to cancel — plus a sentence
 * level diff of the text. Pure functions; amounts come from the text, never from arithmetic by a
 * model (invariant 12).
 */
import { extractDates } from './dates.js';

export interface PriceChange {
  from: number;
  to: number;
  /** ISO date the new price applies from. */
  effective?: string;
  /** Last day to use a special termination right ("Sonderkündigungsrecht … bis …"). */
  specialCancelBy?: string;
  quote: string;
}

const AMOUNT = String.raw`(\d{1,3}(?:\.\d{3})*(?:,\d{1,2})?|\d+(?:,\d{1,2})?)\s*(?:€|EUR|Euro)`;
const num = (s: string) => Number(s.replace(/\./g, '').replace(',', '.'));

const PATTERNS: Array<{ re: RegExp; order: 'fromTo' | 'toFrom' }> = [
  // "von 39,95 € auf 44,95 €", "von bisher 39,95 EUR auf 44,95 EUR"
  { re: new RegExp(String.raw`von\s+(?:bisher\s+|derzeit\s+|aktuell\s+)?${AMOUNT}[^\n€]{0,40}?\bauf\s+(?:künftig\s+|nun\s+)?${AMOUNT}`, 'iu'), order: 'fromTo' },
  // "statt 39,95 € künftig 44,95 €", "statt bisher 39,95 € nun 44,95 €"
  { re: new RegExp(String.raw`statt\s+(?:bisher\s+)?${AMOUNT}[^\n€]{0,40}?(?:künftig|nun|ab\s+\S+(?:\s+\S+){0,3})\s+${AMOUNT}`, 'iu'), order: 'fromTo' },
  // "44,95 € statt (bisher) 39,95 €", "künftig 44,95 € (bisher 39,95 €)"
  { re: new RegExp(String.raw`${AMOUNT}\s*(?:\(|,)?\s*(?:statt|anstelle\s+von|bisher)\s+(?:bisher\s+)?${AMOUNT}`, 'iu'), order: 'toFrom' },
  // "Ihr Beitrag erhöht sich auf 44,95 €. Bisher zahlten Sie 39,95 €"
  { re: new RegExp(String.raw`(?:erhöht|ändert|reduziert|senkt|steigt)\s+sich[^\n€]{0,60}?\bauf\s+${AMOUNT}[^€]{0,120}?bisher[^\d\n]{0,30}${AMOUNT}`, 'iu'), order: 'toFrom' },
];

/** First date after a label like "ab dem", "zum", "gültig ab" within the sentence. */
function dateAfterLabel(text: string, label: string): string | undefined {
  const re = new RegExp(String.raw`(?:${label})\s+(?:dem\s+)?(\d{1,2}\.\s?(?:\d{1,2}\.|[A-Za-zäöüÄÖÜ]+)\s?\d{4})`, 'iu');
  const m = re.exec(text);
  return m ? extractDates(m[1]!)[0]?.date : undefined;
}

export function detectPriceChange(text: string): PriceChange | undefined {
  for (const p of PATTERNS) {
    const m = p.re.exec(text);
    if (!m) continue;
    const a = num(m[1]!);
    const b = num(m[2]!);
    const [from, to] = p.order === 'fromTo' ? [a, b] : [b, a];
    if (!(from > 0 && to > 0) || from === to) continue;
    const effective = dateAfterLabel(text, String.raw`ab|gültig\s+ab|wirksam\s+(?:ab|zum)|zum|mit\s+wirkung\s+(?:ab|zum)`);
    const special = /sonderkündigungsrecht|außerordentlich(?:es|en)?\s+kündigungsrecht|besonderes\s+kündigungsrecht/i.test(text)
      ? dateAfterLabel(text, String.raw`(?:kündigen|kündigung|widersprechen|widerspruch)[^.\n]{0,60}?bis(?:\s+zum)?|bis\s+zum|bis`)
      : undefined;
    return { from, to, ...(effective ? { effective } : {}), ...(special ? { specialCancelBy: special } : {}), quote: m[0].trim() };
  }
  return undefined;
}

export interface FactChange {
  key: string;
  from: string | number;
  to: string | number;
  direction?: 'up' | 'down';
  /** Relative change for numbers, e.g. 0.125 for +12.5 %. */
  ratio?: number;
}

/** Fields whose change between versions matters to the user. */
export const VERSIONED_KEYS = ['monthly_cost', 'recurring_amount', 'notice_period', 'renewal_period', 'contract_end', 'cancel_by'] as const;

type FactValue = string | number | null | undefined;

/** Compares the typed facts of an older and a newer version. */
export function diffFacts(older: Record<string, FactValue>, newer: Record<string, FactValue>): FactChange[] {
  const out: FactChange[] = [];
  for (const key of VERSIONED_KEYS) {
    const a = older[key];
    const b = newer[key];
    if (a === null || a === undefined || b === null || b === undefined || a === b) continue;
    if (typeof a === 'number' && typeof b === 'number') {
      if (Math.abs(a - b) < 0.005) continue;
      // The recurring amount repeats the monthly cost in most letters — show the change once.
      if (key === 'recurring_amount' && out.some((c) => c.key === 'monthly_cost')) continue;
      out.push({ key, from: a, to: b, direction: b > a ? 'up' : 'down', ratio: Math.round(((b - a) / a) * 1000) / 1000 });
    } else if (String(a) !== String(b)) {
      out.push({ key, from: a, to: b });
    }
  }
  return out;
}

function sentences(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?:;])\s+(?=[A-ZÄÖÜ0-9§(])/u)
    .map((s) => s.trim())
    .filter((s) => s.length >= 12);
}

const norm = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * Sentence-level diff: sentences only in the new version (added) or only in the old one (removed),
 * in document order. Cheap set comparison on normalised sentences — enough for terms and letters.
 */
export function diffSentences(older: string, newer: string, limit = 12): { added: string[]; removed: string[]; overlap: number } {
  const a = sentences(older);
  const b = sentences(newer);
  const inA = new Set(a.map(norm));
  const inB = new Set(b.map(norm));
  const shared = [...inB].filter((x) => inA.has(x)).length;
  return {
    added: b.filter((s) => !inA.has(norm(s))).slice(0, limit),
    removed: a.filter((s) => !inB.has(norm(s))).slice(0, limit),
    // Share of sentences both versions have in common (1 = identical, 0 = different letters).
    overlap: Math.max(inA.size, inB.size) ? shared / Math.max(inA.size, inB.size) : 0,
  };
}
