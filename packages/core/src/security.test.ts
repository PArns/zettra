import { describe, expect, it } from 'vitest';
import { assessFile, combineVerdict, inspectZip } from './security.js';

interface Entry {
  name: string;
  data?: Uint8Array;
  /** Declared sizes override (to fake a bomb without allocating gigabytes). */
  compressed?: number;
  uncompressed?: number;
  encrypted?: boolean;
  /** Point this entry's central record at another entry's local header (overlap). */
  shareWith?: number;
}

/** Minimal stored-ZIP writer; sizes in the central directory can be forged for bomb tests. */
function zip(entries: Entry[]): Uint8Array {
  const enc = new TextEncoder();
  const parts: Uint8Array[] = [];
  const offsets: number[] = [];
  let offset = 0;
  for (const e of entries) {
    const name = enc.encode(e.name);
    const data = e.data ?? new Uint8Array(0);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(6, e.encrypted ? 1 : 0, true);
    h.setUint32(18, data.length, true);
    h.setUint32(22, data.length, true);
    h.setUint16(26, name.length, true);
    offsets.push(offset);
    parts.push(new Uint8Array(h.buffer), name, data);
    offset += 30 + name.length + data.length;
  }
  const cdStart = offset;
  entries.forEach((e, i) => {
    const name = enc.encode(e.name);
    const data = e.data ?? new Uint8Array(0);
    const c = new DataView(new ArrayBuffer(46));
    c.setUint32(0, 0x02014b50, true);
    c.setUint16(8, e.encrypted ? 1 : 0, true);
    c.setUint32(20, e.compressed ?? data.length, true);
    c.setUint32(24, e.uncompressed ?? data.length, true);
    c.setUint16(28, name.length, true);
    c.setUint32(42, offsets[e.shareWith ?? i]!, true);
    parts.push(new Uint8Array(c.buffer), name);
    offset += 46 + name.length;
  });
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, entries.length, true);
  end.setUint16(10, entries.length, true);
  end.setUint32(12, offset - cdStart, true);
  end.setUint32(16, cdStart, true);
  parts.push(new Uint8Array(end.buffer));
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) out.set(p, o), (o += p.length);
  return out;
}

const text = (s: string) => new TextEncoder().encode(s);
const pdf = text('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');

describe('assessFile', () => {
  it('passes ordinary documents', () => {
    expect(assessFile({ filename: 'Rechnung.pdf', sniffedMime: 'application/pdf', bytes: pdf }).verdict).toBe('clean');
    expect(assessFile({ filename: 'scan 2026.11.03.jpg', bytes: new Uint8Array([0xff, 0xd8, 0xff, 0xe0]) }).verdict).toBe('clean');
  });

  it('quarantines programs, scripts and disguised names', () => {
    expect(assessFile({ filename: 'setup.exe', bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0]) }).flags).toContain('executable');
    const disguised = assessFile({ filename: 'Rechnung.pdf.exe', bytes: new Uint8Array([0x4d, 0x5a, 0, 0]) });
    expect(disguised.verdict).toBe('quarantined');
    expect(disguised.flags).toEqual(expect.arrayContaining(['executable', 'double_extension']));
    expect(assessFile({ filename: 'Mahnung.pdf.js', bytes: text('WScript.Shell') }).flags).toContain('double_extension');
    expect(assessFile({ filename: 'invoice‮fdp.exe', bytes: new Uint8Array([1, 2]) }).flags).toContain('disguised_name');
    expect(assessFile({ filename: 'Lieferung.iso', bytes: new Uint8Array(10) }).verdict).toBe('quarantined');
    // The content decides, not the name: a PE file called .pdf.
    const lying = assessFile({ filename: 'Vertrag.pdf', declaredMime: 'application/pdf', bytes: new Uint8Array([0x4d, 0x5a, 0x90, 0]) });
    expect(lying.verdict).toBe('quarantined');
    expect(lying.flags).toContain('mime_mismatch');
  });

  it('marks macro documents and HTML attachments as suspicious, not quarantined', () => {
    expect(assessFile({ filename: 'Kalkulation.xlsm', bytes: zip([{ name: 'xl/vbaProject.bin', data: text('x') }]) })).toMatchObject({ verdict: 'suspicious' });
    expect(assessFile({ filename: 'Angebot.docx', bytes: zip([{ name: 'word/document.xml', data: text('<w/>') }, { name: 'word/vbaProject.bin', data: text('x') }]) }).flags).toContain('macro_document');
    expect(assessFile({ filename: 'login.html', bytes: text('<form>') }).verdict).toBe('suspicious');
  });

  it('inspects archives without unpacking them', () => {
    const plain = zip([{ name: 'a.txt', data: text('hello') }, { name: 'b.pdf', data: pdf }]);
    expect(inspectZip(plain)).toMatchObject({ entries: 2, encrypted: false, overlapping: false });
    expect(assessFile({ filename: 'belege.zip', bytes: plain }).verdict).toBe('clean');
    expect(assessFile({ filename: 'belege.zip', bytes: zip([{ name: 'a.txt', data: text('x'), encrypted: true }]) }).flags).toContain('encrypted_archive');
    const withExe = assessFile({ filename: 'rechnung.zip', bytes: zip([{ name: 'Rechnung.pdf.exe', data: new Uint8Array([0x4d, 0x5a]) }]) });
    expect(withExe.verdict).toBe('quarantined');
  });

  it('detects decompression bombs: huge ratio, overlapping entries, nested archives', () => {
    const ratio = assessFile({ filename: 'daten.zip', bytes: zip([{ name: 'big.bin', data: new Uint8Array(1000), compressed: 1000, uncompressed: 4_000_000_000 }]) });
    expect(ratio.flags).toContain('zip_bomb');
    expect(ratio.verdict).toBe('quarantined');

    const overlap = zip([{ name: 'a', data: new Uint8Array(64) }, { name: 'b', data: new Uint8Array(1), shareWith: 0 }, { name: 'c', data: new Uint8Array(1), shareWith: 0 }]);
    expect(inspectZip(overlap).overlapping).toBe(true);
    expect(assessFile({ filename: 'x.zip', bytes: overlap }).flags).toContain('zip_bomb');

    const nested = assessFile({ filename: '42.zip', bytes: zip(Array.from({ length: 16 }, (_, i) => ({ name: `lib ${i}.zip`, data: new Uint8Array(10), compressed: 10, uncompressed: 30_000 }))) });
    expect(nested.flags).toEqual(expect.arrayContaining(['nested_archive', 'zip_bomb']));

    const gz = new Uint8Array(100);
    gz.set([0x1f, 0x8b, 8]);
    new DataView(gz.buffer).setUint32(96, 0xfffffff0, true);
    expect(assessFile({ filename: 'log.gz', bytes: gz }).flags).toContain('zip_bomb');
  });

  it('flags malformed archives instead of throwing', () => {
    const broken = zip([{ name: 'a.txt', data: text('x') }]).subarray(0, 40);
    expect(() => assessFile({ filename: 'a.zip', bytes: broken })).not.toThrow();
  });

  it('a virus-scanner hit always quarantines', () => {
    const clean = assessFile({ filename: 'a.pdf', bytes: pdf });
    expect(combineVerdict(clean, { status: 'infected', signature: 'Eicar-Test-Signature' })).toBe('quarantined');
    expect(combineVerdict(clean, { status: 'clean' })).toBe('clean');
    expect(combineVerdict(clean, { status: 'error' })).toBe('suspicious');
  });
});
