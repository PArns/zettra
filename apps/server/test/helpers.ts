import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { createAppContext } from '../src/app-context.js';
import { loadConfig } from '../src/config.js';

export const BASE_URL = process.env.TEST_DATABASE_URL ?? 'postgres://postgres@localhost:5432/postgres';

async function adminQuery(sql: string) {
  const admin = new pg.Client({ connectionString: BASE_URL });
  await admin.connect();
  try {
    await admin.query(sql);
  } finally {
    await admin.end();
  }
}

/**
 * Creates a fresh database per test file and a full app context on top of it, and drops it again
 * on close. The name is unique per test process: several runs share one test server (parallel
 * worktrees, `pnpm -r test`), and a fixed name let one run's `drop … with (force)` kill another
 * run's connections mid-test.
 */
export async function setupTestApp(name: string, env: Record<string, string> = {}) {
  const dbName = `zettra_test_${name}_${process.pid}`;
  await adminQuery(`drop database if exists ${dbName} with (force)`);
  await adminQuery(`create database ${dbName}`);
  const url = new URL(BASE_URL);
  url.pathname = `/${dbName}`;
  const dataDir = await mkdtemp(join(tmpdir(), 'zettra-test-'));
  const config = loadConfig({ DATABASE_URL: url.toString(), DATA_DIR: dataDir, ZETTRA_AUTH: 'off', ...env } as NodeJS.ProcessEnv);
  const app = await createAppContext(config);
  return {
    ...app,
    close: async () => {
      await app.close();
      await adminQuery(`drop database if exists ${dbName} with (force)`).catch(() => {});
    },
  };
}

/** Builds a minimal, valid single-page PDF with a text layer. */
export function makePdf(lines: string[]): Uint8Array {
  const esc = (s: string) => s.replace(/[\\()]/g, (m) => `\\${m}`);
  const content = ['BT', '/F1 12 Tf', '14 TL', '72 760 Td', ...lines.map((l) => `(${esc(l)}) Tj T*`), 'ET'].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const off of offsets) out += `${off.toString().padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

export function makeEml(opts: { subject: string; body: string; attachment?: { name: string; content: string }; from?: string; to?: string; messageId?: string; date?: string; headers?: Record<string, string> }): Uint8Array {
  const boundary = 'zettra-boundary';
  const parts = [
    `From: ${opts.from ?? 'Max Muster <max@example.com>'}`,
    `To: ${opts.to ?? 'Ich <me@example.org>'}`,
    `Subject: ${opts.subject}`,
    `Date: ${opts.date ?? 'Tue, 03 Nov 2026 10:00:00 +0100'}`,
    `Message-ID: ${opts.messageId ?? '<msg-1@example.com>'}`,
    ...Object.entries(opts.headers ?? {}).map(([k, v]) => `${k}: ${v}`),
    'MIME-Version: 1.0',
    `Content-Type: multipart/mixed; boundary="${boundary}"`,
    '',
    `--${boundary}`,
    'Content-Type: text/plain; charset=utf-8',
    '',
    opts.body,
  ];
  if (opts.attachment) {
    parts.push(
      `--${boundary}`,
      `Content-Type: text/plain; name="${opts.attachment.name}"`,
      `Content-Disposition: attachment; filename="${opts.attachment.name}"`,
      'Content-Transfer-Encoding: base64',
      '',
      Buffer.from(opts.attachment.content).toString('base64'),
    );
  }
  parts.push(`--${boundary}--`, '');
  return new TextEncoder().encode(parts.join('\r\n'));
}
