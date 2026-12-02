import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { withTenant, asSystem } from '../src/db/db.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { search } from '../src/services/search.js';
import { setupTestApp } from './helpers.js';

/**
 * Meetings end to end with a fake ASR (OpenAI-compatible verbose_json) and a fake diarizer
 * (POST /diarize). Each fake recording carries a marker in its bytes that selects the script.
 */
const unit = (v: number[]) => {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0));
  return v.map((x) => x / n);
};
const VOICE = {
  anna: unit([1, 0, 0, 0]),
  annaAgain: unit([0.96, 0.2, 0.05, 0]), // same person, another day: cosine ≈ 0.98
  bob: unit([0, 1, 0, 0]),
  unsure: unit([0.7, 0, 0, 0.71]), // like Anna, but not enough: cosine ≈ 0.70 → ask
};
type Script = { asr: Array<{ start: number; end: number; text: string }>; diar: Array<{ start: number; end: number; speaker: string }>; embeddings: Record<string, number[]> };
const SCRIPTS: Record<string, Script> = {
  MEET1: {
    asr: [
      { start: 0, end: 5, text: 'Hallo zusammen, das Budget für das Projekt steht.' },
      { start: 5, end: 12, text: 'Gut, dann machen wir den Wartungsvertrag fertig.' },
      { start: 12, end: 20, text: 'Ich schicke das Angebot morgen.' },
    ],
    diar: [
      { start: 0, end: 5.2, speaker: 'SPEAKER_00' },
      { start: 5.2, end: 12, speaker: 'SPEAKER_01' },
      { start: 12, end: 20, speaker: 'SPEAKER_00' },
    ],
    embeddings: { SPEAKER_00: VOICE.anna, SPEAKER_01: VOICE.bob },
  },
  MEET2: {
    asr: [
      { start: 0, end: 6, text: 'Die Rechnung ist bezahlt.' },
      { start: 6, end: 10, text: 'Wer kümmert sich um die Kündigung?' },
    ],
    diar: [
      { start: 0, end: 6, speaker: 'SPEAKER_00' },
      { start: 6, end: 10, speaker: 'SPEAKER_01' },
    ],
    embeddings: { SPEAKER_00: VOICE.annaAgain, SPEAKER_01: VOICE.unsure },
  },
  MEET3: {
    asr: [{ start: 0, end: 8, text: 'Ich übernehme die Steuererklärung.' }],
    diar: [{ start: 0, end: 8, speaker: 'SPEAKER_00' }],
    embeddings: { SPEAKER_00: VOICE.bob },
  },
  MEET4: {
    asr: [{ start: 0, end: 4, text: 'Ohne Sprechererkennung.' }],
    diar: [{ start: 0, end: 4, speaker: 'SPEAKER_00' }],
    embeddings: { SPEAKER_00: VOICE.anna },
  },
};
const scriptOf = (body: Buffer) => SCRIPTS[Object.keys(SCRIPTS).find((k) => body.includes(k)) ?? ''];

let models: Server;
const calls = { asr: 0, diarize: 0 };
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;

/** A minimal valid WAV whose data carries the script marker. */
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

const jsonReq = (method: string, body?: unknown) => ({ method, headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });

async function newMeeting(title: string): Promise<string> {
  const r = await api.request('/api/meetings', jsonReq('POST', { title }));
  expect(r.status).toBe(201);
  return ((await r.json()) as { noteId: string }).noteId;
}

async function record(noteId: string, marker: string): Promise<string> {
  const form = new FormData();
  form.append('file', new Blob([Buffer.from(wav(marker))], { type: 'audio/wav' }), `${marker}.wav`);
  form.append('started_at', '2026-12-01T10:00:00+01:00');
  const r = await api.request(`/api/meetings/${noteId}/recording`, { method: 'POST', body: form });
  expect(r.status).toBe(201);
  const { nodeId } = (await r.json()) as { nodeId: string };
  await runPipeline(ctx, actor.tenantId, nodeId);
  return nodeId;
}

type Meeting = {
  recording: { id: string; status: string; startedAt: string } | null;
  utterances: Array<{ id: string; text: string; label: string | null; personId: string | null; personName: string | null; review: string; origin: string }>;
  marks: Array<{ id: string; kind: string; t: number; utteranceId: string | null }>;
  questions: Array<{ id: string; label: string; snippet: { start: number; end: number }; candidates: Array<{ personId: string; name: string; score: number }> }>;
};
const meeting = async (noteId: string) => (await (await api.request(`/api/meetings/${noteId}`)).json()) as Meeting;

