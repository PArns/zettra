import { officeText, readZip } from './zip.js';
import { MAIL_CLASS_HEADERS, contentKindOf, eventText, htmlToText, isBulkMail, normalizeWhitespace, parseIcs, type CalendarEvent, type ContentKind, type PageText } from '@zettra/core';
import { fileTypeFromBuffer } from 'file-type';
import { simpleParser, type AddressObject } from 'mailparser';
import type { ModelCallReporter, ModelRouter, PrivacyPolicy } from '../ai/model-router.js';

export interface Identified {
  mime: string | undefined;
  kind: ContentKind;
}

export async function identify(bytes: Uint8Array, filename: string | undefined, declaredMime?: string): Promise<Identified> {
  const sniffed = await fileTypeFromBuffer(bytes).catch(() => undefined);
  let mime = sniffed?.mime ?? (declaredMime && declaredMime !== 'application/octet-stream' ? declaredMime : undefined);
  // Office formats are zip containers; trust the extension for the class.
  let kind = contentKindOf(mime, filename);
  if ((kind === 'unknown' || kind === 'text') && !sniffed && looksLikeText(bytes)) {
    const head = decodeHead(bytes);
    if (/^BEGIN:VCALENDAR/im.test(head)) {
      kind = 'calendar';
      mime = 'text/calendar';
    } else if (kind === 'unknown') {
      kind = /^(From|Received|Return-Path|Message-ID|MIME-Version):/im.test(head) ? 'email' : 'text';
      mime = kind === 'email' ? 'message/rfc822' : 'text/plain';
    }
  }
  return { mime, kind };
}

function decodeHead(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 4096));
}

function looksLikeText(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, 4096);
  let control = 0;
  for (const b of sample) if (b < 9 || (b > 13 && b < 32)) control++;
  return sample.length > 0 && control / sample.length < 0.02;
}

export interface MailParty {
  address: string;
  name?: string;
}

export interface ExtractResult {
  step: string;
  status: 'succeeded' | 'skipped';
  reason?: string;
  model?: string;
  pages: PageText[];
  /** Files inside an archive; each becomes its own node (with its own security gate). */
  archive?: Array<{ filename: string; path: string; bytes: Uint8Array }>;
  /** Step-specific structured output stored in `extraction.output`. */
  output: Record<string, unknown>;
  title?: string;
  occurredAt?: string;
  /** Events of an .ics file / invitation, expanded within a wide window. */
  calendar?: CalendarEvent[];
  email?: {
    bulk: boolean;
    messageId?: string;
    inReplyTo?: string;
    references: string[];
    from: MailParty[];
    to: MailParty[];
    cc: MailParty[];
    attachments: Array<{ filename: string; mime: string; bytes: Uint8Array }>;
  };
}

export const EXTRACT_VERSION = 'extract-v1';

export interface ExtractContext {
  router: ModelRouter;
  policy: PrivacyPolicy;
  report: ModelCallReporter;
}

