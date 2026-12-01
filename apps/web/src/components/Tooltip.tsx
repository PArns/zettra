import { useEffect, useRef, useState } from 'react';

type Tip = { text: string; x: number; y: number; below: boolean };

const DELAY_MS = 400;
const GAP = 8;
const EDGE = 8;

/**
 * One glass tooltip for the whole app. Any element with a `title` (or `data-tip`) gets it: on hover
 * after 400 ms, at once on keyboard focus, hidden on Escape, scroll or leave. While it shows, the
 * native `title` is parked in `data-tip` so the browser's own tooltip does not double it. Icon
 * buttons keep their `aria-label`; the tooltip only repeats it visually.
 */
export function TooltipLayer() {
  const [tip, setTip] = useState<Tip | null>(null);
  const target = useRef<HTMLElement | null>(null);
  const timer = useRef(0);
  const bubble = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const textOf = (el: HTMLElement) => el.getAttribute('data-tip') || el.getAttribute('title') || '';
    const park = (el: HTMLElement) => {
      const title = el.getAttribute('title');
      if (title) {
        el.setAttribute('data-tip', title);
        el.removeAttribute('title');
        el.setAttribute('data-tip-parked', '');
      }
    };
    const unpark = (el: HTMLElement | null) => {
      if (el?.hasAttribute('data-tip-parked')) {
        el.setAttribute('title', el.getAttribute('data-tip') ?? '');
        el.removeAttribute('data-tip');
        el.removeAttribute('data-tip-parked');
      }
    };
    const show = (el: HTMLElement) => {
      const text = textOf(el);
      if (!text) return;
      const r = el.getBoundingClientRect();
      const below = r.top < 48;
      setTip({ text, x: r.left + r.width / 2, y: below ? r.bottom + GAP : r.top - GAP, below });
    };
    const hide = () => {
      window.clearTimeout(timer.current);
      unpark(target.current);
      target.current = null;
      setTip(null);
    };
    const find = (node: EventTarget | null) => (node instanceof Element ? (node.closest('[title],[data-tip]') as HTMLElement | null) : null);
    // SVG <title> children (the map) keep their own behaviour.
    const usable = (el: HTMLElement | null) => !!el && !(el instanceof SVGElement);

    const over = (e: PointerEvent) => {
      if (e.pointerType === 'touch') return;
      const el = find(e.target);
      if (el === target.current) return;
      hide();
      if (!usable(el)) return;
      target.current = el;
      park(el!);
      timer.current = window.setTimeout(() => target.current === el && show(el!), DELAY_MS);
    };
    const out = (e: PointerEvent) => {
      if (target.current && !target.current.contains(e.relatedTarget as Node | null)) hide();
    };
    const focus = (e: FocusEvent) => {
      const el = find(e.target);
      if (!usable(el) || !(e.target as HTMLElement).matches(':focus-visible')) return;
      hide();
      target.current = el;
      park(el!);
      show(el!);
    };
    const key = (e: KeyboardEvent) => e.key === 'Escape' && hide();
    document.addEventListener('pointerover', over);
    document.addEventListener('pointerout', out);
    document.addEventListener('focusin', focus);
    document.addEventListener('focusout', hide);
    document.addEventListener('pointerdown', hide, true);
    window.addEventListener('keydown', key);
    window.addEventListener('scroll', hide, true);
    return () => {
      hide();
      document.removeEventListener('pointerover', over);
      document.removeEventListener('pointerout', out);
      document.removeEventListener('focusin', focus);
      document.removeEventListener('focusout', hide);
      document.removeEventListener('pointerdown', hide, true);
      window.removeEventListener('keydown', key);
      window.removeEventListener('scroll', hide, true);
    };
  }, []);

  // Collision handling: keep the bubble inside the viewport horizontally.
  const [dx, setDx] = useState(0);
  useEffect(() => {
    const el = bubble.current;
    if (!el || !tip) return setDx(0);
    const r = el.getBoundingClientRect();
    const left = tip.x - r.width / 2;
    setDx(left < EDGE ? EDGE - left : left + r.width > window.innerWidth - EDGE ? window.innerWidth - EDGE - (left + r.width) : 0);
  }, [tip]);

  if (!tip) return null;
  return (
    <div
      ref={bubble}
      className={`tooltip ${tip.below ? 'below' : ''}`}
      role="tooltip"
      style={{ left: tip.x + dx, top: tip.y }}
    >
      {tip.text}
    </div>
  );
}
