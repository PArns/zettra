/**
 * Default taxonomy seeded per tenant (design doc §5.4) plus keyword hints used by the
 * heuristic classifier when no LLM is configured. Hints are lower-case substrings.
 */

export interface TopicSeed {
  key: string;
  title: string;
  parent?: string;
  hints: string[];
}

export const DEFAULT_TOPICS: TopicSeed[] = [
  { key: 'finanzen', title: 'Finanzen', hints: ['kontoauszug', 'bank', 'überweisung', 'iban', 'depot', 'kredit', 'darlehen'] },
  { key: 'steuer', title: 'Steuer', hints: ['finanzamt', 'steuer', 'steuerbescheid', 'lohnsteuer', 'einkommensteuer', 'elster', 'steuer-id'] },
  { key: 'versicherung', title: 'Versicherung', hints: ['versicherung', 'police', 'versicherungsschein', 'versicherungsnummer', 'beitragsrechnung', 'schadensmeldung'] },
  { key: 'versicherung-kfz', title: 'KFZ-Versicherung', parent: 'versicherung', hints: ['kfz-versicherung', 'kfz versicherung', 'teilkasko', 'vollkasko', 'schadenfreiheitsklasse'] },
  { key: 'versicherung-kranken', title: 'Krankenversicherung', parent: 'versicherung', hints: ['krankenkasse', 'krankenversicherung', 'aok', 'techniker krankenkasse'] },
  { key: 'auto', title: 'Auto', hints: ['fahrzeug', 'kfz', 'kennzeichen', 'werkstatt', 'tüv', 'hauptuntersuchung', 'zulassung', 'inspektion'] },
  { key: 'wohnen', title: 'Wohnen', hints: ['miete', 'mietvertrag', 'vermieter', 'nebenkosten', 'betriebskosten', 'hausverwaltung', 'strom', 'gas', 'heizung'] },
  { key: 'gesundheit', title: 'Gesundheit', hints: ['arzt', 'praxis', 'rezept', 'befund', 'diagnose', 'krankenhaus', 'apotheke', 'attest'] },
  { key: 'arbeit', title: 'Arbeit', hints: ['arbeitgeber', 'gehalt', 'lohnabrechnung', 'gehaltsabrechnung', 'arbeitsvertrag', 'urlaubsantrag'] },
  { key: 'vertraege', title: 'Verträge', hints: ['vertrag', 'kündigung', 'laufzeit', 'mindestlaufzeit', 'vertragsnummer', 'abonnement'] },
  { key: 'telekommunikation', title: 'Telekommunikation', parent: 'vertraege', hints: ['mobilfunk', 'telekom', 'vodafone', 'o2', 'internet', 'dsl', 'glasfaser', 'rufnummer'] },
  { key: 'behoerden', title: 'Behörden', hints: ['amt', 'behörde', 'aktenzeichen', 'bescheid', 'bürgeramt', 'stadtverwaltung', 'rundfunkbeitrag'] },
  { key: 'einkauf', title: 'Einkäufe', hints: ['bestellung', 'lieferschein', 'quittung', 'kassenbon', 'garantie', 'gewährleistung'] },
  { key: 'reisen', title: 'Reisen', hints: ['buchung', 'flug', 'hotel', 'reise', 'boarding', 'bahn', 'ticket'] },
  { key: 'familie', title: 'Familie', hints: ['kita', 'schule', 'kindergeld', 'elterngeld', 'geburtsurkunde'] },
];

export interface DocTypeSeed {
  key: string;
  title: string;
  hints: string[];
  /** Field keys extracted for this type (design doc §5.6). */
  fields: string[];
}

