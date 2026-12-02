import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApi, firstRunSetupCode } from './api/app.js';
import { purgeSessions, setupRequired } from './services/auth.js';
import { createAppContext } from './app-context.js';
import { LiveHub } from './services/live.js';
import { loadConfig } from './config.js';
import { startWorker } from './worker.js';

const config = loadConfig();
const { ctx, actor, close } = await createAppContext(config);
const stops: Array<() => void | Promise<void>> = [];

if (config.ROLE === 'api' || config.ROLE === 'all') {
  const live = new LiveHub(config.DATABASE_URL);
  const app = createApi(ctx, actor, live);
  if (config.WEB_DIST_DIR) {
    // Production: serve the built web UI and fall back to index.html for client routes.
    const root = resolve(config.WEB_DIST_DIR);
    // Installable app (PWA): the shell, worker, manifest and offline page are revalidated on every
    // load, so a release is never stuck behind a stale copy; hashed assets never change.
    app.use('/*', async (c, next) => {
      await next();
      const p = c.req.path;
      if (p === '/sw.js') c.header('service-worker-allowed', '/');
      if (['/', '/index.html', '/sw.js', '/manifest.webmanifest', '/offline.html'].includes(p)) c.header('cache-control', 'no-cache');
      else if (p.startsWith('/assets/') && c.res.ok) c.header('cache-control', 'public, max-age=31536000, immutable');
    });
    // The share sheet posts here; the service worker normally takes it. Without one nothing is
    // stored from this cross-site POST (CSRF-safe): back to the app, which says it did not work.
    app.post('/share-target', (c) => c.redirect('/?action=share-failed', 303));
    app.use('/*', serveStatic({ root }));
    // Client-side routes get index.html (read per request, so a rebuilt UI needs no restart);
    // missing files and API paths get a real 404 instead of HTML.
    app.get('*', async (c) =>
      c.req.path.startsWith('/api/') || /\.[a-z0-9]{2,5}$/i.test(c.req.path)
        ? c.notFound()
        : c.html(await readFile(join(root, 'index.html'), 'utf8'), 200, { 'cache-control': 'no-cache' }),
    );
  }
  const server = serve({ fetch: app.fetch, port: config.PORT, hostname: config.HOST }, (info) =>
    console.log(`[api] listening on http://${info.address}:${info.port}`),
  );
  if (config.ZETTRA_AUTH === 'off') {
    console.warn('[auth] ZETTRA_AUTH=off — the UI and API are open to anyone who can reach this port');
  } else if (await setupRequired(ctx)) {
    console.log(`[auth] first-run setup: open the web UI and enter the setup code ${firstRunSetupCode(ctx)}`);
  }
  const purge = setInterval(() => void purgeSessions(ctx).catch(() => undefined), 6 * 3600_000);
  stops.push(() => clearInterval(purge));
  // Open live streams first: the server only closes once no connection is left.
  stops.push(() => live.stop());
  stops.push(() => new Promise<void>((r) => server.close(() => r())));
}

if (config.ROLE === 'worker' || config.ROLE === 'all') {
  stops.push(await startWorker(ctx, actor));
}

let shuttingDown = false;
async function shutdown(signal: string) {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log(`[main] ${signal} — shutting down`);
  for (const stop of stops) await stop();
  await close();
  process.exit(0);
}
process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
