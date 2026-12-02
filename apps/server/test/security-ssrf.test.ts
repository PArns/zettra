import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApi } from '../src/api/app.js';
import type { Actor, AppContext } from '../src/context.js';
import { imapPortAllowed, isPrivateAddress, safeFetch } from '../src/security/net-guard.js';
import { setupTestApp } from './helpers.js';

// Audit M1: any user with the connectors feature could make the server fetch internal URLs
// (ICS/CalDAV, redirects) or talk to internal TCP services (IMAP host/port).
let ctx: AppContext;
let actor: Actor;
let close: () => Promise<void>;
let internal: Server;
let hits = 0;
let base = '';

beforeAll(async () => {
  delete process.env.ALLOW_PRIVATE_CONNECTOR_HOSTS;
  ({ ctx, actor, close } = await setupTestApp('sec_ssrf'));
  internal = createServer((req, res) => {
    hits++;
    if (req.url === '/redirect') {
      res.writeHead(302, { location: `${base}/internal-admin` });
      return res.end();
    }
    res.end('BEGIN:VCALENDAR\nEND:VCALENDAR');
  });
  await new Promise<void>((r) => internal.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(internal.address() as AddressInfo).port}`;
});
afterAll(async () => {
  delete process.env.ALLOW_PRIVATE_CONNECTOR_HOSTS;
  await new Promise<void>((r) => internal?.close(() => r()));
  await close?.();
});

const test = async (body: unknown) =>
  (await (await createApi(ctx, actor).request('http://localhost/api/accounts/test', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as { ok: boolean; message: string };

describe('M1: SSRF guard for connector hosts', () => {
  it('the PoC: ICS test to 127.0.0.1 and IMAP test to the Postgres port are refused without a request', async () => {
    const ics = await test({ kind: 'ics', config: { url: `${base}/internal-admin` } });
    expect(ics).toEqual({ ok: false, message: 'host not allowed (private or local address)' });
    const imap = await test({ kind: 'imap', config: { host: '127.0.0.1', port: 55432, secure: false, user: 'x' }, password: 'x' });
    expect(imap.ok).toBe(false);
    expect(imap.message).toBe('host not allowed (private or local address)');
    const caldav = await test({ kind: 'caldav', config: { serverUrl: `${base}/dav`, user: 'x' }, password: 'x' });
    expect(caldav.ok).toBe(false);
    expect(hits).toBe(0);
  });

  it('names that resolve to private addresses are refused (DNS is checked at connect time)', async () => {
    await expect(safeFetch(`http://localhost:${new URL(base).port}/x`)).rejects.toThrow('host not allowed');
    expect((await test({ kind: 'imap', config: { host: 'localhost', port: 993, user: 'x' }, password: 'x' })).message).toBe('host not allowed (private or local address)');
    expect(hits).toBe(0);
  });

  it('every redirect hop is checked again', async () => {
    process.env.ALLOW_PRIVATE_CONNECTOR_HOSTS = 'true';
    const ok = await safeFetch(`${base}/redirect`);
    expect(ok.status).toBe(200);
    expect(hits).toBe(2);
    delete process.env.ALLOW_PRIVATE_CONNECTOR_HOSTS;
    const manual = await safeFetch('http://example.invalid/', { redirect: 'manual' }).catch((e: Error) => e);
    expect(manual).toBeInstanceOf(Error);
  });

  it('classifies addresses (v4, v6, mapped, NAT64, metadata)', () => {
    for (const ip of ['127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '::1', '::', 'fe80::1', 'fd00:ec2::254', 'fc00::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '64:ff9b::a00:1', '2002:c0a8:101::1', '224.0.0.1']) {
      expect(isPrivateAddress(ip), ip).toBe(true);
    }
    for (const ip of ['8.8.8.8', '1.1.1.1', '2a00:1450:4001:80b::200e', '::ffff:8.8.8.8']) expect(isPrivateAddress(ip), ip).toBe(false);
  });

  it('IMAP ports: 143 and 993 plus IMAP_EXTRA_PORTS', () => {
    expect(imapPortAllowed(993)).toBe(true);
    expect(imapPortAllowed(143)).toBe(true);
    expect(imapPortAllowed(5432)).toBe(false);
    process.env.IMAP_EXTRA_PORTS = '1143';
    expect(imapPortAllowed(1143)).toBe(true);
    delete process.env.IMAP_EXTRA_PORTS;
  });
});
