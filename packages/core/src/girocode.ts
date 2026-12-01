/**
 * GiroCode / EPC QR (EPC069-12, version 002) — scan with any banking app to pre-fill a SEPA
 * transfer. Pure payload builder; rendering happens in the server.
 */

import { isValidIban } from './fields.js';

export interface GiroCodeInput {
  name: string;
  iban: string;
  bic?: string;
  amount?: number;
  /** Unstructured remittance information, max 140 chars. */
  remittance?: string;
}

export class GiroCodeError extends Error {}

export function buildGiroCode(input: GiroCodeInput): string {
  const iban = input.iban.replace(/\s/g, '').toUpperCase();
  if (!isValidIban(iban)) throw new GiroCodeError('invalid IBAN');
  const name = input.name.replace(/\s+/g, ' ').trim().slice(0, 70);
  if (!name) throw new GiroCodeError('beneficiary name required');
  if (input.amount !== undefined && !(input.amount >= 0.01 && input.amount <= 999_999_999.99)) {
    throw new GiroCodeError('amount out of range');
  }
  const bic = (input.bic ?? '').replace(/\s/g, '').toUpperCase();
  if (bic && !/^[A-Z]{6}[A-Z0-9]{2}([A-Z0-9]{3})?$/.test(bic)) throw new GiroCodeError('invalid BIC');
  const lines = [
    'BCD',
    '002',
    '1', // UTF-8
    'SCT',
    bic,
    name,
    iban,
    input.amount !== undefined ? `EUR${input.amount.toFixed(2)}` : '',
    '', // purpose code
    '', // structured creditor reference
    (input.remittance ?? '').replace(/\s+/g, ' ').trim().slice(0, 140),
  ];
  // Trailing empty elements may be omitted.
  while (lines.length > 7 && lines[lines.length - 1] === '') lines.pop();
  const payload = lines.join('\n');
  if (new TextEncoder().encode(payload).length > 331) throw new GiroCodeError('payload too long');
  return payload;
}