beforeAll(async () => {
  models = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (d) => chunks.push(d));
    req.on('end', () => {
      const s = scriptOf(Buffer.concat(chunks));
      res.setHeader('content-type', 'application/json');
      if (!s) return res.writeHead(400).end('{}');
      if (req.url === '/v1/audio/transcriptions') {
        calls.asr++;
        return res.end(JSON.stringify({ text: s.asr.map((x) => x.text).join(' '), language: 'de', segments: s.asr }));
      }
      if (req.url === '/diarize') {
        calls.diarize++;
        return res.end(JSON.stringify({ segments: s.diar, embeddings: s.embeddings }));
      }
      res.writeHead(404).end('{}');
    });
  });
  await new Promise<void>((r) => models.listen(0, '127.0.0.1', () => r()));
  const base = `http://127.0.0.1:${(models.address() as AddressInfo).port}`;
  ({ ctx, actor, close } = await setupTestApp('meetings', { ASR_URL: `${base}/v1`, DIARIZE_URL: base }));
  api = createApi(ctx, actor);
});
afterAll(async () => {
  await close?.();
  models?.close();
});

describe('meetings: speakers, questions, voiceprints', () => {
  let note1: string;
  let rec1: string;
  let anna: string;
  let bob: string;

  it('an unknown voice becomes a question; the answer creates a person and trains a voiceprint', async () => {
    note1 = await newMeeting('Projekt Kickoff');
    rec1 = await record(note1, 'MEET1');
    let m = await meeting(note1);
    expect(m.recording).toMatchObject({ id: rec1, status: 'ready', startedAt: '2026-12-01T10:00:00+01:00' });
    expect(m.utterances.map((u) => u.label)).toEqual(['SPEAKER_00', 'SPEAKER_01', 'SPEAKER_00']);
    expect(m.utterances.every((u) => u.personId === null)).toBe(true);
    expect(m.questions.map((q) => q.label).sort()).toEqual(['SPEAKER_00', 'SPEAKER_01']);
    const qAnna = m.questions.find((q) => q.label === 'SPEAKER_00')!;
    expect(qAnna.snippet).toEqual({ start: 12, end: 20 }); // the longest stretch
    expect(qAnna.candidates).toEqual([]);

    const list = (await (await api.request('/api/speaker-questions')).json()) as Array<{ recordingId: string; note: { id: string } }>;
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ recordingId: rec1, note: { id: note1 } });

    const r = await api.request(`/api/speaker-questions/${qAnna.id}`, jsonReq('POST', { newPerson: { name: 'Anna Berger' } }));
    expect(r.status).toBe(200);
    anna = ((await r.json()) as { personId: string }).personId;

    m = await meeting(note1);
    const annas = m.utterances.filter((u) => u.label === 'SPEAKER_00');
    expect(annas.every((u) => u.personId === anna && u.personName === 'Anna Berger' && u.review === 'confirmed')).toBe(true);
    expect(m.questions.map((q) => q.label)).toEqual(['SPEAKER_01']); // Bob's voice is not Anna's

    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      const vp = await tx.selectFrom('voiceprint').selectAll().where('person_id', '=', anna).executeTakeFirstOrThrow();
      expect(vp.seconds).toBeCloseTo(13, 0);
      expect(vp.embedding[0]).toBeCloseTo(1, 3);
      const edge = await tx.selectFrom('edge').select(['review', 'origin']).where('src', '=', note1).where('dst', '=', anna).where('kind', '=', 'participant').executeTakeFirstOrThrow();
      expect(edge).toEqual({ review: 'confirmed', origin: 'user' });
    });
  });

  it('the same voice in a second recording is recognised (unreviewed); an unsure voice is asked with candidates; skip', async () => {
    const note2 = await newMeeting('Jour fixe');
    await record(note2, 'MEET2');
    const m = await meeting(note2);
    const first = m.utterances[0]!;
    expect(first).toMatchObject({ personId: anna, personName: 'Anna Berger', review: 'unreviewed', origin: 'model' });
    expect(m.questions).toHaveLength(1);
    const q = m.questions[0]!;
    expect(q.label).toBe('SPEAKER_01');
    expect(q.candidates.map((c) => c.name)).toEqual(['Anna Berger']);
    expect(q.candidates[0]!.score).toBeGreaterThan(0.5);
    expect(q.candidates[0]!.score).toBeLessThan(0.75);
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      const edge = await tx.selectFrom('edge').select(['review', 'origin']).where('src', '=', note2).where('dst', '=', anna).where('kind', '=', 'participant').executeTakeFirstOrThrow();
      expect(edge).toEqual({ review: 'unreviewed', origin: 'model' });
      // A machine match never trains the voiceprint (invariant 14).
      expect((await tx.selectFrom('voiceprint').select('samples').where('person_id', '=', anna).executeTakeFirstOrThrow()).samples).toBe(1);
    });

    expect((await api.request(`/api/speaker-questions/${q.id}`, jsonReq('POST', { skip: true }))).status).toBe(200);
    expect((await meeting(note2)).questions).toHaveLength(0);
    expect((await api.request(`/api/speaker-questions/${q.id}`, jsonReq('POST', { skip: true }))).status).toBe(404);
  });

  it('answering one question resolves other open questions of the same voice', async () => {
    const note3 = await newMeeting('Steuer');
    await record(note3, 'MEET3');
    expect((await meeting(note3)).questions).toHaveLength(1); // Bob is still unknown

    const qBob = (await meeting(note1)).questions.find((q) => q.label === 'SPEAKER_01')!;
    const r = (await (await api.request(`/api/speaker-questions/${qBob.id}`, jsonReq('POST', { newPerson: { name: 'Bob Klein' } }))).json()) as { personId: string; autoResolved: string[] };
    bob = r.personId;
    expect(r.autoResolved).toHaveLength(1);
    const m3 = await meeting(note3);
    expect(m3.questions).toHaveLength(0);
    expect(m3.utterances[0]).toMatchObject({ personId: bob, review: 'unreviewed' });
  });

  it('marks align with what was said; Range requests serve audio snippets', async () => {
    const r = await api.request(
      `/api/meetings/${note1}/marks`,
      jsonReq('POST', {
        marks: [
          { kind: 'stroke', t: 6, payload: { points: [[10, 10, 0.5, 0], [20, 15, 0.6, 16]], color: '#1f2937', width: 2 } },
          { kind: 'text', t: 25, payload: { text: 'Angebot bis Freitag' } },
          { kind: 'text', t: 300, payload: { text: 'Später notiert' } },
        ],
      }),
    );
    expect(r.status).toBe(201);
    const m = await meeting(note1);
    expect(m.marks.map((x) => x.utteranceId)).toEqual([m.utterances[1]!.id, m.utterances[2]!.id, null]);
    expect((await api.request(`/api/meetings/${note1}/marks`, jsonReq('POST', { marks: [{ kind: 'stroke', t: 1, payload: { points: [], color: 'red', width: 2 } }] }))).status).toBe(400);
    const extra = (await (await api.request(`/api/meetings/${note1}/marks`, jsonReq('POST', { marks: [{ id: '0190f0f0-0000-7000-8000-000000000001', kind: 'stroke', t: 2, payload: { points: [[1, 1, 0.5, 0]], color: '#000', width: 1 } }] }))).json()) as { stored: number };
    expect(extra.stored).toBe(1);
    expect(await (await api.request(`/api/meetings/${note1}/marks`, jsonReq('DELETE', { ids: ['0190f0f0-0000-7000-8000-000000000001'] }))).json()).toEqual({ deleted: 1 });

    const whole = await api.request(`/api/nodes/${rec1}/file`);
    const size = (await whole.arrayBuffer()).byteLength;
    expect(whole.headers.get('accept-ranges')).toBe('bytes');
    const part = await api.request(`/api/nodes/${rec1}/file`, { headers: { range: 'bytes=0-3' } });
    expect(part.status).toBe(206);
    expect(part.headers.get('content-range')).toBe(`bytes 0-3/${size}`);
    expect(Buffer.from(await part.arrayBuffer()).toString()).toBe('RIFF');
    const tail = await api.request(`/api/nodes/${rec1}/file`, { headers: { range: 'bytes=-4' } });
    expect(tail.headers.get('content-range')).toBe(`bytes ${size - 4}-${size - 1}/${size}`);
    expect((await api.request(`/api/nodes/${rec1}/file`, { headers: { range: `bytes=${size}-` } })).status).toBe(416);
  });

  it('re-runs are idempotent and never overwrite a user correction; transcripts are searchable by speaker', async () => {
    const before = await meeting(note1);
    const target = before.utterances[1]!; // Bob's line → the user says it was Anna
    expect((await api.request(`/api/utterances/${target.id}`, jsonReq('PATCH', { personId: anna }))).status).toBe(200);
    const asrCalls = calls.asr;
    const diarCalls = calls.diarize;
    await runPipeline(ctx, actor.tenantId, rec1);
    await runPipeline(ctx, actor.tenantId, rec1, true); // forced: models run again, decisions stay
    expect(calls.asr).toBe(asrCalls + 1);
    expect(calls.diarize).toBe(diarCalls + 1);
    const after = await meeting(note1);
    expect(after.utterances.map((u) => u.id)).toEqual(before.utterances.map((u) => u.id));
    expect(after.utterances[1]).toMatchObject({ personId: anna, origin: 'user', review: 'confirmed' });
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      expect((await tx.selectFrom('speaker_question').select('id').where('recording_id', '=', rec1).execute()).length).toBe(2);
    });

    const hits = await search(ctx, actor, { q: 'Anna Wartungsvertrag' });
    expect(hits.hits[0]?.node.id).toBe(rec1);
    expect(hits.hits[0]?.snippet).toMatch(/Anna/);
    // Typed meeting notes are searchable too (the marks enqueue the note's pipeline).
    await runPipeline(ctx, actor.tenantId, note1);
    expect((await search(ctx, actor, { q: 'Angebot Freitag' })).hits.some((h) => h.node.id === note1)).toBe(true);
  });

  it('lists what a person said across meetings', async () => {
    const r = (await (await api.request(`/api/people/${anna}/statements`)).json()) as Array<{ text: string; note: { id: string; title: string } }>;
    expect(r.map((s) => s.text).sort()).toEqual(
      ['Die Rechnung ist bezahlt.', 'Gut, dann machen wir den Wartungsvertrag fertig.', 'Hallo zusammen, das Budget für das Projekt steht.', 'Ich schicke das Angebot morgen.'].sort(),
    );
    expect(r.find((s) => s.text.startsWith('Hallo'))!.note.title).toBe('Projekt Kickoff');
  });

  it('isolates utterances and voiceprints between tenants', async () => {
    const other = await createTenant(ctx.db, 'Andere');
    await withTenant(ctx.db, asSystem(other.tenantId), async (tx) => {
      expect(await tx.selectFrom('utterance').select('id').execute()).toEqual([]);
      expect(await tx.selectFrom('voiceprint').select('person_id').execute()).toEqual([]);
      expect(await tx.selectFrom('speaker_question').select('id').execute()).toEqual([]);
      expect(await tx.selectFrom('note_mark').select('id').execute()).toEqual([]);
    });
    await expect(
      withTenant(ctx.db, asSystem(other.tenantId), (tx) => tx.insertInto('voiceprint').values({ person_id: anna, tenant_id: actor.tenantId, embedding: [1, 0] }).execute()),
    ).rejects.toThrow();
    const otherApi = createApi(ctx, other);
    expect((await otherApi.request(`/api/meetings/${note1}`)).status).toBe(404);
    expect(await (await otherApi.request(`/api/people/${anna}/statements`)).json()).toEqual([]);
  });

  it('privacy: voiceprints can be deleted; switching recognition off forgets all voices and stops diarization', async () => {
    expect(await (await api.request(`/api/people/${bob}/voiceprint`, { method: 'DELETE' })).json()).toEqual({ deleted: true });
    expect((await api.request(`/api/nodes/${anna}`, { method: 'DELETE' })).status).toBe(200);
    let s = (await (await api.request('/api/settings/meetings')).json()) as { speakerRecognition: boolean; voiceprints: number };
    expect(s).toMatchObject({ speakerRecognition: true, voiceprints: 0 });

    s = (await (await api.request('/api/settings/meetings', jsonReq('PUT', { speakerRecognition: false }))).json()) as typeof s;
    expect(s.speakerRecognition).toBe(false);
    const diarCalls = calls.diarize;
    const note4 = await newMeeting('Ohne Stimmen');
    await record(note4, 'MEET4');
    const m = await meeting(note4);
    expect(calls.diarize).toBe(diarCalls);
    expect(m.utterances).toMatchObject([{ text: 'Ohne Sprechererkennung.', label: null, personId: null }]);
    expect(m.questions).toEqual([]);
    await withTenant(ctx.db, asSystem(actor.tenantId), async (tx) => {
      const leftover = await tx.selectFrom('extraction').select('output').where('step', '=', 'diarize').execute();
      expect(leftover.every((x) => !('embeddings' in x.output))).toBe(true);
    });
  });
});
