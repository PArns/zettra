import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { localDay, parseDuePhrase } from '@zettra/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { json, newId, withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { setupTestApp } from './helpers.js';

/**
 * Meeting action items end to end: typed to-dos → tasks; the recording's transcript → suggestions
 * from a stubbed LLM (or the heuristic when it fails); accept / reject; idempotent re-runs.
 */
type Seg = { start: number; end: number; text: string };
const SCRIPTS: Record<string, { asr: Seg[]; speakers: string[] }> = {
  ACT1: {
    asr: [
      { start: 0, end: 5, text: 'Hallo zusammen, das Budget steht.' },
      { start: 5, end: 11, text: 'Ich schicke das Angebot bis Freitag.' },
      { start: 11, end: 18, text: 'Bob, kannst du den Vertrag nächste Woche prüfen?' },
    ],
    speakers: ['SPEAKER_00', 'SPEAKER_00', 'SPEAKER_01'],
  },
  // The LLM fails on this one → heuristic fallback.
  ACT2: {
    asr: [{ start: 0, end: 6, text: "I'll update the slides tomorrow." }],
    speakers: ['SPEAKER_00'],
  },
};
const LLM_ITEMS = {
  items: [
    { line: 1, title: 'Angebot schicken', assignee: null, assigneeIsSpeaker: true, due: 'bis Freitag', confidence: 0.9 },
    { line: 2, title: 'Vertrag prüfen', assignee: 'Bob', assigneeIsSpeaker: false, due: 'nächste Woche', confidence: 0.8 },
  ],
};

let models: Server;
const calls = { llm: 0 };
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;

const jsonReq = (method: string, body?: unknown) => ({ method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });

function wav(marker: string): Uint8Array {
  const data = Buffer.from(`${marker}-${'x'.repeat(200)}`);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0);
  h.writeUInt32LE(36 + data.length, 4);
  h.write('WAVE', 8);
  h.write('fmt ', 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20);
  h.writeUInt16LE(1, 22);
  h.writeUInt32LE(16000, 24);
  h.writeUInt32LE(32000, 28);
  h.writeUInt16LE(2, 32);
  h.writeUInt16LE(16, 34);
  h.write('data', 36);
  h.writeUInt32LE(data.length, 40);
  return new Uint8Array(Buffer.concat([h, data]));
}

async function newMeeting(title: string): Promise<string> {
  const r = await api.request('/api/meetings', jsonReq('POST', { title }));
  expect(r.status).toBe(201);
  return ((await r.json()) as { noteId: string }).noteId;
}

async function record(noteId: string, marker: string): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([Buffer.from(wav(marker))], { type: 'audio/wav' }), `${marker}.wav`);
  form.append('started_at', '2026-12-01T10:00:00+01:00'); // a Tuesday
  const r = await api.request(`/api/meetings/${noteId}/recording`, { method: 'POST', body: form });
  expect(r.status).toBe(201);
  const { nodeId } = (await r.json()) as { nodeId: string };
  await runPipeline(ctx, actor.tenantId, nodeId);
  return nodeId;
}

type Actions = {
  tasks: Array<{ id: string; title: string; due: string | null; done: boolean; assigneeId: string | null; assigneeName: string | null; fromRecording: boolean; utteranceId: string | null; at: number | null }>;
  suggestions: Array<{ id: string; title: string; due: string | null; duePhrase: string | null; at: number; utteranceId: string | null; origin: string; assigneeId: string | null; assigneeName: string | null }>;
};
type Meeting = { utterances: Array<{ id: string; text: string }>; questions: Array<{ id: string; label: string }>; actions: Actions };
const meeting = async (noteId: string) => (await (await api.request(`/api/meetings/${noteId}`)).json()) as Meeting;

async function person(name: string): Promise<string> {
  const id = newId();
  await withTenant(ctx.db, asSystem(actor.tenantId), (tx) =>
    tx.insertInto('node').values({ id, tenant_id: actor.tenantId, space_id: actor.spaceId, type: 'person', title: name, source: 'user', status: 'ready', props: json({}) }).execute(),
  );
  return id;
}

