import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ingest } from '../src/services/ingest.js';
import { makePdf, setupTestApp } from './helpers.js';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('thumbs'));
});
afterAll(async () => {
  await close?.();
});

async function drop(bytes: Uint8Array, filename: string) {
  const r = await ingest(ctx, actor, { bytes, filename, source: 'upload' });
  await runPipeline(ctx, actor.tenantId, r.nodeId);
  return r.nodeId;
}

describe('previews and result metadata', () => {
  it('renders the first PDF page and scaled images as webp; never for quarantined files', async () => {
    const api = createApi(ctx, actor);
    const pdfId = await drop(makePdf(['Stadtwerke Musterstadt GmbH', 'Rechnung Nr. 77', 'Gesamtbetrag 84,00 €', 'Bitte zu zahlen bis 20.12.2026']), 'strom.pdf');
    const res = await api.request(`/api/nodes/${pdfId}/thumb`);
    expect([res.status, res.headers.get('content-type')]).toEqual([200, 'image/webp']);
    const meta = await sharp(Buffer.from(await res.arrayBuffer())).metadata();
    expect([meta.format, meta.width]).toEqual(['webp', 480]);
    // Second request is served from the cache.
    expect((await api.request(`/api/nodes/${pdfId}/thumb`)).status).toBe(200);

    const png = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#3366aa' } }).png().toBuffer();
    const imgId = await drop(new Uint8Array(png), 'foto.png');
    const img = await api.request(`/api/nodes/${imgId}/thumb`);
    expect(img.status).toBe(200);
    expect((await sharp(Buffer.from(await img.arrayBuffer())).metadata()).width).toBe(480);

    const exe = await drop(new Uint8Array([0x4d, 0x5a, 0x90, 0]), 'bild.png.exe');
    expect((await api.request(`/api/nodes/${exe}/thumb`)).status).toBe(404);
  });

  it('search and suggest hits carry sender, amount, due date and preview flag', async () => {
    const api = createApi(ctx, actor);
    const r = (await (await api.request('/api/search?q=Stadtwerke')).json()) as {
      hits: Array<{ node: { title: string }; meta?: { amount: number | null; due: string | null; thumb: boolean; from: { title: string } | null } }>;
    };
    const hit = r.hits.find((h) => h.meta?.amount === 84)!;
    expect(hit.meta).toMatchObject({ due: '2026-12-20', thumb: true });
    expect(hit.meta!.from?.title).toMatch(/Stadtwerke/);
    const s = (await (await api.request(`/api/suggest?q=${encodeURIComponent(hit.node.title.slice(0, 6))}`)).json()) as Array<{ title: string; meta: { thumb: boolean } | null }>;
    expect(s.some((x) => x.meta?.thumb)).toBe(true);
  });
});
