/**
 * E-mail classification: spam, bulk ("unimportant": newsletters, notifications, promotions) or
 * normal. Pure function over header signals — the mail server's own spam verdict, sender
 * authentication, the folder it was filed in, provider categories — plus an explicit user rule for
 * the sender, which always wins (invariant 14: rules come only from explicit user action).
 */
import { isBulkMail } from './meeting.js';

export const MAIL_CLASSES = ['spam', 'bulk', 'normal'] as const;
export type MailClass = (typeof MAIL_CLASSES)[number];

/** Headers the classifier reads (lower-case keys). */
export const MAIL_CLASS_HEADERS = [
  'list-unsubscribe',
  'list-id',
  'precedence',
  'auto-submitted',
  'x-spam-flag',
  'x-spam-status',
  'x-spam-score',
  'x-spam',
  'x-spam-level',
  'x-rspamd-score',
  'x-ms-exchange-organization-scl',
  'x-forefront-antispam-report',
  'authentication-results',
  'received-spf',
  'feedback-id',
  'x-campaign',
  'x-mailer',
] as const;

export interface MailClassInput {
  headers: Partial<Record<string, string>>;
  from?: string;
  fromName?: string;
  /** IMAP folder the mail was found in. */
  folder?: string;
  /** Provider labels (Gmail: SPAM, CATEGORY_PROMOTIONS, …). */
  labels?: string[];
  /** The virus scanner flagged the mail itself (phishing signatures). */
  scannerHit?: boolean;
  /** Explicit user rule for this sender. */
  senderRule?: MailClass;
}

export interface MailClassResult {
  mailClass: MailClass;
  confidence: number;
  reasons: string[];
}

const JUNK_FOLDER = /(^|[/.])(junk|spam|junk[- ]?e-?mail|junk[- ]?mail|bulk mail|spam-?verdacht|unerw[üu]nscht|werbung)$/i;
const BULK_LABELS = new Set(['CATEGORY_PROMOTIONS', 'CATEGORY_SOCIAL', 'CATEGORY_UPDATES', 'CATEGORY_FORUMS']);
/** Well-known brands that phishing mails impersonate in the display name. */
const BRANDS = ['paypal', 'amazon', 'apple', 'microsoft', 'sparkasse', 'volksbank', 'commerzbank', 'deutsche bank', 'ing', 'dhl', 'netflix', 'telekom', 'vodafone', 'ebay', 'google', 'finanzamt', 'elster', 'n26', 'postbank', 'dkb', 'comdirect', 'hermes', 'dpd', 'ups'];

function authFailures(results: string, receivedSpf: string): string[] {
  const fails: string[] = [];
  if (/\bdmarc=fail\b/.test(results)) fails.push('dmarc');
  if (/\bdkim=fail\b/.test(results)) fails.push('dkim');
  if (/\bspf=(fail|softfail)\b/.test(results) || /^(fail|softfail)\b/.test(receivedSpf)) fails.push('spf');
  return fails;
}

export function classifyMail(input: MailClassInput): MailClassResult {
  if (input.senderRule) return { mailClass: input.senderRule, confidence: 1, reasons: ['your rule for this sender'] };
  const h = (k: string) => input.headers[k]?.toLowerCase().trim() ?? '';
  const spam: string[] = [];
  let spamScore = 0;

  if (input.scannerHit) (spamScore += 10), spam.push('virus scanner: phishing/malware');
  if (h('x-spam-flag') === 'yes' || /^yes\b/.test(h('x-spam-status')) || /^(yes|true)\b/.test(h('x-spam'))) (spamScore += 6), spam.push('mail server marked it as spam');
  const score = Number.parseFloat(h('x-spam-score') || h('x-rspamd-score') || (h('x-spam-status').match(/score=(-?[\d.]+)/)?.[1] ?? ''));
  if (Number.isFinite(score) && score >= 5) (spamScore += 4), spam.push(`spam score ${score}`);
  const scl = Number.parseInt(h('x-ms-exchange-organization-scl') || (h('x-forefront-antispam-report').match(/scl:(-?\d+)/)?.[1] ?? ''), 10);
  if (Number.isFinite(scl) && scl >= 5) (spamScore += 6), spam.push(`Exchange SCL ${scl}`);
  if (input.folder && JUNK_FOLDER.test(input.folder.trim())) (spamScore += 6), spam.push(`filed in "${input.folder}"`);
  if (input.labels?.includes('SPAM')) (spamScore += 8), spam.push('Gmail: spam');
  const fails = authFailures(h('authentication-results'), h('received-spf'));
  if (fails.includes('dmarc') || (fails.includes('dkim') && fails.includes('spf'))) (spamScore += 4), spam.push(`sender not authenticated (${fails.join(', ')} failed)`);
  // "PayPal Service <konto@paypal-sicherheit.xyz>": a brand in the display name, not in the domain.
  const name = (input.fromName ?? '').toLowerCase();
  const domain = (input.from ?? '').toLowerCase().split('@')[1] ?? '';
  const brand = BRANDS.find((b) => new RegExp(`\\b${b}\\b`).test(name));
  // Compare with the registrable domain: "paypal-sicherheit.xyz.ru" belongs to xyz.ru, not PayPal.
  const labels = domain.split('.');
  const registrable = labels.slice(/^(co|com|org|net|gov|ac)$/.test(labels.at(-2) ?? '') ? -3 : -2).join('.');
  if (brand && domain && !registrable.replace(/[^a-z]/g, '').includes(brand.replace(/[^a-z]/g, ''))) {
    spamScore += fails.length ? 5 : 3;
    spam.push(`display name "${input.fromName}" does not match ${domain}`);
  }
  // Another address in the display name ("service@bank.de <x@evil.ru>").
  const nameAddress = name.match(/[\w.+-]+@([\w-]+\.[\w.-]+)/)?.[1];
  if (nameAddress && domain && nameAddress !== domain) (spamScore += 3), spam.push('display name shows a different address');

  if (spamScore >= 6) return { mailClass: 'spam', confidence: Math.min(0.99, 0.55 + spamScore / 25), reasons: spam };

  const bulk: string[] = [];
  if (isBulkMail(input.headers as Record<string, string | undefined>, input.from)) bulk.push('newsletter/notification headers');
  const providerCategory = input.labels?.find((l) => BULK_LABELS.has(l));
  if (providerCategory) bulk.push(`Gmail: ${providerCategory.replace('CATEGORY_', '').toLowerCase()}`);
  if (h('feedback-id') || h('x-campaign') || /mailchimp|sendgrid|mailjet|brevo|sendinblue|hubspot|klaviyo|rapidmail|cleverreach/.test(h('x-mailer'))) bulk.push('sent by a mass-mail service');
  if (bulk.length) return { mailClass: 'bulk', confidence: Math.min(0.95, 0.6 + bulk.length * 0.12), reasons: [...bulk, ...spam] };

  return { mailClass: 'normal', confidence: spam.length ? 0.55 : 0.8, reasons: spam };
}
