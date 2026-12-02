import { z } from 'zod';
import { extractDates, toIsoDate } from './dates.js';

/**
 * Action items of a meeting: from the typed notes (user-written) and from the recording's
 * transcript (machine output). Due dates are resolved here, deterministically, against the meeting
 * date — a model only quotes the phrase ("bis Freitag"), it never does date arithmetic (invariant 12).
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

// ---- typed notes ----------------------------------------------------------------------------

export interface NoteActionItem {
  /** The line as the user wrote it (without the checkbox / prefix). */
  text: string;
  checked: boolean;
  /** "@Anna" → "Anna". */
  assignee?: string;
  duePhrase?: string;
}

const CHECKBOX = /^(?:[-*•]\s*)?\[([ xX✓✔]?)\]\s*(.+)$/u;
const BOX_GLYPH = /^([☐☑☒✓✔])\s*(.+)$/u;
const PREFIX = /^(?:[-*•]\s*)?(?:todo|to-do|to do|aufgabe|action(?:\s+item)?|ai|ap)\s*[:–-]\s*(.+)$/iu;
const ARROW = /^(?:[-*•]\s*)?(?:→|->|=>)\s*(.+)$/u;

/**
 * To-dos in a meeting's typed paragraphs: checkbox lines ("[ ] …", "- [x] …", "☐ …") and lines that
 * start with "TODO:", "Aufgabe:", "Action:", "AP:" or an arrow ("→ @Anna Angebot schicken bis Freitag").
 */
export function noteActionItems(text: string): NoteActionItem[] {
  const out = new Map<string, NoteActionItem>();
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    let body: string | undefined;
    let checked = false;
    let m: RegExpExecArray | null;
    if ((m = CHECKBOX.exec(line))) (body = m[2]), (checked = !!m[1]?.trim());
    else if ((m = BOX_GLYPH.exec(line))) (body = m[2]), (checked = m[1] !== '☐');
    else if ((m = PREFIX.exec(line)) || (m = ARROW.exec(line))) body = m[1];
    body = body?.replace(/\s+/g, ' ').trim();
    if (!body || out.has(body.toLowerCase())) continue;
    const assignee = /(?:^|\s)@([\p{L}][\p{L}\p{N}._-]*)/u.exec(body)?.[1];
    const duePhrase = findDuePhrase(body);
    out.set(body.toLowerCase(), { text: body.slice(0, 300), checked, ...(assignee ? { assignee } : {}), ...(duePhrase ? { duePhrase } : {}) });
  }
  return [...out.values()];
}

/**
 * Ticks or unticks the to-do `key` (its text, lower-cased — the key a task keeps of it) in a typed
 * paragraph; only that line's box changes. Undefined when no checkbox line has that text or the
 * box is already so (a "TODO:" line has no box to tick).
 */
export function setNoteTodo(text: string, key: string, checked: boolean): string | undefined {
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!;
    const line = raw.trim();
    const box = CHECKBOX.exec(line);
    const glyph = box ? undefined : BOX_GLYPH.exec(line);
    const m = box ?? glyph;
    if (!m || m[2]!.replace(/\s+/g, ' ').trim().slice(0, 300).toLowerCase() !== key) continue;
    const was = box ? !!m[1]?.trim() : m[1] !== '☐';
    if (was === checked) return undefined;
    lines[i] = box ? raw.replace(/\[[ xX✓✔]?\]/u, checked ? '[x]' : '[ ]') : raw.replace(/[☐☑☒✓✔]/u, checked ? '☑' : '☐');
    return lines.join('\n');
  }
  return undefined;
}

// ---- transcript -------------------------------------------------------------------------------

export interface TranscriptLine {
  id: string;
  start: number;
  text: string;
  /** Person name, or "Sprecher 2" when unknown. */
  speaker: string | null;
}

export interface TranscriptActionItem {
  utteranceId: string;
  at: number;
  title: string;
  /** A named assignee ("Anna"); undefined when it is the speaker or nobody. */
  assignee?: string;
  /** The speaker committed themself ("ich mache das"). */
  assigneeIsSpeaker: boolean;
  duePhrase?: string;
  confidence: number;
}

const SELF =
  /\b(?:ich|wir)\s+(?:mache|mach|machen|kümmere\s+mich|kümmern\s+uns|übernehme|übernehmen|schicke|schick|schicken|sende|schreibe|schreiben|kläre|klären|melde\s+mich|bereite|erstelle|prüfe|prüfen|rufe|organisiere|besorge|buche|frage|werde|werden)\b|\b(?:I'll|I\s+will|I'm\s+going\s+to|I\s+can\s+take|I'll\s+take|we'll|let\s+me)\b/iu;
const ASK = /\b(?:kannst\s+du|könntest\s+du|kannst\s+du\s+bitte|können\s+sie|könnten\s+sie|würdest\s+du|can\s+you|could\s+you|would\s+you|please)\b/iu;
const NAME_BEFORE = /(?:^|[.!?]\s+)([\p{Lu}][\p{L}-]+),\s+(?:kannst|könntest|können|könnten|würdest|can|could|would|please)\b/u;
const NAME_AFTER = /\b(?:kannst\s+du|könntest\s+du|can\s+you|could\s+you|would\s+you)\s*,?\s+([\p{Lu}][\p{L}-]+)\s*,/u;
const NOT_A_NAME = new Set(['Bitte', 'Please', 'Du', 'Sie', 'Ich', 'Wir', 'Dann', 'Also', 'Okay', 'Ok', 'Gut', 'Und', 'So']);

/**
 * Model-free fallback: commitments ("ich kümmere mich …", "I'll send …") and requests ("Anna, kannst
 * du … bis Freitag?"). Low confidence; only ever a suggestion for the user to accept.
 */
