/**
 * "Answers with proof" (design doc §18 #4): question intents that are answered from typed facts
 * (SQL, never LLM arithmetic), plus prompt building and citation validation for RAG answers.
 */

import { DEFAULT_TOPICS, matchHints } from './taxonomy.js';

export type QuestionIntent =
  | { kind: 'deadlines'; horizonDays: number }
  | { kind: 'tasks' }
  | { kind: 'fixed_costs' }
  | { kind: 'contracts' }
  | { kind: 'spending'; year?: number; topicKeys: string[]; terms: string[] }
  | { kind: 'retrieval' };

const STOPWORDS = new Set(
  ('wie viel viele was wann wo wer welche welcher welches habe hab ich mich mir mein meine meinen meiner für fuer an ' +
    'im in am um zu der die das den dem des ein eine einen und oder ist sind war waren bis noch schon alle insgesamt ' +
    'ausgegeben bezahlt gezahlt kosten gekostet kostet zahle zahlen jahr jahres monat monatlich gesamt summe betrag beträge ' +
    'kann muss soll sollte wird werden es gibt the what how much did i my for in on of').split(' '),
);

export function questionTerms(q: string): string[] {
  return q
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s-]/gu, ' ')
    .split(/\s+/)
    .filter((w) => w.length > 2 && !STOPWORDS.has(w) && !/^\d{4}$/.test(w));
}

export function parseQuestion(question: string, now: Date = new Date()): QuestionIntent {
  const q = question.toLowerCase();
  const yearMatch = /\b(20\d{2}|19\d{2})\b/.exec(q);
  const year = yearMatch ? Number(yearMatch[1]) : /letztes\s+jahr|vorjahr|last\s+year/.test(q) ? now.getFullYear() - 1 : /dieses\s+jahr|heuer|this\s+year/.test(q) ? now.getFullYear() : undefined;

  if (/(fixkosten|laufende\s+kosten|monatliche\s+kosten|abos?\b|abonnements?|was\s+zahle\s+ich\s+(?:jeden|im|pro)\s+monat|fixed\s+costs|subscriptions?|recurring\s+(?:costs|payments)|what\s+do\s+i\s+pay\s+(?:every|per|a)\s+month)/.test(q)) {
    return { kind: 'fixed_costs' };
  }
  if (/(welche|meine|alle)\s+verträge|vertr(ä|ae)ge\s+(?:kündigen|kündbar)|kündbar|was\s+kann\s+ich\s+kündigen|(?:which|my|all)\s+contracts|what\s+can\s+i\s+cancel|contracts?\s+(?:to\s+)?cancel/.test(q)) {
    return { kind: 'contracts' };
  }
  if (/(was\s+muss\s+ich|to-?dos?|aufgaben|was\s+steht\s+an|was\s+ist\s+zu\s+tun|zu\s+erledigen|what\s+do\s+i\s+(?:have|need)\s+to\s+do|my\s+tasks|open\s+tasks)/.test(q)) {
    return { kind: 'tasks' };
  }
  if (/(fristen|fällig|deadline|was\s+läuft\s+(?:bald\s+)?ab|termine\s+(?:diese|nächste)|deadlines?|\bdue\b|what\s+expires)/.test(q) && !/wann\s+(?:ist|war|läuft)\s+\S+|when\s+(?:is|was|does)\s+\S+/.test(q)) {
    const horizonDays = /heute|today/.test(q) ? 1 : /woche|week/.test(q) ? 7 : /monat|month/.test(q) ? 31 : 60;
    return { kind: 'deadlines', horizonDays };
  }
  if (/(wie\s*viel|was\s+(?:habe|hab)\s+ich\s+.*(?:ausgegeben|bezahlt|gezahlt)|was\s+hat\s+.*gekostet|summe|ausgaben|how\s+much|total\s+spent|what\s+did\s+i\s+(?:spend|pay))/.test(q)) {
    const topicKeys = matchHints(q, DEFAULT_TOPICS).map((m) => m.key);
    const topicHints = new Set(DEFAULT_TOPICS.filter((t) => topicKeys.includes(t.key)).flatMap((t) => [...t.hints, t.title.toLowerCase()]));
    const terms = questionTerms(q).filter((w) => ![...topicHints].some((h) => w.startsWith(h) || h.startsWith(w)));
    return { kind: 'spending', ...(year ? { year } : {}), topicKeys, terms };
  }
  return { kind: 'retrieval' };
}

