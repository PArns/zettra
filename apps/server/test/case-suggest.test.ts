import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ingest } from '../src/services/ingest.js';
import { setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('casesuggest'));
});
afterAll(async () => {
  await close?.();
});

async function add(lines: string[], name: string) {
  const r = await ingest(ctx, actor, { bytes: new TextEncoder().encode(lines.join('\n')), filename: name, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}
const api = () => createApi(ctx, actor);
const get = async <T>(path: string) => (await (await api().request(path)).json()) as T;

describe('case suggestions', () => {
  const letters: string[] = [];

  it('recognises a group without a shared number: same company, same topic, close in time', async () => {
    letters.push(await add(['Allianz Versicherungs-AG', 'Köln, 02.10.2026', 'Schadenmeldung Wasserschaden in der Wohnung', 'Versicherung Hausrat'], 'schaden1.txt'));
    letters.push(await add(['Allianz Versicherungs-AG', 'Köln, 20.10.2026', 'Rückfrage zum Wasserschaden, bitte Fotos senden', 'Versicherung Hausrat'], 'schaden2.txt'));
    letters.push(await add(['Allianz Versicherungs-AG', 'Köln, 15.11.2026', 'Regulierung Wasserschaden', 'Versicherung Hausrat'], 'schaden3.txt'));
    const candidates = await get<Array<{ key: string; title: string; nodeIds: string[] }>>('/api/cases/candidates');
    const c = candidates.find((x) => /Allianz/.test(x.title))!;
    expect(c.title).toMatch(/Allianz Versicherungs-AG · Versicherung/);
    expect([...c.nodeIds].sort()).toEqual([...letters].sort());

    // Accepting = creating the case with these entries (user-owned).
    const created = await api().request('/api/cases', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ title: 'Wasserschaden', nodeIds: c.nodeIds }) });
    expect(created.status).toBe(201);
    expect((await get<Array<{ title: string }>>('/api/cases/candidates')).some((x) => /Allianz/.test(x.title))).toBe(false);
  });

  it('a dismissed candidate is not offered again', async () => {
    await add(['Stadtwerke Musterstadt GmbH', 'Musterstadt, 01.09.2026', 'Abschlag Strom', 'Wohnen Strom'], 's1.txt');
    await add(['Stadtwerke Musterstadt GmbH', 'Musterstadt, 01.10.2026', 'Abschlag Strom angepasst', 'Wohnen Strom'], 's2.txt');
    await add(['Stadtwerke Musterstadt GmbH', 'Musterstadt, 01.11.2026', 'Zählerstand Strom bitte melden', 'Wohnen Strom'], 's3.txt');
    const c = (await get<Array<{ key: string; title: string }>>('/api/cases/candidates')).find((x) => /Stadtwerke/.test(x.title))!;
    expect((await api().request(`/api/cases/candidates/${c.key}/dismiss`, { method: 'POST' })).status).toBe(200);
    expect((await get<Array<{ title: string }>>('/api/cases/candidates')).some((x) => /Stadtwerke/.test(x.title))).toBe(false);
  });

  it('while creating a case, entries matching its name are suggested', async () => {
    const s = await get<Array<{ id: string; title: string; inCase: { title: string } | null }>>('/api/cases/suggest?title=Wasserschaden');
    expect(s.map((x) => x.id)).toEqual(expect.arrayContaining(letters));
    expect(s.find((x) => x.id === letters[0])!.inCase?.title).toBe('Wasserschaden');
  });

  it('inside a case, entries sharing the company and topic in its time window are suggested with reasons', async () => {
    const late = await add(['Allianz Versicherungs-AG', 'Köln, 30.11.2026', 'Abschlussschreiben Wasserschaden Hausrat', 'Versicherung'], 'schaden4.txt');
    const unrelated = await add(['Allianz Versicherungs-AG', 'Köln, 01.01.2020', 'Beitragsrechnung KFZ'], 'kfz-alt.txt');
    const cases = await get<Array<{ id: string; title: string }>>('/api/cases?status=open');
    const id = cases.find((x) => x.title === 'Wasserschaden')!.id;
    const s = await get<Array<{ id: string; reasons: string[]; score: number }>>(`/api/cases/${id}/suggestions`);
    const hit = s.find((x) => x.id === late)!;
    expect(hit.reasons.join(' ')).toMatch(/Allianz/);
    const lone = s.find((x) => x.id === unrelated);
    expect(!lone || lone.score < hit.score).toBe(true);
  });
});
