/**
 * Keyboard plumbing shared by every page: one guard for single-key shortcuts, one chord matcher
 * ("g d"), roving focus for lists, menus and tracks, and Enter-to-submit for fields outside a
 * <form>. Pure where possible, so it is unit-tested without a DOM.
 */

/** The parts of a KeyboardEvent the helpers read (a real event fits, and so does a test object). */
export interface KeyLike {
  key: string;
  metaKey?: boolean;
  ctrlKey?: boolean;
  altKey?: boolean;
  shiftKey?: boolean;
  target?: EventTarget | null;
  isComposing?: boolean;
  defaultPrevented?: boolean;
}

interface ElLike {
  tagName?: string;
  isContentEditable?: boolean;
  getAttribute?: (n: string) => string | null;
  closest?: (sel: string) => unknown;
  type?: string;
}

/** True when keys typed here are text: inputs, textareas, selects and editable content. */
export function isTypingTarget(target: EventTarget | null | undefined): boolean {
  const el = target as ElLike | null | undefined;
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color', 'file'].includes((el.type ?? 'text').toLowerCase());
  return !!el.isContentEditable || el.getAttribute?.('role') === 'textbox';
}

/** Keys a focused control handles itself (Enter, Space, arrows on a button, tab or list row). */
const CONTROL_KEYS = new Set(['Enter', ' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End']);
const CONTROLS = 'button, a[href], summary, [role="button"], [role="tab"], [role="menuitem"], [role="menuitemradio"], [role="option"], [role="link"], [role="slider"], [role="separator"], [data-rove], svg [tabindex]';

/** Normalised name of a key press: "n", "?", "mod+k", "shift+arrowleft"; "mod" is ⌘ or Ctrl. */
export function comboOf(e: KeyLike): string {
  const key = e.key.length === 1 ? e.key.toLowerCase() : e.key.toLowerCase();
  const parts: string[] = [];
  if (e.metaKey || e.ctrlKey) parts.push('mod');
  if (e.altKey) parts.push('alt');
  // Shift is part of printable keys already ("?" is shift+ß / shift+/); only named keys keep it.
  if (e.shiftKey && key.length > 1) parts.push('shift');
  parts.push(key === ' ' ? 'space' : key);
  return parts.join('+');
}

/**
 * Whether a global shortcut may react to this key: never while typing (unless it uses ⌘/Ctrl),
 * never while a dialog or menu is open (it has its own keys), and Enter, Space and the arrows are
 * left to a focused button, link or list row.
 */
export function shortcutAllowed(e: KeyLike, layerOpen: boolean): boolean {
  if (e.defaultPrevented || e.isComposing) return false;
  const mod = !!(e.metaKey || e.ctrlKey);
  if (layerOpen && !mod) return false;
  if (isTypingTarget(e.target) && !mod) return false;
  const el = e.target as ElLike | null | undefined;
  if (CONTROL_KEYS.has(e.key) && el?.closest?.(CONTROLS)) return false;
  return true;
}

export type Handler = (e: KeyboardEvent) => void;

/**
 * Chords like "g d": the first key arms a prefix for `timeoutMs`, the second completes it.
 * `press` answers the binding to run (or null) and keeps the prefix state.
 */
export function createChordMatcher(timeoutMs = 1200, now: () => number = () => Date.now()) {
  let prefix: string | null = null;
  let at = 0;
  return {
    /** `has(combo)` says whether a binding exists for a combo (single or "g d"). */
    press(combo: string, has: (combo: string) => boolean): { combo: string | null; armed: boolean } {
      if (prefix && now() - at <= timeoutMs) {
        const full = `${prefix} ${combo}`;
        prefix = null;
        if (has(full)) return { combo: full, armed: false };
      }
      prefix = null;
      if (has(combo)) return { combo, armed: false };
      if (has(`${combo} *`)) {
        prefix = combo;
        at = now();
        return { combo: null, armed: true };
      }
      return { combo: null, armed: false };
    },
    reset() {
      prefix = null;
    },
  };
}

