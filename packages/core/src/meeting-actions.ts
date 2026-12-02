import { z } from 'zod';
/**
 * Action items of a meeting: from the typed notes (user-written) and from the recording's
 * transcript (machine output). Due dates come from `due.ts`.
 */
import { DEFAULT_TIMEZONE, findDuePhrase, localDay, parseDuePhrase, validTimeZone } from './due.js';

export { DEFAULT_TIMEZONE, findDuePhrase, localDay, parseDuePhrase, validTimeZone };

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
