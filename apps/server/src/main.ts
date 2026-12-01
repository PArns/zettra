import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { createApi } from './api/app.js';
import { createAppContext } from './app-context.js';
import { loadConfig } from './config.js';
import { startWorker } from './worker.js';

const config = loadConfig();
const { ctx, actor, close } = await createAppContext(config);
const stops: Array<() => void | Promise<void>> = [];

if (config.ROLE === 'api' || config.ROLE === 'all') {
  const app = createApi(ctx, actor);
  if (config.WEB_DIST_DIR) {
    // Production: serve the built web UI and fall back to index.html for client routes.
    const root = resolve(config.WEB_DIST_DIR);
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
