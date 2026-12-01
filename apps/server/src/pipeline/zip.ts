import { inflateRawSync } from 'node:zlib';

export interface ZipLimits {
  /** Entries extracted at most (the rest is listed but skipped). */
  maxEntries: number;
  /** Uncompressed bytes per entry. */
  maxEntryBytes: number;
  /** Uncompressed bytes for the whole archive. */
  maxTotalBytes: number;
}

export const ZIP_LIMITS: ZipLimits = { maxEntries: 200, maxEntryBytes: 100 * 1024 * 1024, maxTotalBytes: 500 * 1024 * 1024 };

export interface ZipEntry {
  name: string;
  bytes: Uint8Array;
}

export interface ZipRead {
  entries: ZipEntry[];
  /** Names that were not extracted, with the reason. */
  skipped: Array<{ name: string; reason: 'encrypted' | 'method' | 'limit' | 'unsafe_name' | 'corrupt' }>;
}

/**
 * Reads a ZIP file without trusting it: sizes come from the central directory, but every entry is
 * inflated with a hard output cap (`maxOutputLength`), so a lying header cannot blow up memory.
 * Only "stored" and "deflate" entries are read; encrypted entries are skipped. Directory entries
 * and path tricks ("../", absolute paths) are ignored — entries become nodes, never files on disk.
 */
export function readZip(bytes: Uint8Array, limits: ZipLimits = ZIP_LIMITS, only?: (name: string) => boolean): ZipRead {
  const out: ZipRead = { entries: [], skipped: [] };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return out;
  const total = view.getUint16(eocd + 10, true);
  let p = view.getUint32(eocd + 16, true);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let budget = limits.maxTotalBytes;
  for (let n = 0; n < total && p + 46 <= bytes.length; n++) {
    if (view.getUint32(p, true) !== 0x02014b50) break;
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compressed = view.getUint32(p + 20, true);
    const declared = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const local = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;

    if (name.endsWith('/')) continue; // directory
    if (only && !only(name)) continue;
    if (/(^|[\\/])\.\.([\\/]|$)/.test(name) || /^([\\/]|[a-z]:)/i.test(name)) {
      out.skipped.push({ name, reason: 'unsafe_name' });
      continue;
    }
    if (flags & 0x1) {
      out.skipped.push({ name, reason: 'encrypted' });
      continue;
    }
    if (method !== 0 && method !== 8) {
      out.skipped.push({ name, reason: 'method' });
      continue;
    }
    if (out.entries.length >= limits.maxEntries || declared > limits.maxEntryBytes || declared > budget) {
      out.skipped.push({ name, reason: 'limit' });
      continue;
    }
    if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) {
      out.skipped.push({ name, reason: 'corrupt' });
      continue;
    }
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + compressed);
    try {
      const cap = Math.min(limits.maxEntryBytes, budget);
      const content = method === 0 ? data.slice(0, cap) : new Uint8Array(inflateRawSync(data, { maxOutputLength: cap }));
      budget -= content.length;
      out.entries.push({ name, bytes: content });
    } catch {
      // Larger than declared (lying header) or broken stream.
      out.skipped.push({ name, reason: 'limit' });
    }
  }
  return out;
}

const xmlText = (xml: string) =>
  xml
    .replace(/<\/(w:p|a:p|text:p|text:h|row)>/g, '\n')
    .replace(/<(w:tab|text:tab)\/>/g, '\t')
    .replace(/<(w:br|text:line-break)\/>/g, '\n')
    .replace(/<\/(c|si|t)>/g, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_m, d: string) => String.fromCodePoint(Number(d)))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/**
 * Plain text of Office Open XML (docx, xlsx, pptx) and OpenDocument (odt, ods, odp) files —
 * these are ZIP containers of XML. Formatting is dropped; paragraphs, rows and slides are kept.
 */
export function officeText(bytes: Uint8Array, filename = ''): { text: string; format: string } | undefined {
  const wanted = (n: string) =>
    n === 'word/document.xml' ||
    /^word\/(header|footer)\d*\.xml$/.test(n) ||
    n === 'xl/sharedStrings.xml' ||
    /^ppt\/slides\/slide\d+\.xml$/.test(n) ||
    n === 'content.xml';
  const zip = readZip(bytes, { maxEntries: 400, maxEntryBytes: 50 * 1024 * 1024, maxTotalBytes: 200 * 1024 * 1024 }, wanted);
  if (!zip.entries.length) return undefined;
  const decode = (b: Uint8Array) => new TextDecoder('utf-8', { fatal: false }).decode(b);
  const byName = new Map(zip.entries.map((e) => [e.name, decode(e.bytes)]));
  const slideNo = (n: string) => Number(n.match(/slide(\d+)\.xml$/)?.[1] ?? 0);
  if (byName.has('word/document.xml')) {
    const parts = [...byName.keys()].filter((n) => n.startsWith('word/')).sort((a, b) => Number(b === 'word/document.xml') - Number(a === 'word/document.xml'));
    return { text: parts.map((n) => xmlText(byName.get(n)!)).filter(Boolean).join('\n\n'), format: 'docx' };
  }
  if (byName.has('xl/sharedStrings.xml')) return { text: xmlText(byName.get('xl/sharedStrings.xml')!), format: 'xlsx' };
  const slides = [...byName.keys()].filter((n) => n.startsWith('ppt/slides/')).sort((a, b) => slideNo(a) - slideNo(b));
  if (slides.length) return { text: slides.map((n, i) => `--- ${i + 1} ---\n${xmlText(byName.get(n)!)}`).join('\n\n'), format: 'pptx' };
  if (byName.has('content.xml')) return { text: xmlText(byName.get('content.xml')!), format: filename.split('.').pop() ?? 'odf' };
  return undefined;
}
