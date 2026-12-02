/**
 * Contract between the pipeline and an LLM enrichment call (structured output, design doc §9),
 * plus the deterministic heuristic fallback that produces the same shape.
 */

import { z } from 'zod';
import { extractDates, extractRelativeDue, pickDeadlines, pickDocumentDate } from './dates.js';
import { extractFields } from './fields.js';
import { findAppointment } from './actions.js';
import { formatPeriod, parseContractTerms } from './contract.js';
import { detectInterval, detectIssuer, extractRecurring, monthlyEquivalent } from './money.js';
import { detectPriceChange } from './change.js';
import { DEFAULT_TOPICS, DOC_TYPES, matchHints } from './taxonomy.js';

export const enrichmentSchema = z.object({
  docType: z.string().nullable(),
  docTypeConfidence: z.number().min(0).max(1),
  title: z.string().min(1).max(200).nullable(),
  summary: z.string().max(2000).nullable(),
  documentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
  language: z.string().max(8).nullable(),
  topics: z.array(z.object({ key: z.string(), confidence: z.number().min(0).max(1) })).max(5),
  tags: z.array(z.object({ name: z.string().min(1).max(60), confidence: z.number().min(0).max(1) })).max(10),
  fields: z
    .array(
      z.object({
        key: z.string(),
        valueText: z.string().optional(),
        valueNum: z.number().optional(),
        valueDate: z.string().optional(),
        confidence: z.number().min(0).max(1),
        quote: z.string().optional(),
      }),
    )
    .max(30),
});
export type Enrichment = z.infer<typeof enrichmentSchema>;

// v2: the user's described tags are offered as candidates (their descriptions steer the choice).
export const ENRICH_PROMPT_VERSION = 'enrich-v2';

export function buildEnrichPrompt(input: { text: string; filename?: string; topicKeys: string[]; userTags?: Array<{ name: string; description: string }> }): string {
  const docTypes = DOC_TYPES.map((d) => `${d.key} (${d.title}): fields ${d.fields.join(', ') || '-'}`).join('\n');
  return [
    'You classify a personal document for a document graph. Answer with JSON only.',
    'Allowed docType values:',
    docTypes,
    `Allowed topic keys: ${input.topicKeys.join(', ')}`,
    'Tags: short, lower-case keywords in the document language (company names, subjects). Max 8.',
    input.userTags?.length
      ? `The user's own tags, described by the user. Add one (exact name) to "tags" only when the document fits its description:\n${input.userTags
          .slice(0, 50)
          .map((t) => `- ${t.name}: ${t.description.replace(/\s+/g, ' ').slice(0, 300)}`)
          .join('\n')}`
      : '',
    'Dates as YYYY-MM-DD. Amounts as numbers. Confidence 0..1 must reflect real certainty.',
    'Summary: 1-3 sentences in the document language.',
    'Shape: {"docType","docTypeConfidence","title","summary","documentDate","language","topics":[{"key","confidence"}],"tags":[{"name","confidence"}],"fields":[{"key","valueText?","valueNum?","valueDate?","confidence","quote?"}]}',
    input.filename ? `Filename: ${input.filename}` : '',
    '--- DOCUMENT ---',
    input.text.slice(0, 12000),
  ]
    .filter(Boolean)
    .join('\n');
}

/** Model-free enrichment: keyword taxonomy + regex fields + date heuristics. */
export function heuristicEnrichment(input: { text: string; filename?: string }): Enrichment {
  const { text } = input;
  const docType = matchHints(text, DOC_TYPES)[0];
  const topics = matchHints(text, DEFAULT_TOPICS)
    .slice(0, 3)
    .map((t) => ({ key: t.key, confidence: t.confidence }));
  const dates = extractDates(text);
  const fields: Enrichment['fields'] = extractFields(text).map((f) => ({
    key: f.key,
    ...(f.valueText !== undefined ? { valueText: f.valueText } : {}),
    ...(f.valueNum !== undefined ? { valueNum: f.valueNum } : {}),
    ...(f.valueDate !== undefined ? { valueDate: f.valueDate } : {}),
    confidence: f.confidence,
    quote: f.evidence.quote,
  }));
  for (const d of pickDeadlines(dates).slice(0, 2)) {
    const key = d.label?.startsWith('kündig') ? 'cancel_by' : /abgabe|einreich|rückmeld|antwort/.test(d.label ?? '') ? 'response_deadline' : 'due_date';
    if (!fields.some((f) => f.key === key)) fields.push({ key, valueDate: d.date, confidence: 0.65, quote: `${d.label ?? ''} ${d.raw}`.trim() });
  }
  const documentDate = pickDocumentDate(dates);
  if (!fields.some((f) => f.key === 'due_date')) {
    const rel = extractRelativeDue(text, documentDate);
    if (rel) fields.push({ key: 'due_date', valueDate: rel.date, confidence: rel.kind === 'immediate' ? 0.7 : 0.6, quote: rel.quote });
  }
  // Tags without a model: the distinctive keywords that triggered topics (never generic ones).
  const generic = new Set(['iban', 'bank', 'amt', 'vertrag', 'buchung', 'beleg', 'reise', 'strom', 'gas']);
  const tagNames = [...new Set(matchHints(text, DEFAULT_TOPICS).flatMap((m) => m.hits))]
    // Field labels ("vertragsnummer", "rechnungsdatum") describe structure, not content.
    .filter((h) => !generic.has(h) && h.length >= 4 && !/(nummer|datum|nr\.?|-id)$/.test(h))
    .slice(0, 6);
  for (const extra of deterministicFacts(text)) if (!fields.some((f) => f.key === extra.key)) fields.push(extra);

  const firstLine = titleLine(text);
  return {
    docType: docType?.key ?? null,
    docTypeConfidence: docType?.confidence ?? 0,
    title: deriveTitle(input.filename, firstLine),
    summary: text.length > 0 ? `${text.replace(/\s+/g, ' ').slice(0, 280).trim()}${text.length > 280 ? ' …' : ''}` : null,
    documentDate: documentDate ?? null,
    language: guessLanguage(text),
    topics,
    tags: tagNames.map((name) => ({ name, confidence: 0.5 })),
    fields,
  };
}

