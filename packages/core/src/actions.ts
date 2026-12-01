/**
 * Paper-to-action (design doc §18 #2): which action does a document require from the user?
 */

export type ActionKind = 'pay' | 'respond' | 'cancel_review' | 'sign' | 'appointment';

export interface DetectedAction {
  kind: ActionKind;
  title: string;
  due?: string;
  confidence: number;
  quote?: string;
}

export interface ActionInput {
  text: string;
  docType?: string | null;
  title?: string | null;
  issuer?: string;
  amount?: number;
  iban?: string;
  dueDate?: string;
  responseDeadline?: string;
  cancelBy?: string;
  /** Dates labelled with "Termin" etc. */
  appointment?: string;
  today?: string;
}

const fmtEur = (n: number) => `${n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;

export function detectActions(input: ActionInput): DetectedAction[] {
  const t = input.text.toLowerCase();
  const today = input.today ?? new Date().toISOString().slice(0, 10);
  const name = input.issuer ?? input.title ?? 'Dokument';
  const out: DetectedAction[] = [];

  const debit = /(lastschrift|wird\s+(?:von\s+ihrem\s+konto\s+)?abgebucht|bereits\s+bezahlt|betrag\s+wurde\s+beglichen|abbuchung|einzug)/.exec(t);
  const payHint = /(zahlbar|bitte\s+überweisen|zahlungsziel|fällig|zu\s+zahlen|überweisen\s+sie)/.exec(t);
  if (input.amount && input.amount > 0 && !debit && (input.docType === 'invoice' || payHint) && (input.iban || input.dueDate)) {
    out.push({
      kind: 'pay',
      title: `${name} bezahlen: ${fmtEur(input.amount)}`,
      ...(input.dueDate ? { due: input.dueDate } : {}),
      confidence: input.iban && input.dueDate ? 0.8 : 0.6,
      ...(payHint ? { quote: payHint[0] } : {}),
    });
  }

  const respondHint = /(einspruch|widerspruch|stellungnahme|rückmeldung|bitte\s+(?:teilen|senden|reichen)\s+sie|äußern\s+sie\s+sich|anhörung)/.exec(t);
  const respondDue = input.responseDeadline ?? (respondHint || input.docType === 'authority_letter' ? input.dueDate : undefined);
  if (respondDue && (respondHint || input.docType === 'authority_letter')) {
    out.push({
      kind: 'respond',
      title: `Auf „${input.title ?? name}“ reagieren`,
      due: respondDue,
      confidence: respondHint ? 0.7 : 0.5,
      ...(respondHint ? { quote: respondHint[0] } : {}),
    });
  }

  if (input.cancelBy && input.cancelBy >= today) {
    out.push({ kind: 'cancel_review', title: `${name}: kündigen oder behalten?`, due: input.cancelBy, confidence: 0.75 });
  }

  const sign = /(bitte\s+[^.\n]{0,60}(?:unterschrieben|unterschreiben|unterzeichnet|unterzeichnen)|unterschrift\s+erforderlich|unterschrieben\s+zurück)/.exec(t);
  if (sign) out.push({ kind: 'sign', title: `„${input.title ?? name}“ unterschreiben`, confidence: 0.65, quote: sign[0] });

  if (input.appointment && input.appointment >= today) {
    out.push({ kind: 'appointment', title: `Termin: ${input.title ?? name}`, due: input.appointment, confidence: 0.6 });
  }
  return out;
}

/** Finds a date announced as appointment ("Termin am 15.12.2026", "Termin wäre am …"). */
export function findAppointment(text: string): string | undefined {
  const m = /termin(?:\s+(?:wäre|ist|am|für|vereinbart))*[^\d\n]{0,20}(\d{1,2})\.(\d{1,2})\.(\d{4})/iu.exec(text);
  if (!m) return undefined;
  const iso = `${m[3]}-${m[2]!.padStart(2, '0')}-${m[1]!.padStart(2, '0')}`;
  return Number.isNaN(Date.parse(iso)) ? undefined : iso;
}
