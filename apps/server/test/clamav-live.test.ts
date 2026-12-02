import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import { createTenant } from '../src/bootstrap.js';
import type { Actor, AppContext } from '../src/context.js';
import { runPipeline } from '../src/pipeline/pipeline.js';
import { getNode } from '../src/services/nodes.js';
import { setupTestApp } from './helpers.js';

/**
 * Against a real clamd (opt-in: CLAMAV_TEST_HOST=host:port, e.g. a socat proxy to the stack's
 * clamav container). security.test.ts covers the same path with a fake clamd on every run.
 */
const target = process.env.CLAMAV_TEST_HOST;
const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let api: ReturnType<typeof createApi>;

describe.skipIf(!target)('real ClamAV', () => {
  beforeAll(async () => {
    const [host, port] = target!.split(':');
    ({ ctx, close } = await setupTestApp('clamav_live', { CLAMAV_HOST: host!, CLAMAV_PORT: port ?? '3310' }));
    actor = await createTenant(ctx.db, 'clam');
    api = createApi(ctx, actor);
  });
  afterAll(async () => close?.());

  it('quarantines the EICAR file of a quick note; the note keeps it as a blocked attachment', async () => {
    const form = new FormData();
    form.append('file', new File([EICAR], 'eicar.txt', { type: 'text/plain' }));
    const up = (await (await api.request('/api/inbox', { method: 'POST', body: form })).json()) as { results: Array<{ nodeId: string }> };
    const fileId = up.results[0]!.nodeId;
    await runPipeline(ctx, actor.tenantId, fileId);
    const file = (await getNode(ctx, actor, fileId))!.node;
    expect([file.security, file.status]).toEqual(['quarantined', 'quarantined']);
    expect(file.error).toMatch(/Eicar/i);

    const r = await api.request('/api/inbox/note', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'Anhang aus der Mail', attachments: [fileId] }) });
    const { nodeId } = (await r.json()) as { nodeId: string };
    const note = (await (await api.request(`/api/nodes/${nodeId}`)).json()) as { edges: Array<{ kind: string; other_id: string; other_security?: string }> };
    expect(note.edges.find((e) => e.kind === 'attachment_of' && e.other_id === fileId)?.other_security).toBe('quarantined');
    // The blocked file is never served.
    expect((await api.request(`/api/nodes/${fileId}/file`)).status).toBe(403);
  }, 60_000);
});
