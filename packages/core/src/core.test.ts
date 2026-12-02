import { describe, expect, it } from 'vitest';
import {
  chunkPages,
  chunkText,
  contentKindOf,
  deriveTitle,
  noteTitle,
  extractDates,
  extractFields,
  heuristicEnrichment,
  htmlToText,
  isValidIban,
  matchHints,
  parseAmount,
  pickDeadlines,
  pickDocumentDate,
  planMerge,
  reciprocalRankFusion,
  DEFAULT_TOPICS,
  enrichmentSchema,
} from './index.js';

describe('chunkText', () => {
  it('returns a single chunk for short text', () => {
    expect(chunkText('Hallo   Welt')).toEqual([{ text: 'Hallo Welt', anchor: { from: 0, to: 10 } }]);
  });

  it('splits long text with overlap and covers everything', () => {
    const para = 'Dies ist ein Satz über Versicherungen. '.repeat(80);
    const chunks = chunkText(para, { maxChars: 400, overlapChars: 50 });
    expect(chunks.length).toBeGreaterThan(3);
    for (const c of chunks) expect(c.text.length).toBeLessThanOrEqual(400);
    expect(chunks.at(-1)!.anchor.to).toBe(para.trim().length);
  });

  it('prefers paragraph boundaries', () => {
    const text = `${'a '.repeat(150)}\n\n${'b '.repeat(150)}`;
    const chunks = chunkText(text, { maxChars: 400, overlapChars: 0 });
    expect(chunks[0]!.text.endsWith('a')).toBe(true);
  });

  it('keeps page anchors and global ordinals', () => {
    const chunks = chunkPages([
      { page: 1, text: 'Seite eins Inhalt' },
      { page: 2, text: 'Seite zwei Inhalt' },
    ]);
    expect(chunks.map((c) => [c.ord, c.anchor.page])).toEqual([
      [0, 1],
      [1, 2],
    ]);
  });

  it('rejects overlap >= max', () => {
    expect(() => chunkText('x', { maxChars: 10, overlapChars: 10 })).toThrow();
  });
});

describe('reciprocalRankFusion', () => {
  it('rewards ids found by several signals', () => {
    const fused = reciprocalRankFusion({
      fts: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
      vector: [{ id: 'c' }, { id: 'a' }],
    });
    expect(fused[0]!.id).toBe('a');
    expect(fused[0]!.ranks).toEqual({ fts: 1, vector: 2 });
    expect(fused.map((f) => f.id)).toEqual(['a', 'c', 'b']);
  });

  it('counts duplicates in one list once', () => {
    const fused = reciprocalRankFusion({ fts: [{ id: 'a' }, { id: 'a' }, { id: 'b' }] });
    expect(fused.find((f) => f.id === 'b')!.ranks.fts).toBe(2);
  });
});

describe('dates', () => {
  it('extracts German, ISO and written dates', () => {
    const found = extractDates('Rechnungsdatum: 03.11.2026, fällig am 1. Dezember 2026 (2026-12-15)');
    expect(found.map((d) => d.date)).toEqual(['2026-11-03', '2026-12-01', '2026-12-15']);
    expect(found[0]!.label).toBe('rechnungsdatum');
    expect(found[1]!.label).toBe('fällig');
  });

  it('rejects impossible dates', () => {
    expect(extractDates('31.02.2026')).toEqual([]);
  });

  it('picks the labelled document date and deadlines', () => {
    const found = extractDates('Kunde seit 01.01.2010. Datum: 05.11.2026. Zahlbar bis 20.11.2026');
    expect(pickDocumentDate(found, new Date('2026-12-01'))).toBe('2026-11-05');
    expect(pickDeadlines(found).map((d) => d.date)).toEqual(['2026-11-20']);
  });
});

describe('fields', () => {
  it('parses German and English amounts', () => {
    expect(parseAmount('1.234,56')).toBe(1234.56);
    expect(parseAmount('1,234.56')).toBe(1234.56);
    expect(parseAmount('49,99 €')).toBe(49.99);
    expect(parseAmount('abc')).toBeNull();
  });

  it('validates IBANs', () => {
    expect(isValidIban('DE89 3704 0044 0532 0130 00')).toBe(true);
    expect(isValidIban('DE89 3704 0044 0532 0130 01')).toBe(false);
  });

  it('extracts total, IBAN and reference numbers', () => {
    const text = 'Rechnungsnummer: RE-2026-0042\nZwischensumme 10,00\nGesamtbetrag 119,00 €\nIBAN DE89 3704 0044 0532 0130 00';
    const fields = extractFields(text);
    const byKey = Object.fromEntries(fields.map((f) => [f.key, f]));
    expect(byKey.amount_gross!.valueNum).toBe(119);
    expect(byKey.iban!.valueText).toBe('DE89370400440532013000');
    expect(byKey.invoice_no!.valueText).toBe('RE-2026-0042');
  });

  it('never reads a date as an amount', () => {
    expect(extractFields('Bitte zu zahlen bis 06.12.2026').find((f) => f.key === 'amount_gross')).toBeUndefined();
    expect(extractFields('Betrag zu zahlen: 1.234,56 €').find((f) => f.key === 'amount_gross')!.valueNum).toBe(1234.56);
  });
});