export interface AskSource {
  n: number;
  title: string;
  date?: string | null;
  text: string;
}

export const ASK_PROMPT_VERSION = 'ask-v1';

export function buildAskPrompt(question: string, sources: AskSource[]): string {
  const blocks = sources
    .map((s) => `<source id="${s.n}" title="${s.title.replace(/"/g, "'")}"${s.date ? ` date="${s.date}"` : ''}>\n${s.text}\n</source>`)
    .join('\n\n');
  return [
    'You answer questions about the user\'s personal documents (letters, invoices, contracts, e-mails, notes).',
    'Use only the sources below. Cite every claim with the source id in square brackets, e.g. [2].',
    'If the sources do not contain the answer, say so plainly — do not guess.',
    'Answer in the language of the question, briefly (1-4 sentences), with exact dates and amounts as written in the sources.',
    '',
    blocks,
    '',
    `Question: ${question}`,
  ].join('\n');
}

/** Returns the citation ids used in an answer, dropping ids that were never provided. */
export function validateCitations(answer: string, validIds: number[]): { answer: string; used: number[] } {
  const valid = new Set(validIds);
  const used: number[] = [];
  const cleaned = answer.replace(/\[(\d+(?:\s*,\s*\d+)*)\]/g, (_m, ids: string) => {
    const keep = ids
      .split(',')
      .map((x) => Number(x.trim()))
      .filter((x) => valid.has(x));
    for (const k of keep) if (!used.includes(k)) used.push(k);
    return keep.length ? `[${keep.join(', ')}]` : '';
  });
  return { answer: cleaned.replace(/\s+([.,;:])/g, '$1').trim(), used };
}

/**
 * Model-free answer: the best-matching sentences from the top sources, each with its citation.
 * Terms that already appear in a source's title only identify the document ("Telekom Vertrag"),
 * so they weigh less than terms that answer the question ("Kündigungsfrist").
 */
/**
 * Sentence ends: . ! ? before whitespace, or a line break — but not after common abbreviations
 * ("Rechnung Nr. 4711", "z. B.", "ca.") or a day number ("am 3. Dezember").
 */
const SENTENCE_END = /(?<!\b(?:Nr|Str|Tel|Fax|ca|bzw|inkl|zzgl|ggf|vgl|evtl|Dr|Hr|Fr|St|Abs|Art|Kto|Mio|Mrd|usw|etc|z|u|d|B|a|h|No|no|vs)\.)(?<!\b\d{1,2}\.)(?<=[.!?])\s+|\n+/;

export function extractiveAnswer(
  question: string,
  sources: AskSource[],
  maxSentences = 2,
): { answer: string; used: number[]; quotes: Record<number, string> } {
  const terms = questionTerms(question);
  if (terms.length === 0 || sources.length === 0) return { answer: '', used: [], quotes: {} };
  const stem = (t: string) => t.slice(0, Math.max(4, t.length - 2));
  const scored: Array<{ n: number; sentence: string; score: number }> = [];
  for (const s of sources) {
    const title = s.title.toLowerCase();
    for (const sentence of s.text.split(SENTENCE_END)) {
      const lower = sentence.toLowerCase();
      let score = 0;
      for (const t of terms) {
        if (!lower.includes(stem(t))) continue;
        score += title.includes(stem(t)) ? 0.3 : 1 + Math.min(t.length, 16) / 32;
      }
      if (score > 0 && sentence.trim().length > 8) scored.push({ n: s.n, sentence: sentence.trim(), score: score + 0.01 / s.n });
    }
  }
  scored.sort((a, b) => b.score - a.score);
  const best = scored[0]?.score ?? 0;
  // Keep only sentences that are about as relevant as the best one.
  const picked = scored.filter((p) => p.score >= best * 0.6).slice(0, maxSentences);
  const used = [...new Set(picked.map((p) => p.n))];
  const quotes: Record<number, string> = {};
  for (const p of picked) quotes[p.n] ??= p.sentence;
  return { answer: picked.map((p) => `${p.sentence.replace(/[.\s]+$/, '')} [${p.n}].`).join(' '), used, quotes };
}