type FieldOut = Enrichment['fields'][number];

/**
 * Facts that rules extract reliably — added to every enrichment (LLM or heuristic) when the
 * model did not provide them: issuer, recurring costs, contract terms, appointments.
 */
export function deterministicFacts(text: string, now: Date = new Date()): FieldOut[] {
  const out: FieldOut[] = [];
  const issuer = detectIssuer(text);
  if (issuer) out.push({ key: 'issuer', valueText: issuer, confidence: 0.7, quote: issuer });
  // A price-change letter names both prices; the new one is what you pay from now on.
  const change = detectPriceChange(text);
  if (change) {
    out.push({ key: 'price_old', valueNum: change.from, confidence: 0.75, quote: change.quote });
    out.push({ key: 'price_new', valueNum: change.to, confidence: 0.75, quote: change.quote });
    if (change.effective) out.push({ key: 'price_effective', valueDate: change.effective, confidence: 0.7, quote: change.quote });
  }
  const found = extractRecurring(text);
  const interval = change && !found ? detectInterval(text) : undefined;
  const rec =
    found && change && Math.abs(found.amount - change.from) < 0.005
      ? { ...found, amount: change.to, quote: change.quote }
      : !found && change && interval
        ? { amount: change.to, interval, quote: change.quote }
        : found;
  if (rec) {
    out.push({ key: 'recurring_amount', valueNum: rec.amount, confidence: 0.6, quote: rec.quote });
    out.push({ key: 'recurring_interval', valueText: rec.interval, confidence: 0.6, quote: rec.quote });
    out.push({ key: 'monthly_cost', valueNum: monthlyEquivalent(rec.amount, rec.interval), confidence: 0.6, quote: rec.quote });
  }
  const terms = parseContractTerms(text, now);
  // A special right to cancel after a price increase is a cancellation deadline of its own.
  if (change?.specialCancelBy && !terms.cancelBy) terms.cancelBy = change.specialCancelBy;
  if (terms.start) out.push({ key: 'contract_start', valueDate: terms.start, confidence: 0.65 });
  if (terms.effectiveEnd ?? terms.end) out.push({ key: 'contract_end', valueDate: (terms.effectiveEnd ?? terms.end)!, confidence: 0.6 });
  if (terms.noticePeriod) out.push({ key: 'notice_period', valueText: formatPeriod(terms.noticePeriod), confidence: 0.7 });
  if (terms.renewal) out.push({ key: 'renewal_period', valueText: formatPeriod(terms.renewal), confidence: 0.65 });
  if (terms.cancelBy) out.push({ key: 'cancel_by', valueDate: terms.cancelBy, confidence: 0.65 });
  const appointment = findAppointment(text);
  if (appointment) out.push({ key: 'appointment', valueDate: appointment, confidence: 0.6 });
  return out;
}

/** The line a text is named after: the first one of a sensible length. */
function titleLine(text: string): string | undefined {
  return text
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length >= 4 && l.length <= 120);
}

/** A note's title from its text at once (the pipeline later derives the same one). */
export function noteTitle(text: string): string {
  const line = titleLine(text.replace(/^#{1,6}\s+/gm, '')) ?? text.trim().replace(/\s+/g, ' ').slice(0, 80);
  return deriveTitle(undefined, line) ?? line;
}

export function deriveTitle(filename: string | undefined, firstLine: string | undefined): string | null {
  const fromFile = filename
    ?.replace(/\.[a-z0-9]{1,5}$/i, '')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Scanner names like "scan_0001" or "IMG_2034" carry no meaning.
  const meaningless = !fromFile || /^(scan|img|image|dsc|document|dokument|file|upload|note|notiz|untitled)[\s-]*\d*$/i.test(fromFile);
  if (!meaningless) return fromFile!.slice(0, 200);
  // A sentence makes a title without its full stop ("Anruf mit Autohaus Meier."); an ellipsis stays.
  return firstLine?.slice(0, 200).replace(/(?<!\.)\.$/, '') ?? fromFile ?? null;
}

export function guessLanguage(text: string): string | null {
  const sample = ` ${text.slice(0, 4000).toLowerCase()} `;
  const de = [' der ', ' die ', ' und ', ' nicht ', ' mit ', ' für ', ' ist ', ' sie '].filter((w) => sample.includes(w)).length;
  const en = [' the ', ' and ', ' not ', ' with ', ' for ', ' is ', ' you ', ' of '].filter((w) => sample.includes(w)).length;
  if (de === 0 && en === 0) return null;
  return de >= en ? 'de' : 'en';
}
