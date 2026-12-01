import type { Field } from '../api';

const dateFmt = new Intl.DateTimeFormat('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
const relFmt = new Intl.RelativeTimeFormat('de-DE', { numeric: 'auto' });
const numFmt = new Intl.NumberFormat('de-DE', { maximumFractionDigits: 2 });

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '—' : dateFmt.format(d);
}

export function relativeTime(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return '';
  const diff = (new Date(iso).getTime() - now) / 1000;
  const abs = Math.abs(diff);
  if (abs < 60) return relFmt.format(Math.round(diff), 'second');
  if (abs < 3600) return relFmt.format(Math.round(diff / 60), 'minute');
  if (abs < 86400) return relFmt.format(Math.round(diff / 3600), 'hour');
  if (abs < 86400 * 45) return relFmt.format(Math.round(diff / 86400), 'day');
  return formatDate(iso);
}

/** Days from today (local) until `iso`; negative when past. */
export function daysUntil(iso: string): number {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const d = new Date(iso);
  d.setHours(0, 0, 0, 0);
  return Math.round((d.getTime() - today.getTime()) / 86400000);
}

export const FIELD_LABELS: Record<string, string> = {
  doc_type: 'Dokumenttyp',
  document_date: 'Dokumentdatum',
  amount_gross: 'Betrag',
  currency: 'Währung',
  iban: 'IBAN',
  invoice_no: 'Rechnungsnr.',
  invoice_date: 'Rechnungsdatum',
  due_date: 'Fällig am',
  cancel_by: 'Kündbar bis',
  response_deadline: 'Antwortfrist',
  contract_no: 'Vertragsnr.',
  customer_no: 'Kundennr.',
  policy_no: 'Policennr.',
  file_ref: 'Aktenzeichen',
  issuer: 'Aussteller',
  renewal_date: 'Verlängerung',
  recurring_amount: 'Wiederkehrend',
  recurring_interval: 'Intervall',
  monthly_cost: 'Pro Monat',
  contract_start: 'Vertragsbeginn',
  contract_end: 'Vertragsende',
  notice_period: 'Kündigungsfrist',
  renewal_period: 'Verlängerung um',
  appointment: 'Termin',
};

export const DOC_TYPE_LABELS: Record<string, string> = {
  invoice: 'Rechnung',
  contract: 'Vertrag',
  policy: 'Versicherungsschein',
  payslip: 'Lohnabrechnung',
  authority_letter: 'Behördenschreiben',
  statement: 'Kontoauszug',
  receipt: 'Beleg',
  letter: 'Brief',
  note: 'Notiz',
};

export const TYPE_LABELS: Record<string, string> = {
  document: 'Dokument',
  email: 'E-Mail',
  note: 'Notiz',
  person: 'Person',
  topic: 'Thema',
  tag: 'Tag',
  event: 'Termin',
  transcript: 'Transkript',
  case: 'Vorgang',
  task: 'Aufgabe',
  reminder: 'Erinnerung',
  canvas: 'Canvas',
  org: 'Organisation',
  domain: 'Bereich',
};

export const EDGE_LABELS: Record<string, [string, string]> = {
  // [outgoing label, incoming label]
  about_topic: ['Thema', 'Dokumente zum Thema'],
  tagged_with: ['Tag', 'Getaggt'],
  attachment_of: ['Anhang von', 'Anhänge'],
  sender: ['Absender', 'Dokumente & Mails'],
  recipient: ['Empfänger', 'Empfangen'],
  reply_to: ['Antwort auf', 'Antworten'],
  child_of: ['Übergeordnet', 'Unterthemen'],
  mentions: ['Erwähnt', 'Erwähnt in'],
  related: ['Gehört zusammen mit', 'Gehört zusammen mit'],
  in_case: ['Vorgang', 'Gehört dazu'],
  same_entity: ['Identisch mit', 'Identisch mit'],
  in_domain: ['Bereich', 'Einträge im Bereich'],
  due_for: ['Aufgabe zu', 'Aufgaben'],
  invoice_for: ['Rechnung zu', 'Rechnungen'],
  participant: ['Teilnehmer', 'Termine'],
  notes_of: ['Notizen zu', 'Notizen zum Termin'],
  invitation_for: ['Einladung zu', 'Einladungen'],
  derived_from: ['Stammt aus', 'Enthält'],
};

export function edgeLabel(kind: string, direction: 'out' | 'in'): string {
  const l = EDGE_LABELS[kind];
  return l ? l[direction === 'out' ? 0 : 1] : kind;
}

export function fieldValue(f: Pick<Field, 'key' | 'value_text' | 'value_num' | 'value_date'>): string {
  if (f.key === 'doc_type' && f.value_text) return DOC_TYPE_LABELS[f.value_text] ?? f.value_text;
  if (f.value_date) return formatDate(f.value_date);
  if (f.value_num !== null && f.value_num !== undefined) {
    const n = Number(f.value_num);
    return f.key.startsWith('amount') || f.key === 'premium' || f.key === 'monthly_cost' || f.key === 'recurring_amount' ? `${numFmt.format(n)} €` : numFmt.format(n);
  }
  if (f.key === 'iban' && f.value_text) return f.value_text.replace(/(.{4})/g, '$1 ').trim();
  if (f.key === 'recurring_interval' && f.value_text) return ({ month: 'monatlich', quarter: 'vierteljährlich', half_year: 'halbjährlich', year: 'jährlich' } as Record<string, string>)[f.value_text] ?? f.value_text;
  return f.value_text ?? '—';
}

export function greeting(date = new Date()): string {
  const h = date.getHours();
  if (h < 5) return 'Gute Nacht';
  if (h < 11) return 'Guten Morgen';
  if (h < 17) return 'Guten Tag';
  if (h < 22) return 'Guten Abend';
  return 'Gute Nacht';
}

export function confidenceLabel(c: number): string {
  return `${Math.round(c * 100)} %`;
}
