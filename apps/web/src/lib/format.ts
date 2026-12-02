import { calendarDays } from './due';
import type { Field } from '../api';
import { intlLocale, lookup, t } from '../i18n';

/**
 * Formatting that follows the active UI locale (de-DE, en-GB or en-US). Formatters are cached per
 * locale tag, so a language switch takes effect on the next render without a reload.
 */

const cache = new Map<string, unknown>();
function cached<T>(key: string, make: (tag: string) => T): T {
  const tag = intlLocale();
  const id = `${tag}|${key}`;
  let value = cache.get(id) as T | undefined;
  if (value === undefined) {
    value = make(tag);
    cache.set(id, value);
  }
  return value;
}

const dateFmt = () => cached('date', (tag) => new Intl.DateTimeFormat(tag, { day: '2-digit', month: '2-digit', year: 'numeric' }));
const relFmt = () => cached('rel', (tag) => new Intl.RelativeTimeFormat(tag, { numeric: 'auto' }));
const numFmt = () => cached('num', (tag) => new Intl.NumberFormat(tag, { maximumFractionDigits: 2 }));

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : dateFmt().format(d);
}

/** "Mo., 3.12." / "Mon 3 Dec": a short weekday date for upcoming appointments. */
export function formatWeekdayDate(d: Date): string {
  return cached('wdate', (tag) => new Intl.DateTimeFormat(tag, { weekday: 'short', day: 'numeric', month: tag.startsWith('de') ? 'numeric' : 'short' })).format(d);
}

/** "Montag, 3. Dezember 2026" / "Monday 3 December 2026". */
/** "Do., 10.12." — a near date that still names its weekday. */
export function formatShortDay(iso: string): string {
  return cached('shortday', (tag) => new Intl.DateTimeFormat(tag, { weekday: 'short', day: '2-digit', month: '2-digit' })).format(new Date(iso.length === 10 ? `${iso}T12:00:00` : iso));
}

export function formatLongDate(d: Date): string {
  return cached('ldate', (tag) => new Intl.DateTimeFormat(tag, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })).format(d);
}

export function formatTime(d: Date): string {
  return cached('time', (tag) => new Intl.DateTimeFormat(tag, { hour: '2-digit', minute: '2-digit' })).format(d);
}

export function formatNumber(n: number): string {
  return numFmt().format(n);
}

/** An amount in a currency, with the locale's symbol placement and separators. */
export function formatMoney(n: number, currency = 'EUR', maxFractionDigits = 2): string {
  return cached(`money:${currency}:${maxFractionDigits}`, (tag) =>
    new Intl.NumberFormat(tag, { style: 'currency', currency, minimumFractionDigits: 2, maximumFractionDigits: Math.max(2, maxFractionDigits) }),
  ).format(n);
}

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const diff = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return relFmt().format(Math.round(diff), 'second');
  if (abs < 3600) return relFmt().format(Math.round(diff / 60), 'minute');
  // Hours only within the same calendar day; otherwise calendar days ("gestern" means yesterday).
  const days = calendarDays(new Date(now), new Date(iso));
  if (days === 0) return relFmt().format(Math.round(diff / 3600), 'hour');
  if (Math.abs(days) < 45) return relFmt().format(days, 'day');
  return formatDate(iso);
}

/** Days from today (local) until `iso`; negative when past. */
export function daysUntil(iso: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const d = new Date(iso);
  d.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / 86400000);
}

/** Node type label ("Dokument"), or the raw type when the catalog has none. */
export function typeLabel(type: string): string {
  return lookup(`types.${type}`) ?? type;
}

/** Extracted field label ("Fällig am"), or the raw key. */
export function fieldLabel(key: string): string {
  return lookup(`fields.${key}`) ?? key;
}

/** Where an entry or a decision came from ("heuristic" → "Regel"), falling back to the raw value. */
export function originLabel(origin: string): string {
  return lookup(`enums.origin.${origin}`) ?? origin;
}

export function sourceLabel(source: string): string {
  return lookup(`enums.source.${source}`) ?? source;
}

export function statusLabel(status: string): string {
  return lookup(`enums.status.${status}`) ?? status;
}

/** The server writes some evidence reasons in English; known ones are shown in the UI language. */
const REASONS: Array<[RegExp, string]> = [
  [/^linked by thread, attachment, reference/i, 'enums.reason.threadLink'],
  [/^linked by agent/i, 'enums.reason.agentLink'],
  [/^your decision/i, 'enums.reason.yourDecision'],
  [/^newer version/i, 'enums.reason.newerVersion'],
  [/^task created by agent/i, 'enums.reason.agentTask'],
];
export function reasonLabel(reason: string): string {
  const hit = REASONS.find(([re]) => re.test(reason));
  return (hit && lookup(hit[1])) ?? reason;
}

export function edgeLabel(kind: string, direction: 'out' | 'in'): string {
  return lookup(`edges.${kind}.${direction}`) ?? kind;
}

const MONEY_KEYS = new Set(['premium', 'monthly_cost', 'recurring_amount', 'price_old', 'price_new']);

export function fieldValue(f: Pick<Field, 'key' | 'value_text' | 'value_num' | 'value_date'>): string {
  if (f.key === 'doc_type' && f.value_text) return lookup(`docTypes.${f.value_text}`) ?? f.value_text;
  if (f.value_date) return formatDate(f.value_date);
  if (f.value_num !== null && f.value_num !== undefined) {
    const n = Number(f.value_num);
    // SPEC-GAP: amounts are shown in EUR; the extracted `currency` field is not applied yet.
    return f.key.startsWith('amount') || MONEY_KEYS.has(f.key) ? formatMoney(n) : numFmt().format(n);
  }
  if (f.key === 'iban' && f.value_text) return f.value_text.replace(/(.{4})/g, '$1 ').trim();
  if (f.key === 'recurring_interval' && f.value_text) return lookup(`intervals.${f.value_text}`) ?? f.value_text;
  return f.value_text ?? '—';
}

export function greeting(date = new Date()): string {
  const h = date.getHours();
  if (h < 5) return t('zia.greeting.night');
  if (h < 11) return t('zia.greeting.morning');
  if (h < 17) return t('zia.greeting.day');
  if (h < 22) return t('zia.greeting.evening');
  return t('zia.greeting.night');
}

export function confidenceLabel(c: number): string {
  return cached('pct', (tag) => new Intl.NumberFormat(tag, { style: 'percent', maximumFractionDigits: 0 })).format(c);
}
