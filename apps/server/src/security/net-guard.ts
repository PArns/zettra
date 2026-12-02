import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP, type LookupFunction } from 'node:net';
import { Readable } from 'node:stream';

/**
 * SSRF guard for every connection to a user-supplied host (ICS/CalDAV URLs, IMAP servers):
 * names are resolved here and every address must be public — no loopback, private, link-local,
 * ULA, CGNAT, multicast or metadata address (IPv4 and IPv6, incl. IPv4-mapped/NAT64/6to4
 * forms). The address checked is the address connected to (the check runs in the socket's
 * lookup), so DNS rebinding between check and connect does not work. Redirects are followed
 * by hand, each hop checked again.
 *
 * Self-hosters with a LAN mail/calendar server opt out with ALLOW_PRIVATE_CONNECTOR_HOSTS=true.
 */

export class BlockedHostError extends Error {
  constructor() {
    super('host not allowed');
  }
}

const allowPrivate = () => process.env.ALLOW_PRIVATE_CONNECTOR_HOSTS === 'true' || process.env.ALLOW_PRIVATE_CONNECTOR_HOSTS === '1';

const V4_BLOCKED: Array<[number, number]> = [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.88.99.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
].map(([ip, bits]) => [v4ToInt(ip as string), bits as number]);

function v4ToInt(ip: string): number {
  return ip.split('.').reduce((n, p) => n * 256 + Number(p), 0);
}

function v4Blocked(ip: string): boolean {
  const n = v4ToInt(ip);
  return V4_BLOCKED.some(([net, bits]) => Math.floor(n / 2 ** (32 - bits)) === Math.floor(net / 2 ** (32 - bits)));
}

