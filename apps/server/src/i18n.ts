import { fmtDay, fmtMoney, intlTag, type Locale } from '@zettra/core';

/**
 * Server-generated sentences (briefing, Ask answers, e-mail note titles) in German and English.
 * German is the source; the English catalog is typed against it so nothing can go missing.
 */
const de = {
  hello: (h: number): string => (h < 11 ? 'Guten Morgen' : h < 17 ? 'Hallo' : 'Guten Abend'),
  todayIs: (day: string) => `Heute ist ${day}.`,
  eventsToday: (n: number, list: string) => `Heute ${n === 1 ? 'hast du einen Termin' : `hast du ${n} Termine`}: ${list}.`,
  overdue: (n: number, list: string) => `Überfällig ${n === 1 ? 'ist' : 'sind'} ${n}: ${list}.`,
  dueToday: (list: string) => `Heute fällig: ${list}.`,
  thisWeek: (list: string, more: number) => `Diese Woche steht an: ${list}${more > 0 ? ` und ${more} weitere` : ''}.`,
  nothingDue: () => 'Diese Woche ist nichts fällig.',
  cancelWindow: (name: string, daysLeft: number, day: string) => `${name} kannst du noch ${daysLeft === 0 ? 'heute' : `${daysLeft} Tage`} kündigen, bis zum ${day}.`,
  aContract: () => 'Ein Vertrag',
  fixedCosts: (amount: string) => `Deine erkannten Fixkosten liegen bei ${amount} im Monat.`,
  newItems: (n: number) => `Seit gestern ${n === 1 ? 'ist ein neuer Eingang' : `sind ${n} neue Eingänge`} dazugekommen.`,
  newLinks: () => 'Ich habe neue Verknüpfungen gefunden – schau kurz drüber, ob sie stimmen.',

  nothingOpen: () => 'Aktuell steht nichts an. 🎉',
  overdueSince: (day: string) => `überfällig seit ${day}`,
  until: (day: string) => `bis ${day}`,
  noDate: () => 'ohne Datum',
  noFixedCosts: () => 'Ich habe noch keine wiederkehrenden Kosten erkannt.',
  fixedCostsAnswer: (month: string, year: string) => `Deine erkannten Fixkosten: ${month} im Monat (${year} im Jahr).`,
  perMonth: () => '/Monat',
  noContracts: () => 'Ich habe noch keine Verträge mit Laufzeit oder Kündigungsfrist erkannt.',
  cancellableUntil: (day: string, daysLeft: number | null) => `kündbar bis ${day}${daysLeft !== null && daysLeft >= 0 ? ` (noch ${daysLeft} Tage)` : ''}`,
  noticePeriod: (p: string) => `Kündigungsfrist ${p}`,
  termFound: () => 'Laufzeit erkannt',
  noAmounts: () => 'Dazu habe ich keine Beträge in deinen Dokumenten gefunden.',
  sum: (total: string, n: number, year?: number) => `Summe: ${total} aus ${n} ${n === 1 ? 'Dokument' : 'Dokumenten'}${year ? ` in ${year}` : ''}.`,
  andMore: (n: number) => `… und ${n} weitere`,
  document: () => 'Dokument',
  contract: () => 'Vertrag',
  nothingFound: () => 'Dazu habe ich in deinen Unterlagen nichts gefunden.',
  noClearPassage: () => 'Ich habe passende Dokumente gefunden, aber keine eindeutige Stelle. Schau in die Quellen:',
  notesFor: (title: string) => `Notizen: ${title}`,
  event: () => 'Termin',
  meetingOn: (day: string) => `Meeting am ${day}`,
  remembered: (text: string) => `Gemerkt: ${text}`,
  alreadyKnew: (text: string) => `Weiß ich schon: ${text}`,
  forgot: (text: string) => `Vergessen: ${text}`,
  nothingToForget: () => 'Dazu habe ich mir nichts gemerkt.',
  forgetWhich: () => 'Das passt auf mehreres. Welche Erinnerung soll ich vergessen?',
  recallNone: () => 'Dazu habe ich mir noch nichts gemerkt.',
  recallIntro: (about: string | null) => (about ? `Das weiß ich über ${about}:` : 'Das habe ich mir gemerkt:'),
  unconfirmed: () => '(noch nicht bestätigt)',
};