export async function extractContent(
  bytes: Uint8Array,
  ident: Identified,
  filename: string | undefined,
  ctx: ExtractContext,
): Promise<ExtractResult> {
  switch (ident.kind) {
    case 'text':
      return { step: 'text', status: 'succeeded', pages: [{ text: decodeText(bytes) }], output: { chars: bytes.byteLength } };
    case 'html': {
      const text = htmlToText(decodeText(bytes));
      return { step: 'text', status: 'succeeded', pages: [{ text }], output: { chars: text.length, from: 'html' } };
    }
    case 'pdf':
      return extractPdf(bytes);
    case 'email':
      return extractEmail(bytes);
    case 'calendar': {
      const now = Date.now();
      const events = parseIcs(decodeText(bytes), { from: new Date(now - 2 * 366 * 86400000), to: new Date(now + 2 * 366 * 86400000), maxPerSeries: 100 });
      return {
        step: 'calendar',
        status: 'succeeded',
        pages: [{ text: events.slice(0, 50).map(eventText).join('\n\n') }],
        output: { events: events.length },
        calendar: events,
        ...(events[0] ? { title: events.length === 1 ? events[0].title : `${events.length} Termine` } : {}),
      };
    }
    case 'image':
      return extractImage(bytes, ident.mime ?? 'image/png', ctx);
    case 'audio':
    case 'video':
      return extractAudio(bytes, filename ?? 'audio', ctx);
    case 'office': {
      // OOXML / OpenDocument are ZIP containers of XML: read their text directly.
      // SPEC-GAP: legacy binary formats (doc, xls, ppt) and layout need a conversion sidecar.
      const office = officeText(bytes, filename);
      if (!office || !office.text.trim()) return { step: 'office', status: 'skipped', reason: 'no readable text (legacy or empty office file)', pages: [], output: {} };
      return { step: 'office', status: 'succeeded', pages: [{ text: office.text }], output: { format: office.format, chars: office.text.length } };
    }
    case 'archive': {
      const zip = readZip(bytes);
      const listing = [
        ...zip.entries.map((e) => `${e.name} (${Math.max(1, Math.round(e.bytes.length / 1024))} KB)`),
        ...zip.skipped.map((s) => `${s.name} — nicht entpackt (${s.reason})`),
      ].join('\n');
      return {
        step: 'archive',
        status: 'succeeded',
        pages: [{ text: listing }],
        output: { entries: zip.entries.length, skipped: zip.skipped },
        archive: zip.entries.map((e) => ({ filename: e.name.split('/').pop() || e.name, path: e.name, bytes: e.bytes })),
      };
    }
    default:
      return { step: 'none', status: 'skipped', reason: `unsupported content (${ident.mime ?? 'unknown'})`, pages: [], output: {} };
  }
}

function decodeText(bytes: Uint8Array): string {
  const utf8 = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  // Fall back to Latin-1 for legacy files full of replacement characters.
  const broken = (utf8.match(/�/g) ?? []).length;
  return broken > 3 ? new TextDecoder('latin1').decode(bytes) : utf8;
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractResult> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useSystemFonts: true,
    disableFontFace: true,
    verbosity: 0,
  });
  const doc = await task.promise;
  const pages: PageText[] = [];
  const pagesNeedingOcr: number[] = [];
  try {
    for (let i = 1; i <= doc.numPages; i++) {
      const page = await doc.getPage(i);
      const content = await page.getTextContent();
      let text = '';
      for (const item of content.items) {
        if ('str' in item) text += item.str + (item.hasEOL ? '\n' : ' ');
      }
      text = normalizeWhitespace(text);
      // A page with (almost) no text layer is a scan.
      if (text.replace(/\s/g, '').length < 20) pagesNeedingOcr.push(i);
      pages.push({ page: i, text });
      page.cleanup();
    }
    const meta = await doc.getMetadata().catch(() => undefined);
    const info = (meta?.info ?? {}) as Record<string, unknown>;
    return {
      step: 'pdf_text',
      status: 'succeeded',
      pages,
      output: {
        pageCount: doc.numPages,
        pagesNeedingOcr,
        // SPEC-GAP: rasterise scanned pages and send them through the OCR tier (OCRmyPDF / VLM).
        ...(pagesNeedingOcr.length > 0 ? { warning: 'scanned pages without text layer — OCR tier not wired for PDFs yet' } : {}),
        info: { title: info.Title, author: info.Author, creator: info.Creator },
      },
      ...(typeof info.Title === 'string' && info.Title.trim().length > 3 ? { title: info.Title.trim() } : {}),
    };
  } finally {
    await task.destroy();
  }
}

function headerText(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') return v;
  if (typeof v === 'object' && 'text' in (v as object)) return String((v as { text: unknown }).text);
  if (typeof v === 'object' && 'value' in (v as object)) return String((v as { value: unknown }).value);
  return String(v);
}

