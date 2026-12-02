import type { Context, MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Config } from '../config.js';

/**
 * HTTP hardening shared by the API and the served web UI: request body limits, security headers
 * and the client address behind trusted proxies.
 */

const MB = 1024 * 1024;
/** Routes that take multipart uploads (bounded by MAX_UPLOAD_MB). */
const UPLOAD = /^\/api\/(inbox|meetings\/[^/]+\/recording)$/;
/** JSON routes that legitimately carry large payloads (note text, page content, handwriting). */
const LARGE_JSON = /^\/(mcp|api\/(inbox\/note|notes|events\/[^/]+\/note|nodes\/[^/]+\/(page|ink\/[^/]+)|meetings\/[^/]+\/marks))$/;

export function bodyLimitFor(config: Config, path: string): number {
  if (path.startsWith('/api/auth/')) return 16 * 1024;
  if (UPLOAD.test(path)) return config.MAX_UPLOAD_MB * MB + MB; // + multipart framing
  if (LARGE_JSON.test(path)) return 16 * MB;
  return MB;
}

export function limitBodies(config: Config): MiddlewareHandler {
  return (c, next) =>
    bodyLimit({ maxSize: bodyLimitFor(config, c.req.path), onError: (c) => c.json({ error: 'request body too large' }, 413) })(c, next);
}

/**
 * CSP for the built SPA (Vite emits no inline scripts). Inline style attributes are React's,
 * blob: covers local previews and recordings, wasm-unsafe-eval pdf.js' image decoders. The
 * offline page's inline <style> is covered by style-src 'unsafe-inline' (which React's style
 * attributes need anyway); scripts stay 'self' only.
 */
export const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:", // the PWA service worker (sw.js) and pdf.js' worker
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

/** Security headers on every response; a route's own header (e.g. CSP sandbox for files) wins. */
export function securityHeaders(isHttps: (c: Context) => boolean): MiddlewareHandler {
  return async (c, next) => {
    await next();
    const h = c.res.headers;
    const put = (k: string, v: string) => {
      if (!h.has(k)) h.set(k, v);
    };
    put('content-security-policy', CSP);
    put('x-frame-options', 'DENY');
    put('x-content-type-options', 'nosniff');
    put('referrer-policy', 'no-referrer');
    put('permissions-policy', 'camera=(), geolocation=(), payment=(), usb=(), microphone=(self)');
    put('cross-origin-opener-policy', 'same-origin');
    if (isHttps(c)) put('strict-transport-security', 'max-age=31536000; includeSubDomains');
  };
}

/**
 * The client address. Behind reverse proxies (TRUST_PROXY_HOPS = n) the right-most n-th
 * X-Forwarded-For entry is the one our own proxy appended; everything left of it is client-chosen.
 */
export function forwardedClient(header: string | undefined, hops: number): string | undefined {
  if (!header || hops < 1) return undefined;
  const list = header.split(',').map((s) => s.trim()).filter(Boolean);
  return list[list.length - hops];
}
