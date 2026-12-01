import type { ContentKind } from './model.js';

const EXT_KIND: Record<string, ContentKind> = {
  pdf: 'pdf',
  png: 'image', jpg: 'image', jpeg: 'image', heic: 'image', heif: 'image', webp: 'image', tif: 'image', tiff: 'image', gif: 'image', bmp: 'image',
  mp3: 'audio', m4a: 'audio', wav: 'audio', ogg: 'audio', opus: 'audio', flac: 'audio', aac: 'audio',
  mp4: 'video', mov: 'video', webm: 'video', mkv: 'video',
  eml: 'email',
  zip: 'archive',
  ics: 'calendar', ical: 'calendar', ifb: 'calendar',
  txt: 'text', md: 'text', markdown: 'text', csv: 'text', json: 'text', log: 'text',
  html: 'html', htm: 'html',
  odp: 'office',
  docx: 'office', doc: 'office', odt: 'office', xlsx: 'office', xls: 'office', ods: 'office', pptx: 'office', rtf: 'office',
};

/** Classifies by sniffed MIME first, file extension second. */
export function contentKindOf(mime: string | undefined, filename: string | undefined): ContentKind {
  const m = (mime ?? '').toLowerCase();
  if (m === 'application/pdf') return 'pdf';
  if (m.startsWith('image/')) return 'image';
  if (m.startsWith('audio/')) return 'audio';
  if (m.startsWith('video/')) return 'video';
  if (m === 'message/rfc822') return 'email';
  if (m === 'application/zip' || m === 'application/x-zip-compressed') {
    // Office files are ZIP containers; their extension decides.
    const ext = filename?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
    return ext && EXT_KIND[ext] === 'office' ? 'office' : 'archive';
  }
  if (m === 'text/calendar' || m === 'application/ics') return 'calendar';
  if (m === 'text/html') return 'html';
  if (m.startsWith('text/') || m === 'application/json') return 'text';
  const ext = filename?.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return (ext && EXT_KIND[ext]) || 'unknown';
}

/** Minimal, dependency-free HTML → text for mails and web clips. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style|head)[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr|table|section|article)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/ *\n */g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
