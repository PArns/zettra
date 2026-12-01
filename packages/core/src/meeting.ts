/**
 * Meeting notes ↔ calendar events. Scores how likely a note (typed, handwritten, transcribed)
 * belongs to an event: time proximity, title overlap, attendees mentioned, explicit references.
 */

export interface MatchableEvent {
  id: string;
  title: string;
  start: string;
  end: string;
  allDay?: boolean;
  people: Array<{ name?: string; email?: string }>;
}

export interface MatchableNote {
  title: string;
  text: string;
  /** When the note was written / recorded (upload or creation time). */
  time: string;
}

export interface MeetingMatch {
  eventId: string;
  score: number;
  reasons: string[];
}

const STOP = new Set(
  'und oder der die das den dem des ein eine einer mit für von zu im in am an auf bei zum zur über nach vor meeting termin call besprechung notiz notizen protokoll the and for with of to on at re aw fw wg'.split(' '),
);

export function titleTokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((w) => w.length > 2 && !STOP.has(w)),
  );
}

function overlap(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let n = 0;
  for (const w of a) if (b.has(w)) n++;
  return n / Math.min(a.size, b.size);
}

/** Minutes from the event to the note: 0 inside the event, positive after, negative before. */
function minutesApart(noteMs: number, e: MatchableEvent): number {
  const s = Date.parse(e.start);
  const end = Date.parse(e.end) || s;
  if (noteMs >= s && noteMs <= end) return 0;
  return noteMs > end ? (noteMs - end) / 60000 : (noteMs - s) / 60000;
}

export function scoreMeeting(note: MatchableNote, e: MatchableEvent): MeetingMatch {
  const reasons: string[] = [];
  let score = 0;
  const noteMs = Date.parse(note.time);
  const body = `${note.title}\n${note.text}`.toLowerCase();

  // Time: notes are written during or shortly after a meeting.
  if (!e.allDay && Number.isFinite(noteMs)) {
    const d = minutesApart(noteMs, e);
    if (d === 0) {
      score += 0.45;
      reasons.push('Während des Termins erstellt');
    } else if (d > 0 && d <= 120) {
      score += 0.35;
      reasons.push(`${Math.round(d)} Min. nach dem Termin erstellt`);
    } else if (d < 0 && d >= -30) {
      score += 0.2;
      reasons.push('Kurz vor dem Termin erstellt');
    } else if (d > 0 && d <= 24 * 60) {
      score += 0.12;
      reasons.push('Am selben Tag erstellt');
    }
  } else if (e.allDay && Number.isFinite(noteMs) && new Date(noteMs).toISOString().slice(0, 10) === e.start.slice(0, 10)) {
    score += 0.1;
    reasons.push('Am selben Tag');
  }

  // Title overlap ("Sprint Planning" ↔ "Notizen Sprint Planning Q1").
  const t = overlap(titleTokens(e.title), titleTokens(`${note.title} ${note.text.slice(0, 300)}`));
  if (t > 0) {
    score += 0.4 * t;
    reasons.push(`Titel passt (${Math.round(t * 100)} %)`);
  }
  if (e.title.length >= 6 && body.includes(e.title.toLowerCase())) {
    score += 0.2;
    reasons.push('Termin im Text genannt');
  }

  // Attendees mentioned by name or address.
  const mentioned = e.people.filter((p) => {
    const first = p.name?.split(/\s+/)[0]?.toLowerCase();
    return (p.email && body.includes(p.email.toLowerCase())) || (p.name && body.includes(p.name.toLowerCase())) || (first && first.length >= 3 && new RegExp(`(?<![\\p{L}])${first}(?![\\p{L}])`, 'u').test(body));
  });
  if (mentioned.length) {
    score += Math.min(0.3, 0.12 * mentioned.length);
    reasons.push(`Teilnehmer erwähnt: ${mentioned.slice(0, 3).map((p) => p.name ?? p.email).join(', ')}`);
  }
  return { eventId: e.id, score: Math.round(Math.min(score, 0.98) * 100) / 100, reasons };
}

/**
 * Best event for a note, or undefined. A match needs either time *and* content evidence, or very
 * strong content evidence — "written at 10:30" alone links nothing.
 */
export function matchMeeting(note: MatchableNote, events: MatchableEvent[], threshold = 0.5): MeetingMatch | undefined {
  const scored = events
    .map((e) => scoreMeeting(note, e))
    .filter((m) => m.score >= threshold && m.reasons.some((r) => !/erstellt|selben Tag/.test(r)))
    .sort((a, b) => b.score - a.score);
  const best = scored[0];
  if (!best) return undefined;
  // Ambiguous (two events equally likely) → do not guess.
  if (scored[1] && scored[1].score >= best.score - 0.05) return undefined;
  return best;
}

/** Newsletters, notifications and other bulk mail: indexed as metadata only, no tasks/links. */
export function isBulkMail(headers: Record<string, string | undefined>, from?: string): boolean {
  const h = (k: string) => headers[k.toLowerCase()]?.toLowerCase() ?? '';
  if (h('list-unsubscribe') || h('list-id')) return true;
  if (/^(bulk|list|junk)$/.test(h('precedence'))) return true;
  if (h('auto-submitted') && h('auto-submitted') !== 'no') return true;
  if (from && /^(no-?reply|newsletter|news|marketing|mailer-daemon|notifications?)@/i.test(from)) return true;
  return false;
}