/**
 * The next index for roving focus. Vertical lists move with ↑/↓ (and j/k when `letters`),
 * horizontal tracks with ←/→; Home and End jump; it wraps around in menus (`wrap`).
 * Returns null for keys it does not handle.
 */
export function nextIndex(i: number, n: number, key: string, opts: { orientation?: 'vertical' | 'horizontal' | 'both'; wrap?: boolean; letters?: boolean } = {}): number | null {
  if (n <= 0) return null;
  const o = opts.orientation ?? 'vertical';
  const fwd = (o !== 'horizontal' && (key === 'ArrowDown' || (opts.letters && key === 'j'))) || (o !== 'vertical' && key === 'ArrowRight');
  const back = (o !== 'horizontal' && (key === 'ArrowUp' || (opts.letters && key === 'k'))) || (o !== 'vertical' && key === 'ArrowLeft');
  if (key === 'Home') return 0;
  if (key === 'End') return n - 1;
  if (!fwd && !back) return null;
  const j = i + (fwd ? 1 : -1);
  if (opts.wrap) return (j + n) % n;
  return Math.max(0, Math.min(n - 1, j));
}

/**
 * Moves focus among `items` inside a keydown handler (menus, tracks, lists). The new item gets
 * tabIndex 0 and the others -1, so the group stays one tab stop. Returns the new item or null.
 */
export function roveFocus(e: { key: string; preventDefault: () => void }, items: HTMLElement[], opts: Parameters<typeof nextIndex>[3] = {}): HTMLElement | null {
  const i = items.indexOf(document.activeElement as HTMLElement);
  const j = nextIndex(i < 0 ? -1 : i, items.length, e.key, opts);
  if (j === null || j < 0) return null;
  e.preventDefault();
  items.forEach((x, k) => (x.tabIndex = k === j ? 0 : -1));
  items[j]!.focus();
  return items[j]!;
}

/**
 * onKeyDown for a single field outside a <form>: Enter runs `submit` (⌘/Ctrl+Enter when
 * `multiline`), never while an IME is composing.
 */
export function submitOnEnter(submit: () => void, opts: { multiline?: boolean } = {}) {
  return (e: { key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; nativeEvent: { isComposing?: boolean }; preventDefault: () => void }) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
    if (opts.multiline ? !(e.metaKey || e.ctrlKey) : e.shiftKey) return;
    e.preventDefault();
    submit();
  };
}

/** Lower case without accents and with German umlauts folded, for typed command matching. */
export function fold(s: string): string {
  return s
    .toLowerCase()
    .replace(/ä/g, 'a')
    .replace(/ö/g, 'o')
    .replace(/ü/g, 'u')
    .replace(/ß/g, 'ss')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '');
}

/**
 * How well a typed query names a command (0 = not at all). Every query word must start a word of
 * the label or a synonym; a label that starts with the query ranks first.
 */
export function commandScore(query: string, label: string, synonyms: readonly string[] = []): number {
  const q = fold(query).trim();
  if (!q) return 0;
  const words = q.split(/\s+/);
  let best = 0;
  for (const [i, text] of [label, ...synonyms].entries()) {
    const f = fold(text);
    const tokens = f.split(/[^a-z0-9]+/).filter(Boolean);
    if (!words.every((w) => tokens.some((tok) => tok.startsWith(w)))) continue;
    const score = (f.startsWith(q) ? 3 : 2) - (i === 0 ? 0 : 0.5);
    best = Math.max(best, score);
  }
  return best;
}

/**
 * onKeyDown for a group of fields without a <form> (a table row, a settings card): Enter in any
 * single-line field of the group runs `submit`. Textareas, checkboxes and buttons keep their keys.
 */
export function fieldsSubmitOnEnter(submit: () => void) {
  return (e: { key: string; target: EventTarget; shiftKey: boolean; nativeEvent: { isComposing?: boolean }; preventDefault: () => void }) => {
    const el = e.target as HTMLInputElement;
    if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || el.tagName !== 'INPUT' || !isTypingTarget(el)) return;
    e.preventDefault();
    submit();
  };
}
