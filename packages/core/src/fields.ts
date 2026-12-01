/**
 * Heuristic structured-field extraction (amounts, IBAN, reference numbers).
 * Fallback for when no LLM is configured; every hit carries its evidence offset.
 */

export interface FieldHit {
  key: string;
  valueText?: string;
  valueNum?: number;
  valueDate?: string;
  confidence: number;
  evidence: { index: number; quote: string };
}

/** Parses German (`1.234,56`) and English (`1,234.56`) amounts. */
export function parseAmount(raw: string): number | null {
  const s = raw.replace(/\s|€|EUR/gi, '');
  if (!/^\d[\d.,]*$/.test(s)) return null;
  const lastComma = s.lastIndexOf(',');
  const lastDot = s.lastIndexOf('.');
  let normalized: string;
  if (lastComma > lastDot) normalized = s.replace(/\./g, '').replace(',', '.');
  else normalized = s.replace(/,/g, '');
  const n = Number(normalized);
  return Number.isFinite(n) ? n : null;
}

/** ISO 13616 mod-97 check. */
export function isValidIban(iban: string): boolean {
  const s = iban.replace(/\s/g, '').toUpperCase();
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return false;
  const rearranged = s.slice(4) + s.slice(0, 4);
  let remainder = 0;
  for (const ch of rearranged) {
    const v = ch >= 'A' && ch <= 'Z' ? (ch.charCodeAt(0) - 55).toString() : ch;
    for (const d of v) remainder = (remainder * 10 + Number(d)) % 97;
  }
  return remainder === 1;
}

// The amount must not be part of a date ("zu zahlen bis 06.12.2026" is not 6.12 €).
const TOTAL_LABELS = /(gesamtbetrag|rechnungsbetrag|gesamtsumme|zu zahlen|endbetrag|summe|total|betrag)[^\d\n]{0,25}(?<![\d.])(\d{1,3}(?:[.\s]\d{3})*(?:,\d{2})|\d+(?:,\d{2})|\d{1,3}(?:,\d{3})*(?:\.\d{2}))(?![\d.,]*\d)\s*(€|eur)?/gi;
const IBAN_RE = /\b([A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,4})?)\b/g;
const REF_RE = /(rechnungs-?nr\.?|rechnungsnummer|vertragsnummer|vertrags-?nr\.?|kundennummer|kunden-?nr\.?|aktenzeichen|policennummer|versicherungsnummer)\s*[:.]?\s*([A-Z0-9][A-Z0-9\-/.]{3,30})/gi;

const REF_KEYS: Record<string, string> = {
  rechnungsnr: 'invoice_no',
  'rechnungs-nr': 'invoice_no',
  rechnungsnummer: 'invoice_no',
  vertragsnummer: 'contract_no',
  vertragsnr: 'contract_no',
  'vertrags-nr': 'contract_no',
  kundennummer: 'customer_no',
  kundennr: 'customer_no',
  'kunden-nr': 'customer_no',
  aktenzeichen: 'file_ref',
  policennummer: 'policy_no',
  versicherungsnummer: 'policy_no',
};

export function extractFields(text: string): FieldHit[] {
  const out: FieldHit[] = [];

  let bestTotal: FieldHit | undefined;
  for (const m of text.matchAll(TOTAL_LABELS)) {
    const value = parseAmount(m[2]!);
    if (value === null) continue;
    const label = m[1]!.toLowerCase();
    const confidence = label === 'summe' || label === 'betrag' || label === 'total' ? 0.5 : 0.7;
    // Later "Gesamtbetrag" lines usually win over intermediate sums.
    if (!bestTotal || confidence >= bestTotal.confidence) {
      bestTotal = {
        key: 'amount_gross',
        valueNum: value,
        confidence,
        evidence: { index: m.index, quote: m[0].trim() },
      };
    }
  }
  if (bestTotal) {
    out.push(bestTotal);
    out.push({ key: 'currency', valueText: 'EUR', confidence: 0.6, evidence: bestTotal.evidence });
  }

  const seenIban = new Set<string>();
  for (const m of text.matchAll(IBAN_RE)) {
    const iban = m[1]!.replace(/\s/g, '');
    if (seenIban.has(iban) || !isValidIban(iban)) continue;
    seenIban.add(iban);
    out.push({ key: 'iban', valueText: iban, confidence: 0.95, evidence: { index: m.index, quote: m[0] } });
  }

  const seenRef = new Set<string>();
  for (const m of text.matchAll(REF_RE)) {
    const label = m[1]!.toLowerCase().replace(/\.$/, '').replace(/\.$/, '');
    const key = REF_KEYS[label.replace(/\./g, '')] ?? REF_KEYS[label];
    if (!key || seenRef.has(key)) continue;
    seenRef.add(key);
    out.push({ key, valueText: m[2]!.replace(/[.]$/, ''), confidence: 0.75, evidence: { index: m.index, quote: m[0] } });
  }
  return out;
}
