/**
 * Attachment security heuristics (pure, no I/O). Complements the virus scanner: ClamAV finds known
 * malware, these rules catch what is dangerous by construction — executables, scripts, disguised
 * file names, macro documents and decompression bombs. Nothing here ever unpacks an archive: the
 * ZIP analysis reads only the central directory and the local headers.
 */

export type SecurityFlag =
  | 'executable'
  | 'script'
  | 'double_extension'
  | 'disguised_name'
  | 'mime_mismatch'
  | 'macro_document'
  | 'disk_image'
  | 'encrypted_archive'
  | 'zip_bomb'
  | 'nested_archive'
  | 'html_attachment'
  | 'malformed_archive';

export type SecurityVerdict = 'clean' | 'suspicious' | 'quarantined';

/** Flags that quarantine on their own (never extracted, never served without explicit release). */
const QUARANTINE_FLAGS = new Set<SecurityFlag>(['executable', 'script', 'double_extension', 'disguised_name', 'disk_image', 'zip_bomb']);

const EXECUTABLE_EXT = new Set(['exe', 'dll', 'scr', 'com', 'pif', 'cpl', 'msi', 'msp', 'msix', 'appx', 'sys', 'drv', 'ocx', 'apk', 'app', 'dmg', 'pkg', 'deb', 'rpm', 'elf', 'run', 'jar', 'class', 'gadget', 'application', 'xll']);
const SCRIPT_EXT = new Set(['js', 'jse', 'mjs', 'vbs', 'vbe', 'vb', 'wsf', 'wsh', 'wsc', 'ws', 'ps1', 'psm1', 'psd1', 'bat', 'cmd', 'sh', 'bash', 'zsh', 'command', 'hta', 'lnk', 'url', 'scf', 'reg', 'inf', 'msc', 'chm', 'py', 'pyw', 'pl', 'rb', 'applescript', 'scpt', 'workflow', 'iqy', 'slk', 'settingcontent-ms', 'library-ms', 'searchconnector-ms']);
const DISK_IMAGE_EXT = new Set(['iso', 'img', 'vhd', 'vhdx', 'vmdk']);
const MACRO_EXT = new Set(['docm', 'dotm', 'xlsm', 'xltm', 'xlam', 'xlsb', 'pptm', 'potm', 'ppam', 'ppsm', 'sldm']);
const DOCUMENT_EXT = new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx', 'odt', 'ods', 'odp', 'rtf', 'txt', 'csv', 'jpg', 'jpeg', 'png', 'gif', 'heic', 'tif', 'tiff', 'webp', 'mp3', 'm4a', 'wav', 'mp4', 'mov', 'zip', 'eml', 'ics', 'md', 'html', 'htm', 'xml', 'json']);
const ARCHIVE_EXT = new Set(['zip', 'rar', '7z', 'gz', 'tgz', 'bz2', 'xz', 'tar', 'cab', 'arj', 'lzh', 'ace', 'zst']);
const EXECUTABLE_MIME = /^application\/(x-msdownload|x-dosexec|vnd\.microsoft\.portable-executable|x-executable|x-elf|x-mach-binary|x-sharedlib|java-archive|x-msi|x-ms-installer|vnd\.android\.package-archive|x-apple-diskimage)$/i;

/** Limits for decompression-bomb detection. */
export const ARCHIVE_LIMITS = {
  maxEntries: 10_000,
  maxUncompressedBytes: 2 * 1024 ** 3,
  /** Per-entry and overall ratio; only checked above `ratioMinBytes` so tiny text files don't trip it. */
  maxRatio: 100,
  ratioMinBytes: 50 * 1024 ** 2,
} as const;

export interface ArchiveReport {
  entries: number;
  compressedBytes: number;
  uncompressedBytes: number;
  maxRatio: number;
  encrypted: boolean;
  nestedArchives: number;
  overlapping: boolean;
  hasMacros: boolean;
  /** Names of risky entries (executables/scripts) inside the archive, at most 10. */
  riskyEntries: string[];
  malformed?: string;
}

export interface SecurityAssessment {
  verdict: SecurityVerdict;
  flags: SecurityFlag[];
  reasons: string[];
  archive?: ArchiveReport;
}

function extensions(filename: string): string[] {
  const base = filename.split(/[\\/]/).pop() ?? filename;
  return base.toLowerCase().split('.').slice(1).map((e) => e.trim());
}

/**
 * Inspects a ZIP container without decompressing it: entry count, declared sizes, compression
 * ratio, encryption, nested archives, overlapping entries (the "zip bomb without recursion"
 * technique) and macro projects inside Office files.
 */
