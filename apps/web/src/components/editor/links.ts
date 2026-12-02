import { parseDuePhrase } from '@zettra/core/due';

const NODE_PATH = /^\/(?:n|case)\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?(?:[?#].*)?$/i;

/**
 * The node id of a pasted Zettra link — `https://<this host>/n/<id>`, `/case/<id>` or the bare
 * path — or undefined for anything else (other hosts, text around the link, several lines).
 */
export function parseNodeLink(text: string, origin: string): string | undefined {
  const s = text.trim();
  if (!s || /\s/.test(s)) return undefined;
  let path = s;
  if (/^https?:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      if (u.origin !== origin) return undefined;
      path = u.pathname + u.search + u.hash;
    } catch {
      return undefined;
    }
  }
  return NODE_PATH.exec(path)?.[1]?.toLowerCase();
}

/** Words the `@` picker completes to a date chip, German and English. */
const DATE_WORDS = [
  'heute', 'morgen', 'übermorgen', 'montag', 'dienstag', 'mittwoch', 'donnerstag', 'freitag', 'samstag', 'sonntag',
  'nächste woche', 'ende der woche', 'ende des monats',
  'today', 'tomorrow', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday', 'next week', 'end of month',
];
const fold = (x: string) => x.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue');

/**
 * Date chips the `@` picker offers for what was typed: "mo" → Montag, "15.12." → that day,
 * "in 3 tagen" → three days on. Resolved with the same rules as due phrases on the server
 * (`parseDuePhrase`), against today (`ref`, YYYY-MM-DD). At most two, no duplicates.
 */
export function dateSuggestions(query: string, ref: string): Array<{ phrase: string; date: string }> {
  const q = query.trim().toLowerCase();
  if (q.length < 2) return [];
  const out: Array<{ phrase: string; date: string }> = [];
  const add = (phrase: string) => {
    const date = parseDuePhrase(phrase, ref);
    if (date && !out.some((o) => o.date === date)) out.push({ phrase, date });
  };
  add(q);
  for (const w of DATE_WORDS) if (fold(w).startsWith(fold(q)) && out.length < 2) add(w);
  return out.slice(0, 2);
}