function parties(a: AddressObject | AddressObject[] | undefined): MailParty[] {
  const list = Array.isArray(a) ? a : a ? [a] : [];
  return list.flatMap((o) =>
    o.value
      .filter((v) => v.address)
      .map((v) => ({ address: v.address!.toLowerCase(), ...(v.name ? { name: v.name } : {}) })),
  );
}

async function extractEmail(bytes: Uint8Array): Promise<ExtractResult> {
  const mail = await simpleParser(Buffer.from(bytes));
  const body = mail.text?.trim() || (typeof mail.html === 'string' ? htmlToText(mail.html) : '');
  const header = [
    mail.subject ? `Betreff: ${mail.subject}` : '',
    mail.from?.text ? `Von: ${mail.from.text}` : '',
  ]
    .filter(Boolean)
    .join('\n');
  const references = Array.isArray(mail.references) ? mail.references : mail.references ? [mail.references] : [];
  return {
    step: 'email',
    status: 'succeeded',
    pages: [{ text: `${header}\n\n${body}` }],
    output: {
      subject: mail.subject,
      attachmentCount: mail.attachments.length,
      messageId: mail.messageId,
      // Header signals for the spam/bulk classifier (kept so a reclassification needs no re-parse).
      mailHeaders: Object.fromEntries(MAIL_CLASS_HEADERS.map((k) => [k, headerText(mail.headers.get(k))]).filter(([, v]) => v)),
      from: parties(mail.from)[0]?.address ?? null,
      fromName: parties(mail.from)[0]?.name ?? null,
      date: mail.date?.toISOString() ?? null,
    },
    ...(mail.subject ? { title: mail.subject } : {}),
    ...(mail.date ? { occurredAt: mail.date.toISOString() } : {}),
    email: {
      bulk: isBulkMail(
        Object.fromEntries(['list-unsubscribe', 'list-id', 'precedence', 'auto-submitted'].map((k) => [k, headerText(mail.headers.get(k))])),
        parties(mail.from)[0]?.address,
      ),
      ...(mail.messageId ? { messageId: mail.messageId } : {}),
      ...(mail.inReplyTo ? { inReplyTo: mail.inReplyTo } : {}),
      references,
      from: parties(mail.from),
      to: parties(mail.to),
      cc: parties(mail.cc),
      attachments: mail.attachments
        .filter((a) => a.contentDisposition !== 'inline' || !a.contentType.startsWith('image/'))
        .map((a) => ({
          filename: a.filename ?? (a.contentType === 'text/calendar' ? 'einladung.ics' : 'attachment'),
          mime: a.contentType,
          bytes: new Uint8Array(a.content),
        })),
    },
  };
}

async function extractImage(bytes: Uint8Array, mime: string, ctx: ExtractContext): Promise<ExtractResult> {
  if (!ctx.router.available('ocr')) {
    return { step: 'ocr', status: 'skipped', reason: 'no OCR model configured (OCR_URL)', pages: [], output: {} };
  }
  const text = await ctx.router.ocrImage(bytes, mime, { purpose: 'ocr', policy: ctx.policy, report: ctx.report });
  return {
    step: 'ocr',
    status: 'succeeded',
    model: ctx.router.describe('ocr').model,
    pages: [{ page: 1, text }],
    output: { format: 'markdown', chars: text.length },
  };
}

async function extractAudio(bytes: Uint8Array, filename: string, ctx: ExtractContext): Promise<ExtractResult> {
  if (!ctx.router.available('asr')) {
    return { step: 'asr', status: 'skipped', reason: 'no transcription model configured (ASR_URL)', pages: [], output: {} };
  }
  const r = await ctx.router.transcribe(bytes, filename, { purpose: 'asr', policy: ctx.policy, report: ctx.report });
  const text = r.segments.length
    ? r.segments.map((s) => `${s.speaker ? `[${s.speaker}] ` : ''}${s.text}`).join('\n')
    : r.text;
  return {
    step: 'asr',
    status: 'succeeded',
    model: ctx.router.describe('asr').model,
    pages: [{ text }],
    output: { language: r.language, segments: r.segments },
  };
}
