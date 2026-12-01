import type { de } from './de';

/** A message with plural forms, chosen by `Intl.PluralRules` from `vars.count`; `zero` wins for 0. */
export interface Plural {
  zero?: string;
  one?: string;
  two?: string;
  few?: string;
  many?: string;
  other: string;
}

/** A catalog tree: namespaces down to strings and plurals. */
export interface Catalog {
  [key: string]: string | Plural | Catalog;
}

/**
 * The shape every catalog has: German is the source language, so its keys are the contract and
 * `en.ts` is typed against them (a missing or extra key fails `tsc`).
 */
export type Messages = typeof de;
