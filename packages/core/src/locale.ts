/**
 * Server-generated text in the user's language (de/en). Generated strings that are stored (task
 * titles) keep their parameters so they can be rendered per request; anything the user edited is
 * shown as written.
 */
export const LOCALES = ['de', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

/** From an explicit header value or an Accept-Language list; German is the default. */
export function resolveLocale(...candidates: Array<string | null | undefined>): Locale {
  for (const c of candidates) {
    if (!c) continue;
    for (const part of c.split(',')) {
      const tag = part.trim().slice(0, 2).toLowerCase();
      if (tag === 'de' || tag === 'en') return tag;
    }
  }
  return 'de';
}

export const intlTag = (locale: Locale) => (locale === 'de' ? 'de-DE' : 'en-GB');

export function fmtMoney(n: number, locale: Locale, currency = 'EUR'): string {
  // Plain spaces: these strings are stored, compared and read aloud.
  return new Intl.NumberFormat(intlTag(locale), { style: 'currency', currency }).format(n).replace(/[\u00a0\u202f]/g, ' ');
}

export function fmtDay(isoDate: string, locale: Locale): string {
  const d = new Date(`${isoDate.slice(0, 10)}T12:00:00Z`);
  return new Intl.DateTimeFormat(intlTag(locale), { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' }).format(d);
}

export type ActionTitleKind = 'pay' | 'respond' | 'cancel_review' | 'sign' | 'appointment' | 'price_change';

export interface ActionTitleParams {
  /** Issuer or document title. */
  name: string;
  /** Document title (for "respond", "sign", "appointment"). */
  subject?: string;
  amount?: number;
  /** Price change: old and new price. */
  from?: number;
  to?: number;
}

export function actionTitle(kind: ActionTitleKind, p: ActionTitleParams, locale: Locale): string {
  const subject = p.subject ?? p.name;
  if (locale === 'en') {
    switch (kind) {
      case 'pay':
        return `Pay ${p.name}: ${fmtMoney(p.amount ?? 0, locale)}`;
      case 'respond':
        return `Respond to “${subject}”`;
      case 'cancel_review':
        return `${p.name}: cancel or keep?`;
      case 'sign':
        return `Sign “${subject}”`;
      case 'appointment':
        return `Appointment: ${subject}`;
      case 'price_change':
        return `${p.name}: price ${(p.to ?? 0) >= (p.from ?? 0) ? 'rises' : 'falls'} ${fmtMoney(p.from ?? 0, locale)} → ${fmtMoney(p.to ?? 0, locale)} – keep or cancel?`;
    }
  }
  switch (kind) {
    case 'pay':
      return `${p.name} bezahlen: ${fmtMoney(p.amount ?? 0, locale)}`;
    case 'respond':
      return `Auf „${subject}“ reagieren`;
    case 'cancel_review':
      return `${p.name}: kündigen oder behalten?`;
    case 'sign':
      return `„${subject}“ unterschreiben`;
    case 'appointment':
      return `Termin: ${subject}`;
    case 'price_change':
      return `${p.name}: Preis ${(p.to ?? 0) >= (p.from ?? 0) ? 'steigt' : 'sinkt'} ${fmtMoney(p.from ?? 0, locale)} → ${fmtMoney(p.to ?? 0, locale)} – behalten oder kündigen?`;
  }
}

/** Titles of the built-in domains and topics; a title the user changed is kept as is. */
const BUILTIN_TITLES: Record<string, { de: string; en: string }> = {
  privat: { de: 'Privat', en: 'Private' },
  arbeit: { de: 'Arbeit', en: 'Work' },
  verein: { de: 'Verein', en: 'Club' },
  steuer: { de: 'Steuer', en: 'Taxes' },
  versicherung: { de: 'Versicherung', en: 'Insurance' },
  vertraege: { de: 'Verträge', en: 'Contracts' },
  wohnen: { de: 'Wohnen', en: 'Housing' },
  finanzen: { de: 'Finanzen', en: 'Finance' },
  behoerden: { de: 'Behörden', en: 'Authorities' },
  gesundheit: { de: 'Gesundheit', en: 'Health' },
  familie: { de: 'Familie', en: 'Family' },
  reisen: { de: 'Reisen', en: 'Travel' },
  auto: { de: 'Auto', en: 'Car' },
  einkauf: { de: 'Einkäufe', en: 'Shopping' },
  'versicherung-kfz': { de: 'KFZ-Versicherung', en: 'Car insurance' },
  'versicherung-kranken': { de: 'Krankenversicherung', en: 'Health insurance' },
  telekommunikation: { de: 'Telekommunikation', en: 'Telecoms' },
};

export function builtinTitle(key: string | null | undefined, stored: string | null, locale: Locale): string | null {
  const t = key ? BUILTIN_TITLES[key] : undefined;
  if (!t || stored !== t.de) return stored;
  return t[locale];
}