describe('taxonomy', () => {
  it('scores topics by distinct hint hits', () => {
    const m = matchHints('Ihre Kfz-Versicherung: Teilkasko für Kennzeichen B-XY 123', DEFAULT_TOPICS);
    expect(m.map((x) => x.key)).toContain('versicherung-kfz');
    expect(m.every((x) => x.confidence < 1)).toBe(true);
  });

  it('only matches hints at word starts', () => {
    expect(matchHints('Gesamtbetrag 10 €', DEFAULT_TOPICS).map((x) => x.key)).not.toContain('behoerden');
    expect(matchHints('Schreiben vom Amt', DEFAULT_TOPICS).map((x) => x.key)).toContain('behoerden');
  });
});

describe('heuristicEnrichment', () => {
  it('produces a schema-valid enrichment for an invoice', () => {
    const text = [
      'Telekom Deutschland GmbH',
      'Rechnung',
      'Rechnungsdatum: 03.11.2026',
      'Rechnungsnummer: 123456789',
      'Ihr Mobilfunk Vertrag',
      'Gesamtbetrag 39,95 €',
      'Zahlbar bis 17.11.2026',
      'Sehr geehrte Kundin, mit freundlichen Grüßen',
    ].join('\n');
    const e = heuristicEnrichment({ text, filename: 'scan_0001.pdf' });
    expect(enrichmentSchema.parse(e)).toBeTruthy();
    expect(e.docType).toBe('invoice');
    expect(e.documentDate).toBe('2026-11-03');
    expect(e.title).toBe('Telekom Deutschland GmbH');
    expect(e.topics.map((t) => t.key)).toContain('telekommunikation');
    expect(e.fields.find((f) => f.key === 'due_date')?.valueDate).toBe('2026-11-17');
    expect(e.language).toBe('de');
  });

  it('keeps meaningful filenames as title', () => {
    expect(deriveTitle('Mietvertrag_Wohnung_Berlin.pdf', 'x')).toBe('Mietvertrag Wohnung Berlin');
    expect(deriveTitle('IMG_2034.jpg', 'Arztbrief')).toBe('Arztbrief');
    expect(deriveTitle(undefined, 'Anruf mit Autohaus Meier wegen Inspektion.')).toBe('Anruf mit Autohaus Meier wegen Inspektion');
    expect(deriveTitle(undefined, 'Mal sehen ...')).toBe('Mal sehen ...');
    expect(noteTitle('# Einkauf\n\nMilch, Brot.')).toBe('Einkauf');
    expect(noteTitle('Anruf Autohaus.\nTermin Montag')).toBe('Anruf Autohaus');
    expect(noteTitle('ok')).toBe('ok');
  });
});

describe('planMerge (invariants 4 + 5)', () => {
  const existing = [
    { id: '1', identity: 'about_topic:steuer', slot: 'about_topic', review: 'rejected' as const, origin: 'model' },
    { id: '2', identity: 'about_topic:auto', slot: 'about_topic', review: 'confirmed' as const, origin: 'model' },
    { id: '3', identity: 'about_topic:wohnen', slot: 'about_topic', review: 'unreviewed' as const, origin: 'model' },
    { id: '4', identity: 'about_topic:reisen', slot: 'about_topic', review: 'unreviewed' as const, origin: 'model' },
    { id: '5', identity: 'doc_type=letter', slot: 'doc_type', review: 'corrected' as const, origin: 'user' },
  ];

  it('never re-creates rejected facts and never touches confirmed ones', () => {
    const plan = planMerge(
      existing,
      [
        { identity: 'about_topic:steuer', slot: 'about_topic' },
        { identity: 'about_topic:auto', slot: 'about_topic' },
        { identity: 'about_topic:wohnen', slot: 'about_topic' },
        { identity: 'about_topic:gesundheit', slot: 'about_topic' },
        { identity: 'doc_type=invoice', slot: 'doc_type' },
      ],
      { managedSlots: ['about_topic', 'doc_type'] },
    );
    expect(plan.suppressed.map((p) => p.identity)).toEqual(['about_topic:steuer', 'doc_type=invoice']);
    expect(plan.update.map((u) => u.id)).toEqual(['3']);
    expect(plan.insert.map((p) => p.identity)).toEqual(['about_topic:gesundheit']);
    expect(plan.remove).toEqual(['4']);
  });
});

describe('content kind', () => {
  it('classifies by mime then extension', () => {
    expect(contentKindOf('application/pdf', 'x')).toBe('pdf');
    expect(contentKindOf(undefined, 'mail.eml')).toBe('email');
    expect(contentKindOf('application/octet-stream', 'memo.m4a')).toBe('audio');
    expect(contentKindOf(undefined, 'x.zzz')).toBe('unknown');
  });

  it('converts html to text', () => {
    expect(htmlToText('<p>Hallo&nbsp;<b>Welt</b></p><script>x</script><ul><li>a</li></ul>')).toBe('Hallo Welt\n• a');
  });
});