export function inspectZip(bytes: Uint8Array): ArchiveReport {
  const report: ArchiveReport = { entries: 0, compressedBytes: 0, uncompressedBytes: 0, maxRatio: 0, encrypted: false, nestedArchives: 0, overlapping: false, hasMacros: false, riskyEntries: [] };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: signature 0x06054b50 within the last 64 KiB + 22 bytes.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65_557); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return { ...report, malformed: 'no end of central directory' };
  let total = view.getUint16(eocd + 10, true);
  let cdSize = view.getUint32(eocd + 12, true);
  let cdOffset = view.getUint32(eocd + 16, true);
  // ZIP64: the real values live in the ZIP64 end record.
  if (total === 0xffff || cdOffset === 0xffffffff) {
    const locator = eocd - 20;
    if (locator >= 0 && view.getUint32(locator, true) === 0x07064b50) {
      const rec = Number(view.getBigUint64(locator + 8, true));
      if (rec + 56 <= bytes.length && view.getUint32(rec, true) === 0x06064b50) {
        total = Number(view.getBigUint64(rec + 32, true));
        cdSize = Number(view.getBigUint64(rec + 40, true));
        cdOffset = Number(view.getBigUint64(rec + 48, true));
      }
    }
  }
  if (cdOffset + cdSize > bytes.length) return { ...report, entries: total, malformed: 'central directory out of range' };

  const ranges: Array<[number, number]> = [];
  let p = cdOffset;
  const decoder = new TextDecoder('utf-8', { fatal: false });
  for (let n = 0; n < total; n++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) return { ...report, malformed: 'bad central directory entry' };
    const flags = view.getUint16(p + 8, true);
    let compressed = view.getUint32(p + 20, true);
    let uncompressed = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    let localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    // ZIP64 extended information extra field (id 0x0001) carries the 64-bit values in order.
    let e = p + 46 + nameLen;
    const extraEnd = e + extraLen;
    while (e + 4 <= extraEnd) {
      const id = view.getUint16(e, true);
      const size = view.getUint16(e + 2, true);
      if (id === 0x0001) {
        let q = e + 4;
        if (uncompressed === 0xffffffff && q + 8 <= e + 4 + size) (uncompressed = Number(view.getBigUint64(q, true))), (q += 8);
        if (compressed === 0xffffffff && q + 8 <= e + 4 + size) (compressed = Number(view.getBigUint64(q, true))), (q += 8);
        if (localOffset === 0xffffffff && q + 8 <= e + 4 + size) localOffset = Number(view.getBigUint64(q, true));
      }
      e += 4 + size;
    }
    report.entries++;
    report.compressedBytes += compressed;
    report.uncompressedBytes += uncompressed;
    if (compressed > 0) report.maxRatio = Math.max(report.maxRatio, uncompressed / compressed);
    if (flags & 0x1) report.encrypted = true;
    const ext = extensions(name);
    const last = ext.at(-1) ?? '';
    if (ARCHIVE_EXT.has(last)) report.nestedArchives++;
    if (/(^|\/)vbaProject\.bin$/i.test(name)) report.hasMacros = true;
    if ((EXECUTABLE_EXT.has(last) || SCRIPT_EXT.has(last)) && report.riskyEntries.length < 10) report.riskyEntries.push(name);
    // Local header + data range, to detect entries that share (overlap) compressed data.
    if (localOffset + 30 <= bytes.length && view.getUint32(localOffset, true) === 0x04034b50) {
      const localName = view.getUint16(localOffset + 26, true);
      const localExtra = view.getUint16(localOffset + 28, true);
      ranges.push([localOffset, localOffset + 30 + localName + localExtra + compressed]);
    }
    p += 46 + nameLen + extraLen + commentLen;
    if (report.entries > ARCHIVE_LIMITS.maxEntries) break;
  }
  ranges.sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i]![0] < ranges[i - 1]![1]) report.overlapping = true;
  return report;
}

/** Bomb check for a single gzip stream: the trailer holds the uncompressed size modulo 2^32. */
function gzipRatio(bytes: Uint8Array): number {
  if (bytes.length < 18) return 0;
  const isize = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(bytes.length - 4, true);
  return isize / bytes.length;
}

function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 3 || bytes[2] === 5) && (bytes[3] === 4 || bytes[3] === 6);
}

