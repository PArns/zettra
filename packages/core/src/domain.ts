/**
 * Life domains (Privat / Arbeit / Verein …): every node belongs to one. The classifier combines
 * votes — mostly from the graph (what domain do the documents of the same organisation, person,
 * e-mail domain or tag have?), plus keyword hints, topic priors and explicit rules.
 */

export interface DomainSeed {
  key: string;
  title: string;
  hints: string[];
  /** Topic keys that make this domain likely. */
  topics: string[];
  /** Fallback when nothing else is known. */
  isDefault?: boolean;
}

export const DEFAULT_DOMAINS: DomainSeed[] = [
  { key: 'privat', title: 'Privat', hints: ['familie', 'urlaub', 'geburtstag', 'privat'], topics: ['wohnen', 'gesundheit', 'familie', 'reisen', 'auto', 'einkauf'], isDefault: true },
  {
    key: 'arbeit',
    title: 'Arbeit',
    hints: ['arbeitgeber', 'projekt', 'meeting', 'besprechung', 'kunde', 'angebot', 'auftrag', 'sprint', 'quartalsbericht', 'dienstreise', 'reisekosten', 'kollege', 'team', 'deadline', 'jira', 'gehaltsabrechnung', 'lohnabrechnung'],
    topics: ['arbeit'],
  },
  { key: 'verein', title: 'Verein', hints: ['verein', 'mitgliedsbeitrag', 'vorstand', 'mitgliederversammlung', 'satzung', 'kassenwart', 'e.v.', 'ehrenamt', 'training'], topics: [] },
];

export type VoteSource = 'rule' | 'neighbor' | 'email_domain' | 'keyword' | 'topic' | 'account' | 'default';

export interface DomainVote {
  domain: string;
  weight: number;
  source: VoteSource;
  reason: string;
}

export interface DomainDecision {
  domain: string;
  confidence: number;
  reasons: string[];
}

/**
 * Aggregates weighted votes. Confidence = share of the winning domain, damped when there is
 * little evidence overall (a single weak hint must not look certain).
 */
export function decideDomain(votes: DomainVote[], fallback = 'privat'): DomainDecision {
  const totals = new Map<string, number>();
  for (const v of votes) totals.set(v.domain, (totals.get(v.domain) ?? 0) + Math.max(0, v.weight));
  const sum = [...totals.values()].reduce((a, b) => a + b, 0);
  if (sum === 0) return { domain: fallback, confidence: 0.35, reasons: ['Standardbereich'] };
  const [domain, score] = [...totals.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]!;
  const share = score / sum;
  const evidence = 1 - Math.exp(-sum / 2); // 0 → 0, 2 → 0.63, 5 → 0.92
  const reasons = votes
    .filter((v) => v.domain === domain)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3)
    .map((v) => v.reason);
  return { domain, confidence: Math.round(Math.min(0.97, share * evidence) * 100) / 100, reasons };
}

/** Keyword and topic-prior votes (cheap, always available). */
export function hintVotes(text: string, topicKeys: string[], domains: Array<Pick<DomainSeed, 'key' | 'hints' | 'topics'>>): DomainVote[] {
  const lower = text.toLowerCase();
  const votes: DomainVote[] = [];
  for (const d of domains) {
    // Whole words plus inflection ("kunde", "kunden") — never compounds ("kundennummer").
    const hits = d.hints.filter((h) => new RegExp(`(?<![\\p{L}])${h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!\\p{L}{3})`, 'u').test(lower));
    if (hits.length) votes.push({ domain: d.key, weight: Math.min(2, 0.6 * hits.length), source: 'keyword', reason: `Stichworte: ${hits.slice(0, 3).join(', ')}` });
    const topics = d.topics.filter((t) => topicKeys.includes(t));
    if (topics.length) votes.push({ domain: d.key, weight: 0.5 * topics.length, source: 'topic', reason: `Thema: ${topics.join(', ')}` });
  }
  return votes;
}

/**
 * Learning constants for life domains — the one place to tune them (pinned by learning.test.ts).
 * - DECISION_HALF_LIFE_DAYS: a user decision counts half after this many days, so a sender whose
 *   newer mails the user files elsewhere moves over without re-filing the old ones (drift).
 * - DECISION_MIN_WEIGHT: an old decision never counts less than this, so a long-established
 *   majority (8 decisions ≥ a year old = 2.0) still outweighs one new outlier (1.0).
 * - GENERIC_SIGNAL_SHARE: a signal whose linked entries have no domain with at least this share is
 *   "generic" (a tag like "rechnung"): a rule from it would overfit, the UI warns.
 * - GUESS_WEIGHT: one machine guess counts this much of a user decision (only when none exists).
 */
