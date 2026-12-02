import { ReactRenderer } from '@tiptap/react';
import type { SuggestionKeyDownProps, SuggestionOptions, SuggestionProps } from '@tiptap/suggestion';
import { Fragment, forwardRef, useEffect, useImperativeHandle, useRef, useState, type ReactNode } from 'react';

export interface MenuItem {
  key: string;
  label: string;
  hint?: string | undefined;
  icon?: ReactNode;
  /** A second line under the label (slash menu). */
  desc?: string | undefined;
  /** A section header shown above this row ("Zuletzt", "Basis" …). */
  section?: string | undefined;
}

interface ListProps {
  items: MenuItem[];
  command: (item: MenuItem) => void;
  empty: string;
  loading?: boolean;
}

export interface ListHandle {
  onKeyDown: (e: KeyboardEvent) => boolean;
}

/** The popup of the slash menu and the mention picker: arrow keys, Enter/Tab, mouse. */
export const SuggestionList = forwardRef<ListHandle, ListProps>(function SuggestionList({ items, command, empty, loading }, ref) {
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => setActive(0), [items]);
  // Keyboard moves keep the active row in view inside the (scrolling) menu.
  useEffect(() => {
    box.current?.querySelector('.ed-menu-item.active')?.scrollIntoView({ block: 'nearest' });
  }, [active]);
  useImperativeHandle(ref, () => ({
    onKeyDown: (e) => {
      if (!items.length) return false;
      if (e.key === 'ArrowDown') setActive((a) => (a + 1) % items.length);
      else if (e.key === 'ArrowUp') setActive((a) => (a - 1 + items.length) % items.length);
      else if (e.key === 'Enter' || e.key === 'Tab') command(items[active]!);
      else return false;
      return true;
    },
  }));
  return (
    <div ref={box} className={`ed-menu ${items.some((i) => i.desc) ? 'rich' : ''}`} role="listbox">
      {items.length === 0 ? (
        <div className="ed-menu-empty">{loading ? '…' : empty}</div>
      ) : (
        items.map((it, i) => (
          <Fragment key={it.key}>
          {it.section && (
            <div className="ed-menu-section" role="presentation">
              {it.section}
            </div>
          )}
          <button
            type="button"
            role="option"
            aria-selected={i === active}
            className={`ed-menu-item ${i === active ? 'active' : ''}`}
            onMouseEnter={() => setActive(i)}
            onMouseDown={(e) => {
              e.preventDefault(); // keep the editor's selection
              command(it);
            }}
          >
            {it.icon && <span className="ed-menu-icon">{it.icon}</span>}
            {it.desc ? (
              <span className="ed-menu-text">
                <span className="ed-menu-label">{it.label}</span>
                <span className="ed-menu-desc">{it.desc}</span>
              </span>
            ) : (
              <span className="ed-menu-label">{it.label}</span>
            )}
            {it.hint && <span className="ed-menu-hint">{it.hint}</span>}
          </button>
          </Fragment>
        ))
      )}
    </div>
  );
});

/** `render` for a TipTap suggestion: a React list mounted and positioned by the plugin. */
export function menuRender<I>(toItem: (i: I) => MenuItem, empty: () => string): NonNullable<SuggestionOptions<I>['render']> {
  return () => {
    let renderer: ReactRenderer<ListHandle, ListProps> | undefined;
    let unmount: (() => void) | undefined;
    const props = (p: SuggestionProps<I>): ListProps => ({
      items: p.items.map(toItem),
      command: (item) => p.command(p.items[p.items.map(toItem).findIndex((x) => x.key === item.key)]!),
      empty: empty(),
      loading: (p as { loading?: boolean }).loading ?? false,
    });
    return {
      onStart: (p) => {
        renderer = new ReactRenderer(SuggestionList, { props: props(p), editor: p.editor });
        const el = renderer.element as HTMLElement;
        // Fixed and kept inside the viewport (8 px margin): the menu can never widen a 390 px phone page.
        Object.assign(el.style, { position: 'fixed', top: '0', left: '0', width: 'max-content', maxWidth: 'calc(100vw - 16px)', visibility: 'hidden', zIndex: '60' });
        unmount = p.mount(el, {
          onPosition: ({ x, y, strategy }) => {
            const [vx, vy] = strategy === 'absolute' ? [x - window.scrollX, y - window.scrollY] : [x, y];
            const left = Math.max(8, Math.min(vx, document.documentElement.clientWidth - el.offsetWidth - 8));
            Object.assign(el.style, { left: `${left}px`, top: `${vy}px`, visibility: '' });
          },
        });
      },
      onUpdate: (p) => renderer?.updateProps(props(p)),
      onKeyDown: ({ event }: SuggestionKeyDownProps) => {
        if (event.key === 'Escape') return false;
        return renderer?.ref?.onKeyDown(event) ?? false;
      },
      onExit: () => {
        unmount?.();
        renderer?.destroy();
        renderer = undefined;
      },
    };
  };
}