function isExecutableMagic(bytes: Uint8Array): boolean {
  if (bytes.length < 4) return false;
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return true; // MZ (PE / DOS)
  if (bytes[0] === 0x7f && bytes[1] === 0x45 && bytes[2] === 0x4c && bytes[3] === 0x46) return true; // ELF
  const be = ((bytes[0]! << 24) | (bytes[1]! << 16) | (bytes[2]! << 8) | bytes[3]!) >>> 0;
  return [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(be); // Mach-O / fat / Java class
}

/**
 * Assesses a file by name, sniffed and declared type and its bytes. `sniffedMime` is what the
 * content says (magic bytes); `declaredMime` what the sender claimed.
 */
export function assessFile(input: { filename?: string; sniffedMime?: string; declaredMime?: string; bytes: Uint8Array }): SecurityAssessment {
  const flags = new Set<SecurityFlag>();
  const reasons: string[] = [];
  const name = input.filename ?? '';
  const ext = extensions(name);
  const last = ext.at(-1) ?? '';
  const add = (flag: SecurityFlag, reason: string) => {
    if (!flags.has(flag)) reasons.push(reason);
    flags.add(flag);
  };

  if (EXECUTABLE_EXT.has(last) || isExecutableMagic(input.bytes) || EXECUTABLE_MIME.test(input.sniffedMime ?? '')) add('executable', 'program file');
  if (SCRIPT_EXT.has(last)) add('script', `script/shortcut file (.${last})`);
  if (DISK_IMAGE_EXT.has(last)) add('disk_image', `disk image (.${last})`);
  if (MACRO_EXT.has(last)) add('macro_document', `macro-enabled Office file (.${last})`);
  if (last === 'html' || last === 'htm' || last === 'shtml' || last === 'svg') add('html_attachment', 'HTML/SVG file (common phishing carrier)');
  // "rechnung.pdf.exe", "rechnung.pdf      .js": a harmless-looking extension in front of a risky one.
  if (ext.length >= 2 && DOCUMENT_EXT.has(ext.at(-2)!) && (EXECUTABLE_EXT.has(last) || SCRIPT_EXT.has(last) || DISK_IMAGE_EXT.has(last))) {
    add('double_extension', `disguised as .${ext.at(-2)} (really .${last})`);
  }
  // Right-to-left override and similar tricks reverse the visible extension ("invoice‮fdp.exe").
  if (/[‪-‮⁦-⁩‎‏]/.test(name) || /\s{5,}\.\w+$/.test(name)) add('disguised_name', 'file name hides its real extension');
  // Content says executable/archive while the name or declaration says document.
  const claimsDocument = DOCUMENT_EXT.has(last) && last !== 'zip';
  if (claimsDocument && isExecutableMagic(input.bytes)) add('mime_mismatch', `named .${last} but is a program`);

  let archive: ArchiveReport | undefined;
  if (isZip(input.bytes)) {
    archive = inspectZip(input.bytes);
    const a = archive;
    if (a.malformed) add('malformed_archive', `damaged archive (${a.malformed})`);
    if (a.encrypted) add('encrypted_archive', 'password-protected archive (cannot be scanned)');
    if (a.hasMacros) add('macro_document', 'contains Office macros');
    if (a.nestedArchives > 0) add('nested_archive', `${a.nestedArchives} nested archive(s)`);
    if (a.riskyEntries.length) add('executable', `contains program/script files: ${a.riskyEntries.slice(0, 3).join(', ')}`);
    const overallRatio = a.compressedBytes > 0 ? a.uncompressedBytes / a.compressedBytes : 0;
    if (
      a.overlapping ||
      a.entries > ARCHIVE_LIMITS.maxEntries ||
      a.uncompressedBytes > ARCHIVE_LIMITS.maxUncompressedBytes ||
      (a.uncompressedBytes > ARCHIVE_LIMITS.ratioMinBytes && Math.max(overallRatio, a.maxRatio) > ARCHIVE_LIMITS.maxRatio) ||
      (a.nestedArchives > 0 && a.maxRatio > ARCHIVE_LIMITS.maxRatio * 10)
    ) {
      add('zip_bomb', a.overlapping ? 'overlapping archive entries (decompression bomb)' : `decompression bomb (${formatBytes(a.uncompressedBytes)} from ${formatBytes(input.bytes.length)})`);
    }
  } else if (input.bytes[0] === 0x1f && input.bytes[1] === 0x8b) {
    const ratio = gzipRatio(input.bytes);
    if (ratio > ARCHIVE_LIMITS.maxRatio * 10) add('zip_bomb', `gzip expands ~${Math.round(ratio)}×`);
  }

  const list = [...flags];
  const verdict: SecurityVerdict = list.some((f) => QUARANTINE_FLAGS.has(f)) ? 'quarantined' : list.length ? 'suspicious' : 'clean';
  return { verdict, flags: list, reasons, ...(archive ? { archive } : {}) };
}

function formatBytes(n: number): string {
  if (n >= 1024 ** 3) return `${(n / 1024 ** 3).toFixed(1)} GB`;
  if (n >= 1024 ** 2) return `${(n / 1024 ** 2).toFixed(1)} MB`;
  return `${Math.round(n / 1024)} KB`;
}

/** Combines heuristics with a virus-scanner result (a scanner hit always quarantines). */
export function combineVerdict(heuristic: SecurityAssessment, av: { status: 'clean' | 'infected' | 'error' | 'not_scanned'; signature?: string }): SecurityVerdict {
  if (av.status === 'infected') return 'quarantined';
  if (heuristic.verdict === 'clean' && av.status === 'error') return 'suspicious';
  return heuristic.verdict;
}
