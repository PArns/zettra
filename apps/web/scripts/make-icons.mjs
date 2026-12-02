// One-off: renders the app icons in public/icons from the brand mark (BrandMark in components/ui.tsx).
// The PNGs are committed; rerun after a logo change:  node apps/web/scripts/make-icons.mjs
// sharp comes from the server's dependencies, so the web app needs no extra package.
import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const sharp = createRequire(new URL('../../server/package.json', import.meta.url))('sharp');
const out = new URL('../public/icons/', import.meta.url);
mkdirSync(out, { recursive: true });

const fill = `<linearGradient id="f" x1="4" y1="2" x2="28" y2="30" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#2FD4C8"/><stop offset=".55" stop-color="#1E9BEF"/><stop offset="1" stop-color="#2F5BEA"/></linearGradient>`;
const shine = `<linearGradient id="s" x1="16" y1="1" x2="16" y2="17" gradientUnits="userSpaceOnUse"><stop offset="0" stop-color="#fff" stop-opacity=".55"/><stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient>`;
const drop = 'M16 1.5c9.2 0 14.5 5.3 14.5 14.5S25.2 30.5 16 30.5 1.5 25.2 1.5 16 6.8 1.5 16 1.5z';
const gloss = 'M16 2.6c6.4 0 11.2 2.3 12.9 7.4C25 8.6 20.7 8 16 8S7 8.6 3.1 10C4.8 4.9 9.6 2.6 16 2.6z';
const thread = (c) =>
  `<path d="M10 11.5h11L10.5 21h11.5" fill="none" stroke="${c}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/><circle cx="10" cy="11.5" r="2.3" fill="${c}"/><circle cx="22" cy="21" r="2.3" fill="${c}"/>`;
const svg = (body) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><defs>${fill}${shine}</defs>${body}</svg>`;

/** The drop of glass on transparent: the regular ("any") icon, as in the sidebar. */
const any = svg(`<path d="${drop}" fill="url(#f)"/><path d="${gloss}" fill="url(#s)"/>${thread('#fff')}`);
/** Full bleed for launchers that cut their own shape (Android maskable, iOS home screen). */
const bleed = (scale) =>
  svg(`<rect width="32" height="32" fill="url(#f)"/><rect width="32" height="17" fill="url(#s)" opacity=".6"/><g transform="translate(16 16.25) scale(${scale}) translate(-16 -16.25)">${thread('#fff')}</g>`);
/** Monochrome: only the alpha counts (the OS tints it), so the drop with the Z cut out. */
const mono = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><mask id="m"><path d="${drop}" fill="#fff"/>${thread('#000')}</mask><rect width="32" height="32" fill="#fff" mask="url(#m)"/></svg>`;

const png = (src, size, name) => sharp(Buffer.from(src), { density: (72 * size) / 32 }).resize(size, size).png({ compressionLevel: 9 }).toFile(new URL(name, out).pathname);

writeFileSync(new URL('icon.svg', out), any);
await Promise.all([
  png(any, 192, 'icon-192.png'),
  png(any, 512, 'icon-512.png'),
  png(bleed(0.95), 192, 'maskable-192.png'),
  png(bleed(0.95), 512, 'maskable-512.png'),
  png(mono, 512, 'monochrome-512.png'),
  png(bleed(1.05), 180, 'apple-touch-icon.png'),
]);
console.log('icons written to', out.pathname);
