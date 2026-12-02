/**
 * Meetings: who said what, and which note was written while it was said. Pure functions — the
 * audio models (ASR, diarization, speaker embeddings) run in model-server containers.
 */

export interface TimedText {
  start: number; // seconds
  end: number;
  text: string;
}
export interface DiarSegment {
  start: number;
  end: number;
  speaker: string; // cluster label from the diarizer ("SPEAKER_00")
}

/** Gives every transcript segment the speaker that overlaps it most (ties: the earlier speaker). */
export function assignSpeakers<T extends TimedText>(asr: T[], diar: DiarSegment[]): Array<T & { speaker: string | null }> {
  return asr.map((seg) => {
    const overlap = new Map<string, number>();
    for (const d of diar) {
      const o = Math.min(seg.end, d.end) - Math.max(seg.start, d.start);
      if (o > 0) overlap.set(d.speaker, (overlap.get(d.speaker) ?? 0) + o);
    }
    let best: string | null = null;
    let bestO = 0;
    for (const [speaker, o] of overlap) if (o > bestO) (best = speaker), (bestO = o);
    return { ...seg, speaker: best };
  });
}

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / Math.sqrt(na * nb) : 0;
}

/** Thresholds for cosine similarity of speaker embeddings (ECAPA/WeSpeaker-style, L2-normalised). */
export const VOICE_THRESHOLDS = { match: 0.75, ask: 0.5 } as const;

export interface Voiceprint {
  personId: string;
  embedding: number[];
  samples: number;
}

export interface VoiceMatch {
  /** match: confident enough to attribute (unreviewed); ask: play the snippet and ask; unknown: ask "who is this?" */
  decision: 'match' | 'ask' | 'unknown';
  personId: string | null;
  score: number;
  /** Best candidates for the question, highest first. */
  candidates: Array<{ personId: string; score: number }>;
}

/**
 * Compares one speaker's voice with the known voiceprints. A confident match needs the best score
 * above the threshold AND a clear margin to the runner-up — two similar voices are asked about.
 */
export function matchVoice(embedding: number[], prints: Voiceprint[], t = VOICE_THRESHOLDS): VoiceMatch {
  const scored = prints.map((p) => ({ personId: p.personId, score: Math.round(cosine(embedding, p.embedding) * 1000) / 1000 })).sort((a, b) => b.score - a.score);
  const best = scored[0];
  const runnerUp = scored[1]?.score ?? 0;
  const candidates = scored.filter((s) => s.score >= t.ask - 0.1).slice(0, 3);
  if (!best || best.score < t.ask) return { decision: 'unknown', personId: null, score: best?.score ?? 0, candidates };
  if (best.score >= t.match && best.score - runnerUp >= 0.08) return { decision: 'match', personId: best.personId, score: best.score, candidates };
  return { decision: 'ask', personId: best.personId, score: best.score, candidates };
}

/**
 * Voiceprint learning constants (pinned by learning.test.ts): one new sample counts at most
 * MAX_SHARE_OF_HISTORY of the seconds already in the print, but at least MIN_CAP_SECONDS — a single
 * long wrong answer cannot hijack an established print, a young print still learns fast.
 */
export const VOICE_LEARNING = { MAX_SHARE_OF_HISTORY: 0.5, MIN_CAP_SECONDS: 30 } as const;

/**
 * Running mean of a voiceprint, re-normalised; `samples` = seconds already in the print, `weight` =
 * seconds of speech in the new sample (capped, see VOICE_LEARNING).
 */
export function updateVoiceprint(current: number[] | null, samples: number, next: number[], weight = 1): number[] {
  const w = Math.min(weight, Math.max(samples * VOICE_LEARNING.MAX_SHARE_OF_HISTORY, VOICE_LEARNING.MIN_CAP_SECONDS));
  const out = current ? current.map((v, i) => (v * samples + (next[i] ?? 0) * w) / (samples + w)) : [...next];
  const norm = Math.sqrt(out.reduce((s, v) => s + v * v, 0)) || 1;
  return out.map((v) => v / norm);
}

/** The clearest stretch of one speaker for the "who is this?" question: longest segment, 3–12 s. */
export function pickSnippet(segments: Array<{ start: number; end: number; speaker: string | null }>, speaker: string): { start: number; end: number } | undefined {
  const own = segments.filter((s) => s.speaker === speaker).sort((a, b) => b.end - b.start - (a.end - a.start));
  const s = own[0];
  if (!s) return undefined;
  const len = s.end - s.start;
  if (len <= 12) return { start: s.start, end: s.end };
  const mid = (s.start + s.end) / 2;
  return { start: Math.round((mid - 6) * 10) / 10, end: Math.round((mid + 6) * 10) / 10 };
}

export interface TimedMark {
  id: string;
  /** Seconds since the recording started. */
  t: number;
}

/**
 * Which utterance a note mark (ink stroke group or typed line) belongs to: the one being spoken at
 * the mark's time, else the most recent one within `lookback` seconds (people write after hearing).
 */
export function alignMarks<U extends { start: number; end: number }>(marks: TimedMark[], utterances: U[], lookback = 20): Map<string, number> {
  const out = new Map<string, number>();
  const sorted = utterances.map((u, i) => ({ ...u, i })).sort((a, b) => a.start - b.start);
  for (const m of marks) {
    const during = sorted.find((u) => m.t >= u.start && m.t <= u.end);
    if (during) {
      out.set(m.id, during.i);
      continue;
    }
    let prev: (typeof sorted)[number] | undefined;
    for (const u of sorted) if (u.end <= m.t) prev = u;
    if (prev && m.t - prev.end <= lookback) out.set(m.id, prev.i);
  }
  return out;
}
