import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';
import { themeMedia } from './src/lib/themeMedia';

/**
 * Writes dist/sw.js from ./sw.js with this build's version and the shell's hashed assets (what
 * index.html loads), so each release is a new worker and the page can offer "neu laden".
 * Hand-written instead of vite-plugin-pwa: the worker is ~80 lines and must never cache /api.
 */
function serviceWorker(): Plugin {
  let outDir = 'dist';
  return {
    name: 'zettra-sw',
    apply: 'build',
    configResolved: (c) => void (outDir = resolve(c.root, c.build.outDir)),
    closeBundle() {
      const html = readFileSync(`${outDir}/index.html`, 'utf8');
      const shell = [...new Set(html.match(/\/assets\/[^"'\s)]+/g) ?? [])];
      const version = createHash('sha256').update(html).digest('hex').slice(0, 12);
      const sw = readFileSync(new URL('./sw.js', import.meta.url), 'utf8').replace('__VERSION__', version).replace('__ASSETS__', JSON.stringify(shell));
      writeFileSync(`${outDir}/sw.js`, sw);
    },
  };
}

export default defineConfig({
  plugins: [react(), serviceWorker()],
  // `@media (prefers-color-scheme)` blocks also answer to the theme switch (<html data-theme>).
  css: { postcss: { plugins: [themeMedia()] } },
  build: {
    // lightningcss folds `backdrop-filter` + `-webkit-backdrop-filter` into the prefixed form only,
    // so Chrome got no blur; esbuild keeps both declarations. `pnpm run check:css` guards it.
    cssMinify: 'esbuild',
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.ZETTRA_API ?? 'http://127.0.0.1:4000',
        changeOrigin: true,
        // Dev only: the API refuses cross-origin writes, and the browser's Origin here is the Vite port.
        configure: (proxy) => proxy.on('proxyReq', (req) => req.removeHeader('origin')),
      },
    },
  },
});