export function heuristicActionItems(lines: TranscriptLine[]): TranscriptActionItem[] {
  const out: TranscriptActionItem[] = [];
  for (const l of lines) {
    const text = l.text.replace(/\s+/g, ' ').trim();
    // Open questions ("Wer kümmert sich um …?") are not commitments.
    if (!text || /^(?:wer|who)\b/i.test(text)) continue;
    const self = SELF.test(text);
    const ask = !self && ASK.test(text);
    if (!self && !ask) continue;
    const named = ask ? (NAME_BEFORE.exec(text)?.[1] ?? NAME_AFTER.exec(text)?.[1]) : undefined;
    const assignee = named && !NOT_A_NAME.has(named) ? named : undefined;
    const duePhrase = findDuePhrase(text);
    out.push({
      utteranceId: l.id,
      at: l.start,
      title: text.slice(0, 200),
      ...(assignee ? { assignee } : {}),
      assigneeIsSpeaker: self,
      ...(duePhrase ? { duePhrase } : {}),
      confidence: 0.45,
    });
  }
  return out;
}

export const ACTION_ITEMS_PROMPT_VERSION = 'meeting-actions-v1';

export const actionItemsSchema = z.object({
  items: z
    .array(
      z.object({
        line: z.number().int().min(0),
        title: z.string().trim().min(1).max(200),
        assignee: z.string().trim().max(120).nullish(),
        assigneeIsSpeaker: z.boolean().optional().default(false),
        due: z.string().trim().max(80).nullish(),
        confidence: z.number().min(0).max(1),
      }),
    )
    .max(50),
});

/** The versioned extraction prompt: the model quotes; dates are resolved by parseDuePhrase. */
export function buildActionItemsPrompt(lines: TranscriptLine[]): string {
  return [
    'You extract action items from a meeting transcript. Answer with JSON only.',
    'An action item is a concrete commitment or request: someone will do something ("I will send the offer", "Anna, can you check the contract by Friday?").',
    'Not action items: general discussion, past events, open questions without an owner, small talk.',
    'For each item give:',
    '- line: the number in [brackets] of the line where it is said;',
    '- title: a short imperative task in the language of the transcript (e.g. "Angebot an Müller schicken");',
    '- assignee: the name of the person who will do it, exactly as written in the transcript, or null;',
    '- assigneeIsSpeaker: true when the speaker of that line commits themself;',
    '- due: the deadline phrase copied verbatim from the line (e.g. "bis Freitag", "next week", "15.12."), or null. Never compute a date;',
    '- confidence: 0..1, your real certainty.',
    'Shape: {"items":[{"line","title","assignee","assigneeIsSpeaker","due","confidence"}]}',
    '--- TRANSCRIPT ---',
    ...lines.map((l, i) => `[${i}] ${l.speaker ?? '?'}: ${l.text}`),
  ]
    .join('\n')
    .slice(0, 24000);
}

/**
 * Validates model output against the transcript: the line must exist and the due phrase must be a
 * quote of that line (else it is dropped — no invented deadlines).
 */
export function parseActionItems(raw: unknown, lines: TranscriptLine[]): TranscriptActionItem[] {
  const parsed = actionItemsSchema.parse(raw);
  const out: TranscriptActionItem[] = [];
  for (const it of parsed.items) {
    const l = lines[it.line];
    if (!l) continue;
    const due = it.due && l.text.toLowerCase().includes(it.due.toLowerCase()) ? (findDuePhrase(it.due) ?? it.due) : undefined;
    out.push({
      utteranceId: l.id,
      at: l.start,
      title: it.title,
      ...(it.assignee && !it.assigneeIsSpeaker ? { assignee: it.assignee } : {}),
      assigneeIsSpeaker: it.assigneeIsSpeaker,
      ...(due ? { duePhrase: due } : {}),
      confidence: it.confidence,
    });
  }
  return out;
}

// ---- dedupe and assignees -------------------------------------------------------------------

/** Normalised identity of an action item's wording. */
export function actionKey(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
}

const tokens = (s: string) => new Set(actionKey(s).split(' ').filter((w) => w.length > 2));

/** The same item again: same wording, or said at the same moment with mostly the same words. */
export function sameAction(a: { title: string; at?: number | null }, b: { title: string; at?: number | null }): boolean {
  if (actionKey(a.title) === actionKey(b.title)) return true;
  if (a.at == null || b.at == null || Math.abs(a.at - b.at) > 1.5) return false;
  const x = tokens(a.title);
  const y = tokens(b.title);
  if (!x.size || !y.size) return true; // same moment, nothing to compare: one item
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / Math.min(x.size, y.size) >= 0.4;
}

/** Candidates that are neither already known (in any review state) nor repeated among themselves. */
export function dedupeActionItems<T extends { title: string; at?: number | null }>(candidates: T[], known: Array<{ title: string; at?: number | null }>): T[] {
  const kept: T[] = [];
  for (const c of candidates) if (!known.some((k) => sameAction(c, k)) && !kept.some((k) => sameAction(c, k))) kept.push(c);
  return kept;
}

/** A name ("Anna", "anna berger") → the one person it can only mean, or undefined. */
export function resolveAssignee(name: string, people: Array<{ id: string; name: string }>): string | undefined {
  const n = name.toLowerCase().replace(/^@/, '').replace(/[._]/g, ' ').trim();
  if (!n) return undefined;
  const full = people.filter((p) => p.name.toLowerCase() === n);
  if (full.length === 1) return full[0]!.id;
  const first = people.filter((p) => p.name.toLowerCase().split(/\s+/)[0] === n);
  return first.length === 1 ? first[0]!.id : undefined;
}
