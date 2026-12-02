import { jsonBody, request } from '../api';

/** Meetings: API client, types and the pure helpers of the meeting page (unit-tested). */

export interface Utterance {
  id: string;
  start: number;
  end: number;
  text: string;
  label: string | null;
  personId: string | null;
  personName: string | null;
  review: string;
  origin: string;
  confidence: number;
}
/** x, y in page units (0–1000 wide), pressure 0–1, ms since the stroke began. */
export type InkPoint = [number, number, number, number];
export interface StrokePayload {
  points: InkPoint[];
  color: string;
  width: number;
}
export type Mark =
  | { id: string; kind: 'stroke'; t: number; page: number; payload: StrokePayload; utteranceId?: string | null }
  | { id: string; kind: 'text'; t: number; page: number; payload: { text: string }; utteranceId?: string | null };
export interface SpeakerQuestionView {
  id: string;
  recordingId: string;
  note: { id: string; title: string | null } | null;
  label: string;
  snippet: { start: number; end: number };
  seconds: number;
  candidates: Array<{ personId: string; name: string; score: number }>;
}
/** A task of the meeting: a typed to-do or an accepted suggestion from the recording. */
export interface MeetingTask {
  id: string;
  title: string;
  due: string | null;
  done: boolean;
  assigneeId: string | null;
  assigneeName: string | null;
  fromRecording: boolean;
  utteranceId: string | null;
  /** Seconds into the recording (where it was said or written). */
  at: number | null;
}
/** An action item the recording suggests; the user accepts, edits or rejects it. */
export interface ActionSuggestion {
  id: string;
  title: string;
  due: string | null;
  duePhrase: string | null;
  at: number;
  utteranceId: string | null;
  speaker: string | null;
  quote: string;
  origin: 'model' | 'heuristic' | string;
  confidence: number;
  assigneeId: string | null;
  assigneeName: string | null;
}
export interface MeetingView {
  note: { id: string; title: string | null; createdAt: string };
  event: { id: string; title: string | null; occurredAt: string | null } | null;
  recording: { id: string; status: string; mime: string | null; error: string | null; startedAt: string | null } | null;
  utterances: Utterance[];
  marks: Mark[];
  questions: SpeakerQuestionView[];
  /** Older servers omit it. */
  actions?: { tasks: MeetingTask[]; suggestions: ActionSuggestion[] };
}

export const meetingApi = {
  create: (input: { title?: string; eventId?: string }) => request<{ noteId: string }>('/api/meetings', { method: 'POST', ...jsonBody(input) }),
  get: (noteId: string) => request<MeetingView>(`/api/meetings/${noteId}`),
  upload: (noteId: string, audio: Blob, filename: string, startedAt: string) => {
    const form = new FormData();
    form.append('file', audio, filename);
    form.append('started_at', startedAt);
    return request<{ nodeId: string }>(`/api/meetings/${noteId}/recording`, { method: 'POST', body: form });
  },
  addMarks: (noteId: string, marks: Array<Omit<Mark, 'utteranceId'>>) => request<{ stored: number }>(`/api/meetings/${noteId}/marks`, { method: 'POST', ...jsonBody({ marks }) }),
  deleteMarks: (noteId: string, ids: string[]) => request<{ deleted: number }>(`/api/meetings/${noteId}/marks`, { method: 'DELETE', ...jsonBody({ ids }) }),
  reviewAction: (id: string, review: { accept: true; title?: string; due?: string | null; assigneeId?: string | null } | { accept: false }) =>
    request<{ taskId?: string }>(`/api/action-items/${id}/review`, { method: 'POST', ...jsonBody(review) }),
  questions: () => request<SpeakerQuestionView[]>('/api/speaker-questions'),
  answer: (id: string, answer: { personId: string } | { newPerson: { name: string } } | { skip: true }) =>
    request<{ ok: true; personId?: string; autoResolved: string[] }>(`/api/speaker-questions/${id}`, { method: 'POST', ...jsonBody(answer) }),
};

/** The recorder format: webm/opus where supported (Chrome, Firefox), mp4/aac on iOS Safari. */
export function pickRecorderMime(isSupported: (mime: string) => boolean): string {
  return ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4;codecs=mp4a.40.2', 'audio/mp4', 'audio/ogg;codecs=opus'].find((m) => isSupported(m)) ?? '';
}

export function extensionFor(mime: string): string {
  return mime.startsWith('audio/mp4') ? 'm4a' : mime.startsWith('audio/ogg') ? 'ogg' : 'webm';
}

/** 75 → "1:15", 3725 → "1:02:05". */
export function fmtClock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${ss}` : `${m}:${ss}`;
}

/** Drops points closer than `minDist` page units to the last kept one (the last point always stays). */
export function simplifyStroke(points: InkPoint[], minDist = 1.5): InkPoint[] {
  if (points.length <= 2) return points;
  const out: InkPoint[] = [points[0]!];
  for (let i = 1; i < points.length - 1; i++) {
    const p = points[i]!;
    const last = out[out.length - 1]!;
    if (Math.hypot(p[0] - last[0], p[1] - last[1]) >= minDist) out.push(p);
  }
  out.push(points[points.length - 1]!);
  return out;
}

/** Whether a stroke passes within `radius` page units of (x, y) — eraser and click hit-test. */
export function strokeHit(points: InkPoint[], x: number, y: number, radius: number): boolean {
  for (let i = 0; i < points.length; i++) {
    const a = points[i]!;
    const b = points[i + 1] ?? a;
    const dx = b[0] - a[0];
    const dy = b[1] - a[1];
    const len2 = dx * dx + dy * dy;
    const k = len2 ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / len2)) : 0;
    if (Math.hypot(a[0] + k * dx - x, a[1] + k * dy - y) <= radius) return true;
  }
  return false;
}

/** The pen's line width for one pressure sample (mice report 0.5, or 0 between buttons). */
export function widthFor(base: number, pressure: number): number {
  return base * (0.45 + 1.1 * (pressure || 0.5));
}

/**
 * Collects marks and posts them in batches. A failed batch goes back in front of the queue and is
 * sent again with the next flush (marks carry client ids, so a repeat is harmless).
 */
export class MarkBatcher<M> {
  private queue: M[] = [];
  private sending = false;
  constructor(private readonly send: (batch: M[]) => Promise<unknown>, private readonly max = 200) {}
  add(mark: M): void {
    this.queue.push(mark);
  }
  get pending(): number {
    return this.queue.length;
  }
  async flush(): Promise<boolean> {
    if (this.sending || this.queue.length === 0) return true;
    this.sending = true;
    const batch = this.queue.splice(0, this.max);
    try {
      await this.send(batch);
      return true;
    } catch {
      this.queue.unshift(...batch);
      return false;
    } finally {
      this.sending = false;
    }
  }
}

/** "Sprecher 1", "Sprecher 2" … in order of first appearance, for labels nobody has named yet. */
export function speakerNumbers(utterances: Array<{ label: string | null }>): Map<string, number> {
  const out = new Map<string, number>();
  for (const u of utterances) if (u.label && !out.has(u.label)) out.set(u.label, out.size + 1);
  return out;
}

/** Media fragment URL that plays only the snippet (the server answers Range requests). */
export function snippetUrl(recordingId: string, start: number, end: number): string {
  return `/api/nodes/${recordingId}/file#t=${start.toFixed(1)},${end.toFixed(1)}`;
}
