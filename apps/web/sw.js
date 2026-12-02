// Zettra's service worker. The build (vite.config.ts) writes it to dist/sw.js with the version and
// the shell's hashed assets filled in, so every release is a byte-different worker.
//
// Rules (private data):
//   - /api/* and every non-GET request go straight to the network, never into a cache.
//   - Page navigations are network-first (no stale index.html); offline they get offline.html.
//   - Hashed /assets/* are immutable: cache-first, precached for the shell, lazy chunks on first use.
//   - POST /share-target (Android/ChromeOS share sheet) is parked in a cache for the page to pick up;
//     the page then uploads through the normal, authenticated API.
const VERSION = '__VERSION__';
const SHELL = __ASSETS__;
const ASSETS = `zettra-assets-${VERSION}`;
const PAGES = `zettra-pages-${VERSION}`;
const SHARE = 'zettra-share';

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      await (await caches.open(PAGES)).add(new Request('/offline.html', { cache: 'reload' }));
      // Best effort: a missing chunk must not block the worker (it is fetched on demand instead).
      const assets = await caches.open(ASSETS);
      await Promise.all(SHELL.map((url) => assets.add(url).catch(() => undefined)));
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      for (const key of await caches.keys()) if (key !== ASSETS && key !== PAGES && key !== SHARE) await caches.delete(key);
      await self.clients.claim();
    })(),
  );
});

// The page asks a waiting worker to take over after the user chose "neu laden".
self.addEventListener('message', (event) => {
  if (event.data === 'skip-waiting') self.skipWaiting();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.method === 'POST' && url.pathname === '/share-target') return event.respondWith(parkShare(req));
  if (req.method !== 'GET' || url.pathname.startsWith('/api/')) return;
  if (req.mode === 'navigate') return event.respondWith(page(req));
  if (url.pathname.startsWith('/assets/')) return event.respondWith(asset(req));
});

async function page(req) {
  try {
    return await fetch(req);
  } catch {
    return (await caches.match('/offline.html', { cacheName: PAGES })) ?? Response.error();
  }
}

async function asset(req) {
  const cache = await caches.open(ASSETS);
  const hit = await cache.match(req);
  if (hit) return hit;
  const res = await fetch(req);
  if (res.ok && res.type === 'basic') await cache.put(req, res.clone());
  return res;
}

/** Keeps what was shared (text and files) until the page reads it, then sends the user to the app. */
async function parkShare(req) {
  try {
    const form = await req.formData();
    const cache = await caches.open(SHARE);
    for (const key of await cache.keys()) await cache.delete(key);
    const text = { title: form.get('title') ?? '', text: form.get('text') ?? '', url: form.get('url') ?? '' };
    await cache.put('/share/meta', Response.json(text));
    let i = 0;
    for (const file of form.getAll('files')) {
      if (typeof file === 'string' || !file.size) continue;
      await cache.put(`/share/file/${i++}`, new Response(file, { headers: { 'content-type': file.type || 'application/octet-stream', 'x-name': encodeURIComponent(file.name) } }));
    }
    return Response.redirect('/?action=share', 303);
  } catch {
    return Response.redirect('/?action=share-failed', 303);
  }
}
