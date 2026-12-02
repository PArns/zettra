import { Keyboard, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n';
import { comboOf, createChordMatcher, shortcutAllowed, type Handler } from '../lib/keys';
import { anyLayerOpen } from '../lib/layers';
import { Portal, useDialog } from './ui';

/**
 * Single-key and chord shortcuts ("n", "?", "g d", "⌘K"). One window listener dispatches to the
 * registered bindings: a page's bindings win over the global ones, and nothing fires while the
 * user types or a dialog or menu is open (see `shortcutAllowed`).
 */
type Reg = { scope: 'page' | 'global'; bindings: { current: Record<string, Handler> } };
const regs: Reg[] = [];

function find(combo: string): Handler | undefined {
  for (const scope of ['page', 'global'] as const) {
    for (let i = regs.length - 1; i >= 0; i--) {
      const r = regs[i]!;
      if (r.scope === scope && r.bindings.current[combo]) return r.bindings.current[combo];
    }
  }
  return undefined;
}

function has(combo: string): boolean {
  if (combo.endsWith(' *')) {
    const prefix = combo.slice(0, -1);
    return regs.some((r) => Object.keys(r.bindings.current).some((k) => k.startsWith(prefix)));
  }
  return !!find(combo);
}

const chords = createChordMatcher();

/** Registers shortcuts while the component is mounted. Keys: "n", "?", "mod+k", "g d", "arrowleft". */
export function useHotkeys(bindings: Record<string, Handler>, scope: 'page' | 'global' = 'page') {
  const ref = useRef(bindings);
  ref.current = bindings;
  useEffect(() => {
    const reg: Reg = { scope, bindings: ref };
    regs.push(reg);
    return () => void regs.splice(regs.indexOf(reg), 1);
  }, [scope]);
}

/** The one listener; mounted once by the shell. */
export function useHotkeyRoot() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.repeat || !shortcutAllowed(e, anyLayerOpen())) return;
      const r = chords.press(comboOf(e), has);
      if (r.armed) return;
      const run = r.combo ? find(r.combo) : undefined;
      if (!run) return;
      e.preventDefault();
      run(e);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);
}

/** The cheat sheet's rows: keys (each a key cap) and the i18n key of what they do. */
const SHEET: Array<{ group: 'global' | 'go' | 'lists' | 'triage' | 'editor'; rows: Array<[string[], string]> }> = [
  {
    group: 'global',
    rows: [
      [['/'], 'search'],
      [['⌘', 'K'], 'search'],
      [['n'], 'newNote'],
      [['u'], 'upload'],
      [['?'], 'help'],
      [['esc'], 'close'],
    ],
  },
  {
    group: 'go',
    rows: [
      [['g', 'd'], 'goStart'],
      [['g', 'i'], 'goInbox'],
      [['g', 'n'], 'goNotes'],
      [['g', 'k'], 'goCalendar'],
      [['g', 'b'], 'goBoard'],
      [['g', 'v'], 'goCases'],
      [['g', 'p'], 'goReview'],
      [['g', 'm'], 'goMemory'],
      [['g', 'e'], 'goSettings'],
    ],
  },
  {
    group: 'lists',
    rows: [
      [['↑', '↓'], 'move'],
      [['j', 'k'], 'moveReview'],
      [['↵'], 'open'],
      [['←', '→'], 'track'],
      [['t'], 'today'],
      [['⌥', '↑', '↓', '←', '→'], 'boardMove'],
    ],
  },
  {
    group: 'triage',
    rows: [
      [['e'], 'done'],
      [['s'], 'snooze'],
      [['p'], 'pay'],
      [['c'], 'cancel'],
      [['y'], 'confirm'],
      [['n'], 'reject'],
    ],
  },
  {
    group: 'editor',
    rows: [
      [['/'], 'slash'],
      [['@'], 'mention'],
      [['⌘', '↵'], 'save'],
      [['⌘', '⇧', 'H'], 'highlight'],
    ],
  },
];

let openSheet: (() => void) | null = null;
/** Opens the shortcut sheet (from the command palette or "?"). */
export function openShortcuts() {
  openSheet?.();
}

/** Host for the "?" sheet; mounted once by the shell. */
export function ShortcutsHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    openSheet = () => setOpen(true);
    return () => void (openSheet = null);
  }, []);
  useHotkeys({ '?': () => setOpen(true) }, 'global');
  return open ? <ShortcutsDialog onClose={() => setOpen(false)} /> : null;
}

function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const ref = useRef<HTMLDivElement>(null);
  useDialog(ref, onClose);
  const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);
  return (
    <Portal>
      <div className="palette-backdrop" onMouseDown={onClose}>
        <div ref={ref} className="modal glass keys-sheet" role="dialog" aria-modal="true" aria-labelledby="keys-title" tabIndex={-1} onMouseDown={(e) => e.stopPropagation()}>
          <div className="keys-head">
            <h2 id="keys-title" className="confirm-title plain">
              <Keyboard /> {t('keys.title')}
            </h2>
            <button type="button" className="icon-btn" aria-label={t('common.close')} title={t('common.close')} onClick={onClose}>
              <X />
            </button>
          </div>
          <div className="keys-grid">
            {SHEET.map((g) => (
              <section key={g.group} className="keys-group" aria-labelledby={`keys-${g.group}`}>
                <h3 id={`keys-${g.group}`} className="section-label">
                  {t(`keys.groups.${g.group}`)}
                </h3>
                <dl>
                  {g.rows.map(([caps, what], i) => (
                    <div key={i} className="keys-row">
                      <dt>
                        {caps.map((c, j) => (
                          <kbd key={j} className="kbd">
                            {c === '⌘' && !mac ? 'Ctrl' : c}
                          </kbd>
                        ))}
                      </dt>
                      <dd>{t(`keys.rows.${what}` as 'keys.rows.search')}</dd>
                    </div>
                  ))}
                </dl>
              </section>
            ))}
          </div>
        </div>
      </div>
    </Portal>
  );
}