export type Messages = typeof de;

const en: Messages = {
  hello: (h) => (h < 11 ? 'Good morning' : h < 17 ? 'Hello' : 'Good evening'),
  todayIs: (day) => `Today is ${day}.`,
  eventsToday: (n, list) => `Today you have ${n === 1 ? 'one appointment' : `${n} appointments`}: ${list}.`,
  overdue: (n, list) => `${n} ${n === 1 ? 'item is' : 'items are'} overdue: ${list}.`,
  dueToday: (list) => `Due today: ${list}.`,
  thisWeek: (list, more) => `Coming up this week: ${list}${more > 0 ? ` and ${more} more` : ''}.`,
  nothingDue: () => 'Nothing is due this week.',
  cancelWindow: (name, daysLeft, day) => `You can still cancel ${name} ${daysLeft === 0 ? 'today' : `for ${daysLeft} days`}, until ${day}.`,
  aContract: () => 'A contract',
  fixedCosts: (amount) => `Your detected fixed costs are ${amount} per month.`,
  newItems: (n) => `${n === 1 ? 'One new item has' : `${n} new items have`} arrived since yesterday.`,
  newLinks: () => 'I found new connections – take a quick look whether they are right.',

  nothingOpen: () => 'Nothing to do right now. 🎉',
  overdueSince: (day) => `overdue since ${day}`,
  until: (day) => `by ${day}`,
  noDate: () => 'no date',
  noFixedCosts: () => "I haven't detected any recurring costs yet.",
  fixedCostsAnswer: (month, year) => `Your detected fixed costs: ${month} per month (${year} per year).`,
  perMonth: () => '/month',
  noContracts: () => "I haven't detected any contracts with a term or notice period yet.",
  cancellableUntil: (day, daysLeft) => `cancellable until ${day}${daysLeft !== null && daysLeft >= 0 ? ` (${daysLeft} days left)` : ''}`,
  noticePeriod: (p) => `notice period ${p}`,
  termFound: () => 'term detected',
  noAmounts: () => "I couldn't find any amounts for that in your documents.",
  sum: (total, n, year) => `Total: ${total} from ${n} ${n === 1 ? 'document' : 'documents'}${year ? ` in ${year}` : ''}.`,
  andMore: (n) => `… and ${n} more`,
  document: () => 'Document',
  contract: () => 'Contract',
  nothingFound: () => "I couldn't find anything about that in your documents.",
  noClearPassage: () => 'I found matching documents but no clear passage. Have a look at the sources:',
  notesFor: (title) => `Notes: ${title}`,
  event: () => 'Appointment',
  meetingOn: (day) => `Meeting on ${day}`,
  remembered: (text) => `Noted: ${text}`,
  alreadyKnew: (text) => `I already knew: ${text}`,
  forgot: (text) => `Forgotten: ${text}`,
  nothingToForget: () => "I haven't noted anything like that.",
  forgetWhich: () => 'That matches several things. Which memory should I forget?',
  recallNone: () => "I haven't noted anything about that yet.",
  recallIntro: (about) => (about ? `What I know about ${about}:` : "What I've noted:"),
  unconfirmed: () => '(not confirmed yet)',
};

export const messages = (locale: Locale): Messages => (locale === 'en' ? en : de);

/** Formatting helpers bound to a locale; amounts are spelled out for reading aloud in the brief. */
export function formats(locale: Locale) {
  return {
    money: (n: number) => fmtMoney(n, locale),
    day: (iso: string) => fmtDay(iso, locale),
    longDay: (iso: string) =>
      new Date(`${iso.slice(0, 10)}T12:00:00Z`).toLocaleDateString(intlTag(locale), { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }),
    time: (iso: string) => new Date(iso).toLocaleTimeString(intlTag(locale), { hour: '2-digit', minute: '2-digit' }),
  };
}
