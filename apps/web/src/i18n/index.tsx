import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import { de } from './de';
import { en } from './en';
import type { Messages, Plural } from './types';

export type { Messages } from './types';

/** The UI languages. A new one needs a catalog that satisfies `Messages` and an entry here. */
export const LOCALES = ['de', 'en'] as const;
export type Locale = (typeof LOCALES)[number];

const CATALOGS: Record<Locale, Messages> = { de, en };
const STORAGE_KEY = 'zettra.locale';

/** Every dotted path in the catalog that ends at a string or a plural. */
type Paths<T, Prefix extends string = ''> = {
  [K in keyof T & string]: T[K] extends string | Plural ? `${Prefix}${K}` : Paths<T[K], `${Prefix}${K}.`>;
}[keyof T & string];
export type MessageKey = Paths<Messages>;
export type Vars = Record<string, string | number>;

function detectLocale(): Locale {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored && (LOCALES as readonly string[]).includes(stored)) return stored as Locale;
  } catch {
    /* storage blocked */
  }
  return browserLocale();
}

/** The browser's language, used when the user has not chosen one. */
export function browserLocale(): Locale {
  const nav = typeof navigator !== 'undefined' ? navigator.language : 'en';
  return nav.toLowerCase().startsWith('de') ? 'de' : 'en';
}

/** BCP 47 tag for `Intl`: German is de-DE; English follows the browser (en-US) and defaults to en-GB. */
function intlTagFor(locale: Locale): string {
  if (locale === 'de') return 'de-DE';
  const nav = typeof navigator !== 'undefined' ? navigator.languages ?? [navigator.language] : [];
  return nav.find((l) => /^en-/i.test(l)) ?? 'en-GB';
}

// Module state, so plain functions (formatters, toasts fired from callbacks) translate too. The
// provider writes it during render, before any child reads it.
let active: Locale = detectLocale();
let activeTag = intlTagFor(active);

/** The active UI locale. */
export function currentLocale(): Locale {
  return active;
}

/** The active locale as an `Intl` tag (de-DE, en-GB, en-US). */
export function intlLocale(): string {
  return activeTag;
}

function resolve(locale: Locale, path: string): string | Plural | undefined {
  let node: unknown = CATALOGS[locale];
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null) return undefined;
    node = (node as Record<string, unknown>)[segment];
  }
  if (typeof node === 'string') return node;
  if (typeof node === 'object' && node !== null && 'other' in node) return node as Plural;
  return undefined;
}

const pluralRules = new Map<string, Intl.PluralRules>();
function pluralCategory(tag: string, n: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(tag);
  if (!rules) {
    rules = new Intl.PluralRules(tag);
    pluralRules.set(tag, rules);
  }
  return rules.select(n);
}

function interpolate(text: string, vars: Vars | undefined): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (match, name: string) => {
    const value = vars[name];
    if (value === undefined) return match;
    return typeof value === 'number' ? new Intl.NumberFormat(activeTag).format(value) : value;
  });
}

function render(locale: Locale, key: string, vars?: Vars): string {
  const entry = resolve(locale, key) ?? (locale !== 'en' ? resolve('en', key) : undefined);
  if (entry === undefined) return key;
  if (typeof entry === 'string') return interpolate(entry, vars);
  const count = Number(vars?.count ?? 0);
  const form = count === 0 && entry.zero !== undefined ? entry.zero : entry[pluralCategory(intlTagFor(locale), count) as keyof Plural] ?? entry.other;
  return interpolate(form, vars);
}

/** Translate with the active locale. `{name}` is replaced from `vars`; a plural entry picks its form from `vars.count`. */
export function t(key: MessageKey, vars?: Vars): string {
  return render(active, key, vars);
}

/**
 * Looks up a key built at runtime (`types.${type}`): the translation, or undefined when the
 * catalog has none, so the caller can fall back to the raw value from the server.
 */
export function lookup(key: string, vars?: Vars): string | undefined {
  return resolve(active, key) === undefined ? undefined : render(active, key, vars);
}

interface I18nState {
  locale: Locale;
  setLocale: (locale: Locale) => void;
  t: typeof t;
}

const Ctx = createContext<I18nState>({ locale: active, setLocale: () => {}, t });

/** Holds the UI language, persists the choice and keeps `<html lang>` in step. */
export function I18nProvider({ children }: { children: ReactNode }) {
  const [locale, setLocaleState] = useState<Locale>(active);
  if (active !== locale) {
    active = locale;
    activeTag = intlTagFor(locale);
  }
  if (typeof document !== 'undefined') document.documentElement.lang = locale;
  const setLocale = useCallback((next: Locale) => {
    try {
      localStorage.setItem(STORAGE_KEY, next);
    } catch {
      /* private mode */
    }
    setLocaleState(next);
  }, []);
  // A fresh `t` per locale, so memoised children that depend on it re-render on a switch.
  const value = useMemo<I18nState>(() => ({ locale, setLocale, t: (key, vars) => render(locale, key, vars) }), [locale, setLocale]);
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

/** The translate function of the active locale; re-renders the component on a language switch. */
export function useT(): typeof t {
  return useContext(Ctx).t;
}

/** Locale, setter and `t` together, for the language switch. */
export function useI18n(): I18nState {
  return useContext(Ctx);
}