export const DOC_TYPES: DocTypeSeed[] = [
  { key: 'invoice', title: 'Rechnung', hints: ['rechnung', 'rechnungsnummer', 'invoice', 'zahlbar', 'mwst', 'ust.', 'gesamtbetrag'], fields: ['issuer', 'invoice_no', 'invoice_date', 'due_date', 'amount_gross', 'currency', 'iban'] },
  { key: 'contract', title: 'Vertrag', hints: ['vertrag', 'vertragsbeginn', 'laufzeit', 'kündigungsfrist', 'vertragspartner'], fields: ['parties', 'contract_no', 'start', 'end', 'notice_period', 'monthly_cost'] },
  { key: 'policy', title: 'Versicherungsschein', hints: ['versicherungsschein', 'police', 'versicherungsnehmer', 'deckung'], fields: ['insurer', 'policy_no', 'premium', 'renewal_date'] },
  { key: 'payslip', title: 'Lohnabrechnung', hints: ['lohnabrechnung', 'gehaltsabrechnung', 'brutto', 'netto', 'sozialversicherung'], fields: ['employer', 'period', 'gross', 'net'] },
  { key: 'authority_letter', title: 'Behördenschreiben', hints: ['aktenzeichen', 'bescheid', 'rechtsbehelfsbelehrung', 'widerspruch'], fields: ['authority', 'file_ref', 'response_deadline'] },
  { key: 'statement', title: 'Kontoauszug', hints: ['kontoauszug', 'saldo', 'buchungstag', 'kontostand'], fields: ['bank', 'period', 'balance'] },
  { key: 'receipt', title: 'Beleg', hints: ['kassenbon', 'quittung', 'beleg', 'bar bezahlt'], fields: ['issuer', 'amount_gross', 'date'] },
  { key: 'letter', title: 'Brief', hints: ['sehr geehrte', 'mit freundlichen grüßen', 'betreff'], fields: [] },
  { key: 'note', title: 'Notiz', hints: [], fields: [] },
];

export interface HintMatch {
  key: string;
  /** 0..1, grows with distinct hint hits, capped below 1 (heuristics are never certain). */
  confidence: number;
  hits: string[];
}

/** Scores keys by distinct keyword hits in `text`. Pure and deterministic. */
export function matchHints(
  text: string,
  entries: Array<{ key: string; hints: string[] }>,
  minHits = 1,
): HintMatch[] {
  const haystack = text.toLowerCase();
  const out: HintMatch[] = [];
  for (const e of entries) {
    // Hints must start a word: "amt" matches "Amt" / "Amtsgericht", never "Gesamtbetrag".
    const hits = e.hints.filter((h) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegex(h)}`, 'u').test(haystack));
    if (hits.length >= minHits) {
      out.push({ key: e.key, hits, confidence: Math.min(0.9, 0.35 + 0.15 * hits.length) });
    }
  }
  return out.sort((a, b) => b.confidence - a.confidence || a.key.localeCompare(b.key));
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Words of a description that say nothing about what belongs to a tag.
const DESC_STOP = new Set(
  ('alle alles andere anderen auch aber dabei damit dass diese dieser dieses einer eines einem einen etwa für fuer gehören gehoeren ' +
    'immer jede jeder jedes keine meine meiner meinen mit ohne oder sowie sonstige sonstiges unter vom von wenn werden wird zum zur ' +
    'about other their there these those which with from into only also such ' +
    // Words every second letter has: they say nothing about which tag a document belongs to.
    'rechnung rechnungen zahlung zahlungen betrag beträge gesamtbetrag kosten dokument dokumente schreiben briefe ' +
    'mitteilung information kunde kunden datum vertrag verträge beleg belege quittung quittungen bescheid bescheide ' +
    'invoice invoices payment amount letter letters document documents').split(' '),
);

/**
 * Keyword hints from a tag's user-written description (and its name), for the model-free path:
 * words of five letters or more, plural/inflection endings cut so a hint matches the word's forms
 * as a prefix ("Zahnärzten" → "zahnärzt" finds "Zahnärzte"). Pure.
 */
export function descriptionHints(name: string, description: string): string[] {
  const words = `${name} ${description}`.toLowerCase().split(/[^\p{L}\p{N}-]+/u);
  const out = new Set<string>();
  for (const w of words) {
    if (w.length < 5 || DESC_STOP.has(w) || /^\d+$/.test(w)) continue;
    const stem = w.length > 6 ? w.replace(/(en|n|e|s)$/, '') : w;
    if (DESC_STOP.has(stem)) continue;
    out.add(stem);
  }
  return [...out];
}

/** Two distinct description hints in the text: conservative, it only ever suggests (unreviewed). */
export const DESCRIPTION_MIN_HITS = 2;
