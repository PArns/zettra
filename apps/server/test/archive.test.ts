import { deflateRawSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { officeText, readZip } from '../src/pipeline/zip.js';
import { ingest } from '../src/services/ingest.js';
import { getNode } from '../src/services/nodes.js';
import { search } from '../src/services/search.js';
import { makePdf, setupTestApp } from './helpers.js';

/** Small ZIP writer (deflate) for tests; `declared` can lie about the uncompressed size. */
function zip(files: Array<{ name: string; data: Uint8Array | string; declared?: number; encrypted?: boolean }>): Uint8Array {
  const enc = new TextEncoder();
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const f of files) {
    const raw = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    const comp = deflateRawSync(raw);
    const name = Buffer.from(f.name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(f.encrypted ? 1 : 0, 6);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(comp.length, 18);
    local.writeUInt32LE(f.declared ?? raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(f.encrypted ? 1 : 0, 8);
    cd.writeUInt16LE(8, 10);
    cd.writeUInt32LE(comp.length, 20);
    cd.writeUInt32LE(f.declared ?? raw.length, 24);
    cd.writeUInt16LE(name.length, 28);
    cd.writeUInt32LE(offset, 42);
    parts.push(local, name, comp);
    central.push(cd, name);
    offset += 30 + name.length + comp.length;
  }
  const cdBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(cdBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...parts, cdBuf, end]));
}

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;

beforeAll(async () => {
  ({ ctx, actor, close } = await setupTestApp('archive', { MAX_CONTAINER_FILES: '25' }));
});
afterAll(async () => {
  await close?.();
});

async function settle() {
  for (let i = 0; i < 5; i++) {
    const pending = await ctx.db.selectFrom('node').select('id').where('status', '=', 'ingesting').execute();
    if (!pending.length) return;
    for (const p of pending) await runPipeline(ctx, actor.tenantId, p.id);
  }
}
const children = async (id: string) => (await getNode(ctx, actor, id))!.edges.filter((e) => e.kind === 'attachment_of' && e.direction === 'in');

describe('reading ZIP files safely', () => {
  it('caps inflation even when the header lies about the size', () => {
    const bomb = zip([{ name: 'small.txt', data: 'A'.repeat(5_000_000), declared: 100 }]);
    const r = readZip(bomb, { maxEntries: 10, maxEntryBytes: 1_000_000, maxTotalBytes: 2_000_000 });
    expect(r.entries).toHaveLength(0);
    expect(r.skipped).toEqual([{ name: 'small.txt', reason: 'limit' }]);
  });

  it('skips path tricks and encrypted entries', () => {
    const r = readZip(zip([{ name: '../../etc/passwd', data: 'x' }, { name: 'geheim.txt', data: 'y', encrypted: true }, { name: 'ok/brief.txt', data: 'Hallo' }]));
    expect(r.entries.map((e) => e.name)).toEqual(['ok/brief.txt']);
    expect(r.skipped.map((s) => s.reason).sort()).toEqual(['encrypted', 'unsafe_name']);
  });

  it('reads text from Word, Excel and PowerPoint files', () => {
    const docx = zip([{ name: 'word/document.xml', data: '<w:document><w:body><w:p><w:r><w:t>Mietvertrag</w:t></w:r></w:p><w:p><w:r><w:t>Miete 950,00 € monatlich</w:t></w:r></w:p></w:body></w:document>' }]);
    expect(officeText(docx, 'vertrag.docx')).toEqual({ text: 'Mietvertrag\nMiete 950,00 € monatlich', format: 'docx' });
    const xlsx = zip([{ name: 'xl/sharedStrings.xml', data: '<sst><si><t>Kostenstelle</t></si><si><t>Reisekosten &amp; Spesen</t></si></sst>' }]);
    expect(officeText(xlsx)!.text).toContain('Reisekosten & Spesen');
    const pptx = zip([{ name: 'ppt/slides/slide2.xml', data: '<p:sld><a:p><a:r><a:t>Ausblick</a:t></a:r></a:p></p:sld>' }, { name: 'ppt/slides/slide1.xml', data: '<p:sld><a:p><a:r><a:t>Agenda</a:t></a:r></a:p></p:sld>' }]);
    expect(officeText(pptx)!.text).toBe('--- 1 ---\nAgenda\n\n--- 2 ---\nAusblick');
  });
});

