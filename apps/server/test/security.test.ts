import { createServer, type Server } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { ingest } from '../src/services/ingest.js';
import { getNode } from '../src/services/nodes.js';
import { makeEml, makePdf, setupTestApp } from './helpers.js';

/** The standard anti-virus test string (harmless, detected by every scanner). */
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/** A fake clamd speaking the INSTREAM protocol: "FOUND" when the stream contains EICAR. */
function fakeClamd(): Promise<{ server: Server; port: number; scans: () => number }> {
  let scans = 0;
  const server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    socket.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      if (buf.subarray(0, 10).toString() === 'zVERSION\0') return void socket.end('ClamAV 1.4.3/27482/fake\0');
      if (buf.subarray(0, 10).toString() !== 'zINSTREAM\0') return;
      // Parse chunks until the zero-length terminator.
      let p = 10;
      const data: Buffer[] = [];
      while (p + 4 <= buf.length) {
        const len = buf.readUInt32BE(p);
        if (len === 0) {
          scans++;
          const body = Buffer.concat(data).toString('latin1');
          return void socket.end(body.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE') ? 'stream: Eicar-Test-Signature FOUND\0' : 'stream: OK\0');
        }
        if (p + 4 + len > buf.length) return;
        data.push(buf.subarray(p + 4, p + 4 + len));
        p += 4 + len;
      }
    });
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve({ server, port: (server.address() as { port: number }).port, scans: () => scans })));
}

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let clamd: Awaited<ReturnType<typeof fakeClamd>>;

beforeAll(async () => {
  clamd = await fakeClamd();
  ({ ctx, actor, close } = await setupTestApp('security', { CLAMAV_HOST: '127.0.0.1', CLAMAV_PORT: String(clamd.port) }));
});
afterAll(async () => {
  await close?.();
  clamd?.server.close();
});

async function drop(bytes: Uint8Array, filename: string) {
  const r = await ingest(ctx, actor, { bytes, filename, source: 'upload' });
  const outcome = await runPipeline(ctx, actor.tenantId, r.nodeId);
  return { id: r.nodeId, outcome, node: (await getNode(ctx, actor, r.nodeId))!.node };
}

describe('attachment security', () => {
  it('scans clean files and processes them', async () => {
    const { node, outcome } = await drop(makePdf(['Rechnung Nr. 4711', 'Betrag 12,00 EUR']), 'rechnung.pdf');
    expect([node.security, node.status]).toEqual(['clean', 'ready']);
    expect(outcome.steps[0]).toMatchObject({ step: 'security', note: expect.stringContaining('clean') });
  });

  it('quarantines a virus: never parsed, download blocked, released only by the user', async () => {
    const { id, node, outcome } = await drop(new TextEncoder().encode(EICAR), 'eicar.txt');
    expect([node.security, node.status]).toEqual(['quarantined', 'quarantined']);
    expect(node.error).toContain('Eicar-Test-Signature');
    expect(outcome.steps.map((s) => s.step)).toEqual(['security']);
    const chunks = await ctx.db.selectFrom('chunk').select('id').where('node_id', '=', id).execute();
    expect(chunks).toHaveLength(0);

    const api = createApi(ctx, actor);
    expect((await api.request(`/api/nodes/${id}/file`)).status).toBe(403);
    const forced = await api.request(`/api/nodes/${id}/file?confirm=quarantined`);
    expect(forced.status).toBe(200);
    expect([forced.headers.get('content-type'), forced.headers.get('content-disposition')?.startsWith('attachment')]).toEqual(['application/octet-stream', true]);

    // Re-running the pipeline does not let it through; an explicit release does.
    await runPipeline(ctx, actor.tenantId, id);
    expect((await getNode(ctx, actor, id))!.node.status).toBe('quarantined');
    expect((await api.request(`/api/nodes/${id}/security`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'release' }) })).status).toBe(200);
    await runPipeline(ctx, actor.tenantId, id);
    const released = (await getNode(ctx, actor, id))!.node;
    expect([released.security, released.status]).toEqual(['released', 'ready']);
    // A forced re-scan keeps the user's decision (invariant 5).
    await runPipeline(ctx, actor.tenantId, id, true);
    expect((await getNode(ctx, actor, id))!.node.security).toBe('released');
  });

  it('quarantines disguised programs without the scanner', async () => {
    const { node } = await drop(new Uint8Array([0x4d, 0x5a, 0x90, 0, 3, 0, 0, 0]), 'Rechnung.pdf.exe');
    expect(node.security).toBe('quarantined');
    expect(node.error).toMatch(/disguised|program/);
  });

  it('keeps an infected mail readable but quarantines its attachment', async () => {
    const eml = makeEml({ subject: 'Ihre Rechnung', body: 'Anbei die Rechnung.', messageId: '<virus-1@example.com>', attachment: { name: 'Rechnung.pdf.js', content: `var x = "${EICAR}";` } });
    const { id, node } = await drop(eml, 'mail.eml');
    expect(node.status).toBe('ready');
    const edges = (await getNode(ctx, actor, id))!.edges.filter((e) => e.kind === 'attachment_of');
    expect(edges).toHaveLength(1);
    const att = edges[0]!.other_id;
    await runPipeline(ctx, actor.tenantId, att);
    expect((await getNode(ctx, actor, att))!.node.security).toBe('quarantined');
  });

  it('scans files stored before the gate existed, reusing their extraction', async () => {
    const { id } = await drop(makePdf(['Alter Brief vor dem Scanner']), 'alt.pdf');
    await ctx.db.updateTable('node').set({ security: 'unscanned' }).where('id', '=', id).execute();
    await ctx.db.deleteFrom('extraction').where('node_id', '=', id).where('step', '=', 'security').execute();
    const { enqueueUnscanned } = await import('../src/worker.js');
    expect(await enqueueUnscanned(ctx)).toBeGreaterThanOrEqual(1);
    const outcome = await runPipeline(ctx, actor.tenantId, id);
    expect(outcome.steps.find((s) => s.step === 'extract')?.reused).toBe(true);
    expect((await getNode(ctx, actor, id))!.node.security).toBe('clean');
  });

  it('reuses the stored scan instead of scanning again', async () => {
    const before = clamd.scans();
    const { id } = await drop(makePdf(['Noch ein Brief']), 'brief.pdf');
    await runPipeline(ctx, actor.tenantId, id);
    expect(clamd.scans()).toBe(before + 1);
  });
});