beforeAll(async () => {
  models = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      res.setHeader('content-type', 'application/json');
      if (req.url === '/v1/chat/completions') {
        const prompt = String((JSON.parse(body.toString()) as { messages: Array<{ content: string }> }).messages[0]!.content);
        // Only the action-item prompt is answered; enrichment falls back to its heuristics.
        if (!prompt.startsWith('You extract action items') || prompt.includes('slides')) return res.writeHead(500).end('{}');
        calls.llm++;
        return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(LLM_ITEMS) } }], usage: { prompt_tokens: 100, completion_tokens: 50 } }));
      }
      const key = Object.keys(SCRIPTS).find((k) => body.includes(k));
      const s = key ? SCRIPTS[key]! : undefined;
      if (!s) return res.writeHead(400).end('{}');
      if (req.url === '/v1/audio/transcriptions') return res.end(JSON.stringify({ text: s.asr.map((x) => x.text).join(' '), language: 'de', segments: s.asr }));
      if (req.url === '/diarize') {
        return res.end(
          JSON.stringify({
            segments: s.asr.map((x, i) => ({ start: x.start, end: x.end, speaker: s.speakers[i] })),
            embeddings: { SPEAKER_00: [1, 0, 0], SPEAKER_01: [0, 1, 0] },
          }),
        );
      }
      res.writeHead(404).end('{}');
    });
  });
  await new Promise<void>((r) => models.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(models.address() as AddressInfo).port}`;
  ({ ctx, actor, close } = await setupTestApp('meeting_actions', { ASR_URL: `${base}/v1`, DIARIZE_URL: base, LLM_URL: `${base}/v1` }));
  api = createApi(ctx, actor);
});
afterAll(async () => {
  await close?.();
  models?.close();
});

describe('meeting action items', () => {
  let note: string;
  let rec: string;
  let anna: string;
  let bob: string;

  it('typed to-dos become user tasks linked to the meeting, with due date and assignee', async () => {
    anna = await person('Anna Berger');
    bob = await person('Bob Stein');
    note = await newMeeting('Projekt Jour fixe');
    const r = await api.request(
      `/api/meetings/${note}/marks`,
      jsonReq('POST', {
        marks: [
          { kind: 'text', t: 3, payload: { text: 'Budget besprochen.\n[ ] Raum buchen' } },
          { kind: 'text', t: 40, payload: { text: 'TODO: @Anna Angebot schicken bis Freitag' } },
        ],
      }),
    );
    expect(r.status).toBe(201);
    const m = await meeting(note);
    const today = localDay(new Date(), 'Europe/Berlin');
    expect(m.actions.tasks).toEqual([
      expect.objectContaining({ title: 'Raum buchen', due: null, done: false, assigneeId: null, fromRecording: false, at: 3 }),
      expect.objectContaining({ title: '@Anna Angebot schicken bis Freitag', due: parseDuePhrase('Freitag', today), assigneeId: anna, assigneeName: 'Anna Berger', at: 40 }),
    ]);
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      const e = await tx.selectFrom('edge').select(['origin', 'review']).where('src', '=', m.actions.tasks[0]!.id).where('kind', '=', 'due_for').where('dst', '=', note).executeTakeFirstOrThrow();
      expect(e).toEqual({ origin: 'user', review: 'confirmed' });
    });
    // "Zu erledigen" shows them, linked back to the meeting.
    const open = (await (await api.request('/api/tasks')).json()) as Array<{ id: string; docId: string | null }>;
    expect(open.filter((x) => x.docId === note)).toHaveLength(2);

    // Done from the meeting page; an erased to-do leaves the list.
    expect((await api.request(`/api/tasks/${m.actions.tasks[0]!.id}`, jsonReq('PATCH', { done: true }))).status).toBe(200);
    const marks = (await (await api.request(`/api/meetings/${note}`)).json()) as { marks: Array<{ id: string; t: number }> };
    await api.request(`/api/meetings/${note}/marks`, jsonReq('DELETE', { ids: [marks.marks.find((x) => x.t === 40)!.id] }));
    const after = await meeting(note);
    expect(after.actions.tasks.map((x) => [x.title, x.done])).toEqual([['Raum buchen', true]]);
  });

  it('the recording suggests action items with provenance; due dates are resolved against the meeting date', async () => {
    rec = await record(note, 'ACT1');
    const m = await meeting(note);
    expect(calls.llm).toBe(1);
    const [offer, contract] = m.actions.suggestions;
    const u1 = m.utterances.find((u) => u.text.startsWith('Ich schicke'))!;
    expect(offer).toMatchObject({ title: 'Angebot schicken', due: '2026-12-04', duePhrase: 'Freitag', at: 5, utteranceId: u1.id, origin: 'model', assigneeId: null });
    expect(contract).toMatchObject({ title: 'Vertrag prüfen', due: '2026-12-07', assigneeId: bob, assigneeName: 'Bob Stein' });
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      const row = await tx.selectFrom('action_item').selectAll().where('id', '=', offer!.id).executeTakeFirstOrThrow();
      expect(row).toMatchObject({ review: 'unreviewed', origin: 'model', speaker: 'Sprecher 1', quote: 'Ich schicke das Angebot bis Freitag.' });
      const run = await tx.selectFrom('model_run').selectAll().where('id', '=', row.model_run_id!).executeTakeFirstOrThrow();
      expect(run).toMatchObject({ purpose: 'meeting_actions', prompt_version: 'meeting-actions-v1', ok: true });
      const ext = await tx.selectFrom('extraction').select(['step', 'node_id']).where('id', '=', row.extraction_id!).executeTakeFirstOrThrow();
      expect(ext).toEqual({ step: 'meeting_actions', node_id: rec });
    });
    // Suggestions are not tasks yet: "Zu erledigen" stays as it was.
    const open = (await (await api.request('/api/tasks')).json()) as Array<{ title: string }>;
    expect(open.map((x) => x.title)).not.toContain('Angebot schicken');

  });

  it('a re-run reuses the cached step and creates nothing twice', async () => {
    const before = await meeting(note);
    await runPipeline(ctx, actor.tenantId, rec);
    const after = await meeting(note);
    expect(calls.llm).toBe(1);
    expect(after.actions.suggestions.map((s) => s.id)).toEqual(before.actions.suggestions.map((s) => s.id));
  });

  it('accept creates a linked task at the utterance; reject is kept and never suggested again', async () => {
    // Once the speaker is known, the self-commitment has its assignee.
    const q = (await meeting(note)).questions.find((x) => x.label === 'SPEAKER_00')!;
    expect((await api.request(`/api/speaker-questions/${q.id}`, jsonReq('POST', { personId: anna }))).status).toBe(200);
    expect((await meeting(note)).actions.suggestions[0]).toMatchObject({ assigneeId: anna, assigneeName: 'Anna Berger' });
    const [offer, contract] = (await meeting(note)).actions.suggestions;
    const ok = await api.request(`/api/action-items/${offer!.id}/review`, jsonReq('POST', { accept: true, title: 'Angebot an Müller schicken' }));
    expect(ok.status).toBe(200);
    const { taskId } = (await ok.json()) as { taskId: string };
    expect((await api.request(`/api/action-items/${contract!.id}/review`, jsonReq('POST', { accept: false }))).status).toBe(200);
    expect((await api.request(`/api/action-items/${contract!.id}/review`, jsonReq('POST', { accept: false }))).status).toBe(404);

    // A forced re-run asks the model again: the same two items come back, neither is re-created.
    await runPipeline(ctx, actor.tenantId, rec, true);
    expect(calls.llm).toBe(2);
    const m = await meeting(note);
    expect(m.actions.suggestions).toEqual([]);
    const task = m.actions.tasks.find((x) => x.id === taskId)!;
    expect(task).toMatchObject({ title: 'Angebot an Müller schicken', due: '2026-12-04', assigneeId: anna, fromRecording: true, utteranceId: offer!.utteranceId, at: 5 });
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      const states = await tx.selectFrom('action_item').select(['title', 'review', 'task_id']).where('meeting_id', '=', note).orderBy('at').execute();
      expect(states).toEqual([
        { title: 'Angebot an Müller schicken', review: 'confirmed', task_id: taskId },
        { title: 'Vertrag prüfen', review: 'rejected', task_id: null },
      ]);
      const due = await tx.selectFrom('edge').select(['review', 'evidence']).where('src', '=', taskId).where('kind', '=', 'due_for').where('dst', '=', note).executeTakeFirstOrThrow();
      expect(due.review).toBe('confirmed');
      expect(due.evidence[0]).toMatchObject({ utteranceId: offer!.utteranceId, at: 5, quote: 'Ich schicke das Angebot bis Freitag.' });
      expect((await tx.selectFrom('feedback').select('verdict').where('target_type', '=', 'action_item').orderBy('created_at').execute()).map((f) => f.verdict)).toEqual(['corrected', 'wrong']);
    });
    const open = (await (await api.request('/api/tasks')).json()) as Array<{ id: string; docId: string | null; due: string | null }>;
    expect(open.find((x) => x.id === taskId)).toMatchObject({ docId: note, due: '2026-12-04' });
  });

  it('without a working model the heuristic suggests commitments (unreviewed)', async () => {
    const n2 = await newMeeting('Review');
    await record(n2, 'ACT2');
    const m = await meeting(n2);
    expect(m.actions.suggestions).toEqual([
      expect.objectContaining({ title: "I'll update the slides tomorrow.", due: '2026-12-02', origin: 'heuristic' }),
    ]);
  });

  it('the Prüfen queue lists open suggestions and counts them in the badge', async () => {
    const n3 = await newMeeting('Planung');
    await record(n3, 'ACT1B');
    const q = (await (await api.request('/api/review')).json()) as { actions: Array<{ id: string; title: string; meetingId: string; meetingTitle: string }>; counts: { actions: number } };
    const mine = q.actions.filter((a) => a.meetingId === n3);
    expect(mine.map((a) => a.title).sort()).toEqual(['Angebot schicken', 'Vertrag prüfen']);
    expect(mine[0]!.meetingTitle).toBe('Planung');
    expect(q.counts.actions).toBe(q.actions.length);
    const dash = (await (await api.request('/api/dashboard')).json()) as { reviewPending: number };
    expect(dash.reviewPending).toBeGreaterThanOrEqual(q.counts.actions);

    // Accepting there with another assignee: typed column + confirmed assigned_to edge.
    const offer = mine.find((a) => a.title === 'Angebot schicken')!;
    const r = await api.request(`/api/action-items/${offer.id}/review`, jsonReq('POST', { accept: true, assigneeId: bob }));
    const { taskId } = (await r.json()) as { taskId: string };
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      expect((await tx.selectFrom('action_item').select('assignee_id').where('id', '=', offer.id).executeTakeFirstOrThrow()).assignee_id).toBe(bob);
      const e = await tx.selectFrom('edge').select(['dst', 'review']).where('src', '=', taskId).where('kind', '=', 'assigned_to').execute();
      expect(e).toEqual([{ dst: bob, review: 'confirmed' }]);
    });
    const after = (await (await api.request('/api/review')).json()) as { counts: { actions: number } };
    expect(after.counts.actions).toBe(q.counts.actions - 1);

    // A deleted meeting takes its open to-dos and its suggestions along; undo brings them back.
    const marks = await api.request(`/api/meetings/${n3}/marks`, jsonReq('POST', { marks: [{ kind: 'text', t: 1, payload: { text: '[ ] Agenda schreiben' } }] }));
    expect(marks.status).toBe(201);
    const handMade = ((await (await api.request('/api/tasks', jsonReq('POST', { title: 'Eigene Aufgabe', forNode: n3 }))).json()) as { id: string }).id;
    const openIds = async () => ((await (await api.request('/api/tasks')).json()) as Array<{ id: string; docId: string | null; title: string }>).filter((t) => t.docId === n3 || t.id === handMade).map((t) => t.title).sort();
    expect(await openIds()).toEqual(['Agenda schreiben', 'Angebot schicken', 'Eigene Aufgabe']);
    expect((await api.request(`/api/nodes/${n3}`, { method: 'DELETE' })).status).toBe(200);
    const tasks = ((await (await api.request('/api/tasks')).json()) as Array<{ id: string; title: string }>);
    expect(tasks.map((t) => t.title)).not.toContain('Agenda schreiben');
    expect(tasks.map((t) => t.title)).not.toContain('Angebot schicken');
    expect(tasks.map((t) => t.id)).toContain(handMade); // created by hand elsewhere: stays
    expect(((await (await api.request('/api/review')).json()) as { counts: { actions: number } }).counts.actions).toBe(after.counts.actions - 1);
    expect((await api.request(`/api/nodes/${n3}/restore`, { method: 'POST' })).status).toBe(200);
    expect(await openIds()).toEqual(['Agenda schreiben', 'Angebot schicken', 'Eigene Aufgabe']);
  });

  it('a meeting to-do finished on the dashboard ticks its line in the notes (and back)', async () => {
    const n = await newMeeting('Rückblick');
    await api.request(`/api/meetings/${n}/marks`, jsonReq('POST', { marks: [{ kind: 'text', t: 5, payload: { text: 'Notizen\n- [ ] Folien teilen\n- [ ] Raum buchen' } }] }));
    const task = (await meeting(n)).actions.tasks.find((x) => x.title === 'Folien teilen')!;
    const text = async () => ((await (await api.request(`/api/meetings/${n}`)).json()) as { marks: Array<{ payload: { text: string } }> }).marks[0]!.payload.text;
    expect((await api.request(`/api/tasks/${task.id}`, jsonReq('PATCH', { done: true }))).status).toBe(200);
    expect(await text()).toBe('Notizen\n- [x] Folien teilen\n- [ ] Raum buchen');
    expect((await meeting(n)).actions.tasks.map((x) => [x.title, x.done])).toEqual([['Folien teilen', true], ['Raum buchen', false]]);
    expect((await api.request(`/api/tasks/${task.id}`, jsonReq('PATCH', { done: false }))).status).toBe(200);
    expect(await text()).toBe('Notizen\n- [ ] Folien teilen\n- [ ] Raum buchen');
  });

  it("a deleted meeting's review items leave Prüfen and the badge, also those of parts it keeps; undo brings them back", async () => {
    const n = await newMeeting('Abschluss');
    await api.request(`/api/meetings/${n}/marks`, jsonReq('POST', { marks: [{ kind: 'text', t: 2, payload: { text: '[x] @Anna Protokoll verschicken' } }] }));
    const rec = await record(n, 'ACT1C');
    const done = (await meeting(n)).actions.tasks.find((x) => x.title.includes('Protokoll'))!;
    expect(done.done).toBe(true); // a done to-do stays when its meeting is deleted
    type Q = { edges: Array<{ src_id: string }>; actions: Array<{ meetingId: string }>; counts: { edges: number; fields: number; actions: number } };
    const queue = async () => (await (await api.request('/api/review?limit=200')).json()) as Q;
    const badge = async () => ((await (await api.request('/api/dashboard')).json()) as { reviewPending: number }).reviewPending;
    const total = (q: Q) => q.counts.edges + q.counts.fields + q.counts.actions;
    let q = await queue();
    expect(q.edges.some((e) => e.src_id === done.id)).toBe(true); // "@Anna" is the machine's reading
    expect(q.actions.some((a) => a.meetingId === n)).toBe(true);
    const before = total(q);
    expect(await badge()).toBe(before);

    expect((await api.request(`/api/nodes/${n}`, { method: 'DELETE' })).status).toBe(200);
    q = await queue();
    expect(q.edges.some((e) => e.src_id === done.id)).toBe(false);
    expect(q.actions.some((a) => a.meetingId === n)).toBe(false);
    expect(total(q)).toBeLessThan(before);
    expect(await badge()).toBe(total(q));
    // The recording went to the trash with its meeting.
    expect((await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.selectFrom('node').select('deleted_at').where('id', '=', rec).executeTakeFirstOrThrow())).deleted_at).not.toBeNull();

    expect((await api.request(`/api/nodes/${n}/restore`, { method: 'POST' })).status).toBe(200);
    expect(total(await queue())).toBe(before);
  });

  it('dates count in the local zone: a meeting at 00:30 in Berlin is that day', async () => {
    const n4 = await newMeeting('Nachtschicht');
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ occurred_at: new Date('2026-12-03T23:30:00Z') }).where('id', '=', n4).execute());
    await api.request(`/api/meetings/${n4}/marks`, jsonReq('POST', { marks: [{ kind: 'text', t: 1, payload: { text: 'TODO: Bericht bis morgen' } }] }));
    expect((await meeting(n4)).actions.tasks[0]).toMatchObject({ title: 'Bericht bis morgen', due: '2026-12-05' }); // Fri 4 Dec in Berlin → Sat
    await ctx.db.updateTable('tenant').set({ timezone: 'America/New_York' }).where('id', '=', actor.tenantId).execute();
    await api.request(`/api/meetings/${n4}/marks`, jsonReq('POST', { marks: [{ kind: 'text', t: 2, payload: { text: 'TODO: Folien bis morgen' } }] }));
    expect((await meeting(n4)).actions.tasks[1]).toMatchObject({ title: 'Folien bis morgen', due: '2026-12-04' }); // still Thu 3 Dec in New York
    await ctx.db.updateTable('tenant').set({ timezone: 'Europe/Berlin' }).where('id', '=', actor.tenantId).execute();
  });

  it('a to-do in an ordinary note gets its due date from the phrase', async () => {
    const todo = (text: string) => ({ type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: false }, content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] }] });
    const r = await api.request('/api/notes', jsonReq('POST', { title: 'Umzug', doc: { type: 'doc', content: [todo('Zähler ablesen bis Freitag'), todo('Kartons kaufen')] } }));
    const { nodeId: id } = (await r.json()) as { nodeId: string };
    const open = ((await (await api.request('/api/tasks')).json()) as Array<{ title: string; docId: string | null; due: string | null }>).filter((t) => t.docId === id);
    const today = localDay(new Date(), 'Europe/Berlin');
    expect(open.map((t) => [t.title, t.due])).toEqual([
      ['Zähler ablesen bis Freitag', parseDuePhrase('Freitag', today)],
      ['Kartons kaufen', null],
    ]);
    // Counted from the note's date in the local zone: 00:30 on Fri 4 Dec in Berlin → "morgen" is Sat.
    await withTenant(ctx.db, asSystem(actor.tenantId), (tx) => tx.updateTable('node').set({ occurred_at: new Date('2026-12-03T23:30:00Z') }).where('id', '=', id).execute());
    const put = await api.request(`/api/nodes/${id}/page`, jsonReq('PUT', { baseVersion: 1, doc: { type: 'doc', content: [todo('Zähler ablesen bis Freitag'), todo('Kartons kaufen'), todo('Bericht bis morgen')] } }));
    expect(put.status).toBe(200);
    const later = ((await (await api.request('/api/tasks')).json()) as Array<{ title: string; docId: string | null; due: string | null }>).filter((t) => t.docId === id);
    expect(later.find((t) => t.title === 'Bericht bis morgen')?.due).toBe('2026-12-05');
  });
});