/** The eight 16-bit groups of an IPv6 address (handles "::" and a trailing dotted IPv4). */
function v6Groups(ip: string): number[] {
  let s = ip.toLowerCase().replace(/%.*$/, '');
  const dotted = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (dotted) {
    const n = v4ToInt(dotted[1]!);
    s = s.slice(0, -dotted[1]!.length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const [head, tail] = s.split('::') as [string, string | undefined];
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const fill = tail !== undefined ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((g) => parseInt(g, 16));
}

const v4Of = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`;

/** True for any address a connector must not reach. */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip.replace(/%.*$/, ''));
  if (kind === 4) return v4Blocked(ip);
  if (kind !== 6) return true;
  const g = v6Groups(ip);
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(8)) return true; // ::
  if (zeros(7) && g[7] === 1) return true; // ::1
  if (zeros(5) && g[5] === 0xffff) return v4Blocked(v4Of(g[6]!, g[7]!)); // ::ffff:a.b.c.d
  if (zeros(6)) return true; // ::a.b.c.d (deprecated IPv4-compatible)
  if (g[0] === 0x64 && g[1] === 0xff9b) return v4Blocked(v4Of(g[6]!, g[7]!)); // NAT64
  if (g[0] === 0x2002) return v4Blocked(v4Of(g[1]!, g[2]!)); // 6to4
  if ((g[0]! & 0xfe00) === 0xfc00) return true; // fc00::/7 ULA (incl. fd00:ec2::254)
  if ((g[0]! & 0xffc0) === 0xfe80) return true; // link-local
  if ((g[0]! & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x0100 && zeros(0) && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // 100::/64 discard
  return false;
}

/** A socket lookup that only ever hands out public addresses (unless private hosts are allowed). */
export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return (callback as (e: Error) => void)(err);
    const list = addresses as LookupAddress[];
    if (!list.length || (!allowPrivate() && list.some((a) => isPrivateAddress(a.address)))) return (callback as (e: Error) => void)(new BlockedHostError());
    if (options.all) return (callback as (e: null, a: LookupAddress[]) => void)(null, list);
    return (callback as (e: null, a: string, f: number) => void)(null, list[0]!.address, list[0]!.family);
  });
};

/** Resolves a host once and returns the (checked) address to connect to — for clients without a lookup hook. */
export async function resolvePublic(host: string): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, '');
  if (isIP(bare)) {
    if (!allowPrivate() && isPrivateAddress(bare)) throw new BlockedHostError();
    return bare;
  }
  return new Promise((resolve, reject) =>
    guardedLookup(bare, { family: 0 }, ((err: Error | null, address: string) => (err ? reject(err) : resolve(address))) as never),
  );
}

/** IMAP ports a connector may use: 143/993 plus IMAP_EXTRA_PORTS (comma-separated). */
export function imapPortAllowed(port: number): boolean {
  const extra = (process.env.IMAP_EXTRA_PORTS ?? '').split(',').map((p) => Number(p.trim())).filter(Boolean);
  return port === 143 || port === 993 || extra.includes(port);
}

const MAX_REDIRECTS = 5;

/**
 * fetch() for user-supplied URLs: http(s) only, guarded lookup, redirects checked hop by hop
 * (credentials are dropped when a redirect leaves the origin). Drop-in for clients that accept
 * a fetch override (tsdav).
 */
export async function safeFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  let url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
  let method = (init.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
  let headers = new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined));
  let body: string | Uint8Array | undefined =
    init.body == null ? undefined : typeof init.body === 'string' ? init.body : init.body instanceof URLSearchParams ? init.body.toString() : new Uint8Array(await new Response(init.body as BodyInit).arrayBuffer());
  for (let hop = 0; ; hop++) {
    const res = await requestOnce(url, method, headers, body, init.signal ?? undefined);
    const location = res.headers.get('location');
    if (res.status < 300 || res.status > 399 || !location || init.redirect === 'manual') return res;
    if (init.redirect === 'error' || hop >= MAX_REDIRECTS) throw new Error('too many redirects');
    await res.body?.cancel();
    const next = new URL(location, url);
    if (next.origin !== url.origin) {
      headers = new Headers(headers);
      headers.delete('authorization');
      headers.delete('cookie');
    }
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD')) {
      method = 'GET';
      body = undefined;
    }
    url = next;
  }
}

function requestOnce(url: URL, method: string, headers: Headers, body: string | Uint8Array | undefined, signal?: AbortSignal): Promise<Response> {
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return Promise.reject(new BlockedHostError());
  const host = url.hostname.replace(/^\[|\]$/g, '');
  // Literal addresses skip the socket lookup, so they are checked here.
  if (isIP(host) && !allowPrivate() && isPrivateAddress(host)) return Promise.reject(new BlockedHostError());
  return new Promise((resolve, reject) => {
    const req = (url.protocol === 'https:' ? httpsRequest : httpRequest)(
      url,
      { method, headers: Object.fromEntries(headers), lookup: guardedLookup, ...(signal ? { signal } : {}) },
      (res: IncomingMessage) => {
        const status = res.statusCode ?? 502;
        const nullBody = status === 204 || status === 304 || method === 'HEAD' || status < 200;
        const out = new Headers();
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) for (const x of Array.isArray(v) ? v : [v]) out.append(k, x);
        if (nullBody) res.resume();
        resolve(new Response(nullBody ? null : (Readable.toWeb(res) as ReadableStream), { status, statusText: res.statusMessage ?? '', headers: out }));
      },
    );
    req.on('error', reject);
    req.end(body);
  });
}

/** A connector error as shown to the user: no internal detail that would turn tests into a port scanner. */
export function publicConnectorError(err: unknown): string {
  if (err instanceof BlockedHostError) return 'host not allowed (private or local address)';
  const code = (err as { code?: string }).code;
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return 'host not found';
  if ((err as { authenticationFailed?: boolean }).authenticationFailed) return 'login failed';
  return 'connection failed';
}

/** Where an IMAP client connects: the checked address (pinned) and the name for TLS/SNI. */
export async function imapTarget(host: string, port: number): Promise<{ host: string; port: number; servername?: string }> {
  if (!imapPortAllowed(port)) throw new BlockedHostError();
  const address = await resolvePublic(host);
  const bare = host.replace(/^\[|\]$/g, '');
  return { host: address, port, ...(isIP(bare) ? {} : { servername: bare }) };
}
