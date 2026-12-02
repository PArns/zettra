import { useSyncExternalStore } from 'react';

/** The look: dark (the default), light, or following the operating system. */
export const THEMES = ['dark', 'light', 'system'] as const;
export type Theme = (typeof THEMES)[number];

const STORAGE_KEY = 'zettra.theme';
const osDark = typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
osDark?.addEventListener?.('change', notify);

/** The chosen theme, as `public/theme.js` set it on `<html data-theme>` before first paint. */
export function currentTheme(): Theme {
  const t = typeof document !== 'undefined' ? document.documentElement.dataset.theme : undefined;
  return t === 'light' || t === 'system' ? t : 'dark';
}

/** Whether the page is dark right now ("system" follows the OS). */
export function isDark(): boolean {
  const t = currentTheme();
  return t === 'dark' || (t === 'system' && !!osDark?.matches);
}

/** Same steps as `public/theme.js`: the CSS keys off `data-theme`, the rest is browser chrome. */
function applyTheme(theme: Theme) {
  const root = document.documentElement;
  root.dataset.theme = theme;
  root.style.colorScheme = theme === 'system' ? 'light dark' : theme;
  document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]').forEach((m) => {
    m.content = theme === 'dark' || (theme === 'system' && m.media.includes('dark')) ? '#0b1424' : '#eef6fb';
  });
}

/** Switches and remembers the theme in this browser (the account copy is saved by the caller). */
export function setTheme(theme: Theme) {
  try {
    localStorage.setItem(STORAGE_KEY, theme);
  } catch {
    /* private mode */
  }
  applyTheme(theme);
  notify();
}

const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};

/** The chosen theme and whether it resolves to dark; re-renders on a switch or an OS change. */
export function useTheme(): { theme: Theme; dark: boolean } {
  return { theme: useSyncExternalStore(subscribe, currentTheme), dark: useSyncExternalStore(subscribe, isDark) };
}