describe('archives in the Briefkasten', () => {
  it('every file in a ZIP becomes its own searchable node; nested archives are opened', async () => {
    const inner = zip([{ name: 'kontoauszug.txt', data: 'Kontoauszug Nr. 11 Sparkasse Musterstadt' }]);
    const archive = zip([
      { name: 'belege/rechnung.pdf', data: makePdf(['Handwerker Schmidt GmbH', 'Rechnung Nr. 991', 'Gesamtbetrag 412,00 €']) },
      { name: 'belege/notiz.txt', data: 'Zahlung erst nach Abnahme der Arbeiten.' },
      { name: 'alt.zip', data: inner },
    ]);
    const r = await ingest(ctx, actor, { bytes: archive, filename: 'belege-2026.zip', source: 'upload' });
    await runPipeline(ctx, actor.tenantId, r.nodeId);
    await settle();
    const root = (await getNode(ctx, actor, r.nodeId))!;
    expect(root.node.content_kind).toBe('archive');
    expect(root.pages.map((p) => p.text).join('\n')).toMatch(/belege\/rechnung\.pdf/);
    const kids = await children(r.nodeId);
    expect(kids).toHaveLength(3);
    expect(kids.some((k) => /rechnung/i.test(k.other_title ?? ''))).toBe(true);
    const nested = kids.find((k) => /alt/i.test(k.other_title ?? ''))!;
    expect((await children(nested.other_id)).length).toBe(1);
    expect((await search(ctx, actor, { q: 'Handwerker Schmidt' })).hits.length).toBeGreaterThan(0);
    expect((await search(ctx, actor, { q: 'Kontoauszug Sparkasse' })).hits.length).toBeGreaterThan(0);
  });

  it('an archive with a program inside is quarantined and not opened', async () => {
    const r = await ingest(ctx, actor, { bytes: zip([{ name: 'Rechnung.pdf.exe', data: new Uint8Array([0x4d, 0x5a, 0x90, 0]) }]), filename: 'rechnung.zip', source: 'upload' });
    await runPipeline(ctx, actor.tenantId, r.nodeId);
    await settle();
    const n = (await getNode(ctx, actor, r.nodeId))!;
    expect(n.node.security).toBe('quarantined');
    expect(await children(r.nodeId)).toHaveLength(0);
  });

  it('a Word document is read as text', async () => {
    const docx = zip([{ name: 'word/document.xml', data: '<w:document><w:body><w:p><w:r><w:t>Hausverwaltung Meier: Nebenkostenabrechnung 2025</w:t></w:r></w:p></w:body></w:document>' }]);
    const r = await ingest(ctx, actor, { bytes: docx, filename: 'nebenkosten.docx', source: 'upload' });
    await runPipeline(ctx, actor.tenantId, r.nodeId);
    expect((await search(ctx, actor, { q: 'Nebenkostenabrechnung' })).hits.some((h) => h.node.id === r.nodeId)).toBe(true);
  });

  it('nested archives share one file budget: a ZIP of ZIPs of ZIPs cannot fan out', async () => {
    // 4 × 4 × 4 = 64 files plus 20 inner archives — far above the budget of 25.
    const leaf = zip(Array.from({ length: 4 }, (_, i) => ({ name: `f${i}.txt`, data: `Datei ${i} ${Math.random()}` })));
    const mid = () => zip(Array.from({ length: 4 }, (_, i) => ({ name: `m${i}.zip`, data: zip([{ name: 'x.txt', data: `${i} ${Math.random()}` }, { name: 'y.zip', data: leaf }]) })));
    const outer = zip(Array.from({ length: 4 }, (_, i) => ({ name: `o${i}.zip`, data: mid() })));
    const r = await ingest(ctx, actor, { bytes: outer, filename: 'faecher.zip', source: 'upload' });
    await runPipeline(ctx, actor.tenantId, r.nodeId);
    await settle();
    const all = await ctx.db.selectFrom('node').select('id').where('source', '=', 'archive').where('created_at', '>=', new Date(Date.now() - 60_000)).execute();
    const root = (await getNode(ctx, actor, r.nodeId))!.node;
    expect((root.props as { descendants: number }).descendants).toBe(25);
    expect(all.length).toBeLessThanOrEqual(25 + 10); // this test's tree plus earlier tests' archives at most
    // A re-run of the same archive does not draw on the budget again.
    await runPipeline(ctx, actor.tenantId, r.nodeId, true);
    expect(((await getNode(ctx, actor, r.nodeId))!.node.props as { descendants: number }).descendants).toBe(25);
  });
});