export const DOMAIN_LEARNING = {
  DECISION_HALF_LIFE_DAYS: 180,
  DECISION_MIN_WEIGHT: 0.25,
  GENERIC_SIGNAL_SHARE: 0.75,
  GUESS_WEIGHT: 0.3,
} as const;

/** Weight of one user decision of the given age. */
export function decisionWeight(decidedAt: string | Date, now = Date.now()): number {
  const days = Math.max(0, (now - new Date(decidedAt).getTime()) / 86_400_000);
  return Math.max(DOMAIN_LEARNING.DECISION_MIN_WEIGHT, 0.5 ** (days / DOMAIN_LEARNING.DECISION_HALF_LIFE_DAYS));
}

/** A signal spread over several domains (top domain below the generic share of ≥ 3 entries). */
export function isGenericSignal(topCount: number, total: number): boolean {
  return total >= 3 && topCount / total < DOMAIN_LEARNING.GENERIC_SIGNAL_SHARE;
}

export interface DomainEvidence {
  domain: string;
  /** Linked entries the user decided (or confirmed) for this domain. */
  confirmed: number;
  /** Linked entries that only carry a machine guess. */
  unreviewed: number;
  /** When each user decision was made; when given, decisions are weighted by age (drift). */
  decidedAt?: Array<string | Date> | null;
}

/**
 * Turns the domains of entries sharing one signal (a sender, an org, an e-mail domain) into votes.
 * - User decisions outrank guesses: once the user decided any linked entry, guesses are ignored,
 *   so machine output never outvotes the user or reinforces itself into a "rule" (invariant 14).
 * - Decisions fade with age (half-life, with a floor), so newer decisions move a drifting sender.
 * - The strength (capped) is split by share, so 100 confirmations against 3 outliers stay ~97/3
 *   instead of tying at the cap.
 * - The domain of the newest user decision gets a small bonus: on a tie the latest decision wins.
 */
export function evidenceVotes(rows: DomainEvidence[], base = 1, cap = 3, now = Date.now()): Map<string, number> {
  const decided = rows.some((r) => r.confirmed > 0);
  const eff = rows.map((r) => {
    const dates = (r.decidedAt ?? []).filter(Boolean);
    const n = !decided ? DOMAIN_LEARNING.GUESS_WEIGHT * r.unreviewed : dates.length ? dates.reduce((s: number, d) => s + decisionWeight(d, now), 0) : r.confirmed;
    return { domain: r.domain, n, latest: dates.length ? Math.max(...dates.map((d) => new Date(d).getTime())) : 0 };
  });
  const total = eff.reduce((s, r) => s + r.n, 0);
  const out = new Map<string, number>();
  if (total <= 0) return out;
  const strength = Math.min(cap, base * total);
  for (const r of eff) if (r.n > 0) out.set(r.domain, (out.get(r.domain) ?? 0) + (strength * r.n) / total);
  const newest = decided ? eff.filter((r) => r.n > 0 && r.latest > 0).sort((a, b) => b.latest - a.latest)[0] : undefined;
  if (newest && out.size > 1) out.set(newest.domain, out.get(newest.domain)! + 0.1 * strength);
  return out;
}

/** Extracts e-mail domains ("max@firma.de" → "firma.de"), ignoring big freemail providers. */
const FREEMAIL = new Set(['gmail.com', 'googlemail.com', 'gmx.de', 'gmx.net', 'web.de', 't-online.de', 'outlook.com', 'hotmail.com', 'yahoo.com', 'yahoo.de', 'icloud.com', 'me.com', 'posteo.de', 'mailbox.org', 'proton.me', 'protonmail.com', 'freenet.de', 'aol.com']);
/** Freemail providers say nothing about a life domain: never a rule, never a learning signal. */
export function isFreemail(domain: string): boolean {
  return FREEMAIL.has(domain.trim().toLowerCase().replace(/^@/, ''));
}
export function emailDomains(addresses: string[]): string[] {
  return [
    ...new Set(
      addresses
        .map((a) => a.toLowerCase().split('@')[1]?.trim())
        .filter((d): d is string => !!d && !FREEMAIL.has(d)),
    ),
  ];
}
