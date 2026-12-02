import { describe, expect, it } from 'vitest';
import { comboOf, commandScore, createChordMatcher, fieldsSubmitOnEnter, fold, isTypingTarget, nextIndex, shortcutAllowed, submitOnEnter } from './keys';
import { anyLayerOpen, isTopLayer, popLayer, pushLayer } from './layers';

const el = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, getAttribute: () => null, closest: () => null, ...extra });
const button = { tagName: 'BUTTON', getAttribute: () => null, closest: (sel: string) => (sel.includes('button') ? {} : null) };

describe('isTypingTarget', () => {
  it('knows fields, editable content and text boxes', () => {
    expect(isTypingTarget(el('INPUT') as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(el('INPUT', { type: 'checkbox' }) as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(el('TEXTAREA') as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(el('DIV', { isContentEditable: true }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(el('DIV', { getAttribute: (n: string) => (n === 'role' ? 'textbox' : null) }) as unknown as EventTarget)).toBe(true);
    expect(isTypingTarget(el('BUTTON') as unknown as EventTarget)).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
  });
});

describe('comboOf', () => {
  it('names keys the way bindings are written', () => {
    expect(comboOf({ key: 'N' })).toBe('n');
    expect(comboOf({ key: 'k', metaKey: true })).toBe('mod+k');
    expect(comboOf({ key: 'k', ctrlKey: true })).toBe('mod+k');
    expect(comboOf({ key: '?', shiftKey: true })).toBe('?');
    expect(comboOf({ key: 'ArrowLeft', shiftKey: true })).toBe('shift+arrowleft');
    expect(comboOf({ key: ' ' })).toBe('space');
  });
});

describe('shortcutAllowed', () => {
  it('stays quiet while typing, under a dialog, or for keys a focused control owns', () => {
    expect(shortcutAllowed({ key: 'n', target: el('BODY') as unknown as EventTarget }, false)).toBe(true);
    expect(shortcutAllowed({ key: 'n', target: el('INPUT') as unknown as EventTarget }, false)).toBe(false);
    expect(shortcutAllowed({ key: 'k', metaKey: true, target: el('INPUT') as unknown as EventTarget }, false)).toBe(true);
    expect(shortcutAllowed({ key: 'n', target: el('BODY') as unknown as EventTarget }, true)).toBe(false);
    expect(shortcutAllowed({ key: 'k', ctrlKey: true, target: el('BODY') as unknown as EventTarget }, true)).toBe(true);
    expect(shortcutAllowed({ key: 'Enter', target: button as unknown as EventTarget }, false)).toBe(false);
    expect(shortcutAllowed({ key: 'ArrowLeft', target: button as unknown as EventTarget }, false)).toBe(false);
    expect(shortcutAllowed({ key: 'n', target: button as unknown as EventTarget }, false)).toBe(true);
    expect(shortcutAllowed({ key: 'n', defaultPrevented: true, target: el('BODY') as unknown as EventTarget }, false)).toBe(false);
    expect(shortcutAllowed({ key: 'n', isComposing: true, target: el('BODY') as unknown as EventTarget }, false)).toBe(false);
  });
});

describe('createChordMatcher', () => {
  const bound = new Set(['g d', 'g i', 'n', '/']);
  const has = (c: string) => (c.endsWith(' *') ? [...bound].some((b) => b.startsWith(c.slice(0, -1))) : bound.has(c));
  it('arms on a prefix and completes on the second key', () => {
    let now = 0;
    const m = createChordMatcher(1000, () => now);
    expect(m.press('g', has)).toEqual({ combo: null, armed: true });
    expect(m.press('d', has)).toEqual({ combo: 'g d', armed: false });
    expect(m.press('n', has)).toEqual({ combo: 'n', armed: false });
  });
  it('forgets the prefix after the timeout and on an unknown second key', () => {
    let now = 0;
    const m = createChordMatcher(1000, () => now);
    m.press('g', has);
    now = 1500;
    expect(m.press('d', has)).toEqual({ combo: null, armed: false });
    m.press('g', has);
    expect(m.press('x', has)).toEqual({ combo: null, armed: false });
    // A known single key right after a dead chord still works.
    m.press('g', has);
    expect(m.press('n', has)).toEqual({ combo: 'n', armed: false });
  });
});

describe('nextIndex', () => {
  it('walks lists, tracks and menus', () => {
    expect(nextIndex(0, 3, 'ArrowDown')).toBe(1);
    expect(nextIndex(2, 3, 'ArrowDown')).toBe(2);
    expect(nextIndex(2, 3, 'ArrowDown', { wrap: true })).toBe(0);
    expect(nextIndex(0, 3, 'ArrowUp', { wrap: true })).toBe(2);
    expect(nextIndex(1, 3, 'ArrowRight')).toBeNull();
    expect(nextIndex(1, 3, 'ArrowRight', { orientation: 'horizontal' })).toBe(2);
    expect(nextIndex(1, 3, 'ArrowDown', { orientation: 'horizontal' })).toBeNull();
    expect(nextIndex(1, 3, 'j')).toBeNull();
    expect(nextIndex(1, 3, 'j', { letters: true })).toBe(2);
    expect(nextIndex(1, 3, 'Home')).toBe(0);
    expect(nextIndex(1, 3, 'End')).toBe(2);
    expect(nextIndex(-1, 3, 'ArrowDown')).toBe(0);
    expect(nextIndex(0, 0, 'ArrowDown')).toBeNull();
  });
});

describe('Enter to submit', () => {
  const ev = (o: Partial<{ key: string; metaKey: boolean; ctrlKey: boolean; shiftKey: boolean; composing: boolean; target: unknown }>) => {
    let prevented = false;
    return {
      e: { key: o.key ?? 'Enter', metaKey: !!o.metaKey, ctrlKey: !!o.ctrlKey, shiftKey: !!o.shiftKey, nativeEvent: { isComposing: !!o.composing }, target: o.target as EventTarget, preventDefault: () => void (prevented = true) },
      prevented: () => prevented,
    };
  };
  it('submits a single field on Enter, a multiline one on ⌘/Ctrl+Enter, never while composing', () => {
    let n = 0;
    const one = submitOnEnter(() => n++);
    one(ev({}).e);
    one(ev({ composing: true }).e);
    one(ev({ key: 'a' }).e);
    one(ev({ shiftKey: true }).e);
    expect(n).toBe(1);
    const multi = submitOnEnter(() => n++, { multiline: true });
    multi(ev({}).e);
    multi(ev({ metaKey: true }).e);
    multi(ev({ ctrlKey: true }).e);
    expect(n).toBe(3);
  });
  it('submits a field group from its text inputs only', () => {
    let n = 0;
    const group = fieldsSubmitOnEnter(() => n++);
    group(ev({ target: { tagName: 'INPUT', type: 'text', getAttribute: () => null } }).e);
    group(ev({ target: { tagName: 'INPUT', type: 'checkbox', getAttribute: () => null } }).e);
    group(ev({ target: { tagName: 'TEXTAREA', getAttribute: () => null } }).e);
    group(ev({ target: { tagName: 'BUTTON', getAttribute: () => null } }).e);
    expect(n).toBe(1);
  });
});

describe('commandScore', () => {
  it('matches word starts, with or without umlauts, label starts first', () => {
    expect(fold('Gedächtnis Überblick Straße')).toBe('gedachtnis uberblick strasse');
    expect(commandScore('neue notiz', 'Neue Notiz')).toBeGreaterThan(commandScore('notiz', 'Neue Notiz'));
    expect(commandScore('notiz', 'Neue Notiz')).toBeGreaterThan(0);
    expect(commandScore('gedachtnis', 'Gedächtnis')).toBeGreaterThan(0);
    expect(commandScore('hochladen', 'Datei hochladen', ['upload'])).toBeGreaterThan(0);
    expect(commandScore('einst', 'Konten & Kalender', ['einstellungen'])).toBeGreaterThan(0);
    expect(commandScore('telekom', 'Neue Notiz', ['schreiben'])).toBe(0);
    expect(commandScore('', 'Neue Notiz')).toBe(0);
  });
});

describe('layers', () => {
  it('knows the topmost layer', () => {
    const a = pushLayer();
    const b = pushLayer();
    expect(isTopLayer(b)).toBe(true);
    expect(isTopLayer(a)).toBe(false);
    popLayer(b);
    expect(isTopLayer(a)).toBe(true);
    popLayer(a);
    expect(anyLayerOpen()).toBe(false);
  });
});
