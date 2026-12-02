import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { Actor, AppContext } from '../context.js';
import { withTenant } from '../db/db.js';

const THUMB_VERSION = 'v1';
export const THUMB_WIDTH = 480;
/** Never render huge inputs (pixel bombs, giant PDFs) into a preview. */
const MAX_INPUT_BYTES = 80 * 1024 * 1024;
const MAX_INPUT_PIXELS = 100_000_000;

const inflight = new Map<string, Promise<Buffer | undefined>>();

/**
 * Preview image (webp, 480 px wide) for a node's file: first PDF page or the scaled image. Cached
 * on disk by content hash, generated on first request. Only for files the security gate passed
 * (`clean`) — unscanned, quarantined, suspicious and released files never get rendered. SVG is
 * never rendered: the rasteriser would resolve its external references (local files).
 */
export async function thumbnail(ctx: AppContext, actor: Actor, nodeId: string): Promise<Buffer | undefined> {
  const node = await withTenant(ctx.db, actor.tenantId, (tx) =>
    tx.selectFrom('node').select(['blob_sha256', 'mime', 'content_kind', 'security']).where('id', '=', nodeId).where('deleted_at', 'is', null).executeTakeFirst(),
  );
  if (!node?.blob_sha256) return undefined;
  if (node.security !== 'clean') return undefined;
  const isPdf = node.mime === 'application/pdf' || node.content_kind === 'pdf';
  const isImage = (/^image\//.test(node.mime ?? '') || node.content_kind === 'image' || node.content_kind === 'scan') && !/svg/i.test(node.mime ?? '');
  if (!isPdf && !isImage) return undefined;

  const dir = resolve(ctx.config.DATA_DIR, 'thumbs', node.blob_sha256.slice(0, 2));
  const file = join(dir, `${node.blob_sha256}-${THUMB_VERSION}.webp`);
  const cached = await readFile(file).catch(() => undefined);
  if (cached) return cached;

  const key = file;
  const running = inflight.get(key);
  if (running) return running;
  const job = (async () => {
    const bytes = new Uint8Array(await ctx.blobs.get(node.blob_sha256!));
    if (bytes.length > MAX_INPUT_BYTES) return undefined;
    const out = isPdf ? await renderPdf(bytes) : await renderImage(bytes);
    if (!out) return undefined;
    await mkdir(dir, { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    await writeFile(tmp, out);
    await rename(tmp, file);
    return out;
  })()
    .catch(() => undefined)
    .finally(() => inflight.delete(key));
  inflight.set(key, job);
  return job;
}

async function renderImage(bytes: Uint8Array): Promise<Buffer | undefined> {
  const sharp = (await import('sharp')).default;
  // Sniffed, not trusted from the mime: an SVG uploaded as "photo.jpg" is still not rendered.
  if ((await sharp(bytes).metadata().catch(() => undefined))?.format === 'svg') return undefined;
  return sharp(bytes, { limitInputPixels: MAX_INPUT_PIXELS, failOn: 'none' })
    .rotate() // respect EXIF orientation (phone photos)
    .resize({ width: THUMB_WIDTH, withoutEnlargement: true })
    .webp({ quality: 78 })
    .toBuffer();
}

async function renderPdf(bytes: Uint8Array): Promise<Buffer | undefined> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const { createCanvas } = await import('@napi-rs/canvas');
  const task = pdfjs.getDocument({ data: bytes, useSystemFonts: true, isEvalSupported: false, verbosity: 0 } as Parameters<typeof pdfjs.getDocument>[0]);
  const doc = await task.promise;
  try {
    const page = await doc.getPage(1);
    const base = page.getViewport({ scale: 1 });
    // Render at 2× the thumb width for crispness, then let sharp downscale.
    const scale = Math.min(4, (THUMB_WIDTH * 2) / base.width);
    const viewport = page.getViewport({ scale });
    if (viewport.width * viewport.height > MAX_INPUT_PIXELS) return undefined;
    const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
    const context = canvas.getContext('2d');
    context.fillStyle = '#ffffff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvas: canvas as unknown as HTMLCanvasElement, canvasContext: context as unknown as CanvasRenderingContext2D, viewport }).promise;
    const png = await canvas.encode('png');
    return renderImage(new Uint8Array(png));
  } finally {
    await task.destroy();
  }
}
