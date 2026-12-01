import { useState } from 'react';
import { iconFor } from './ui';

/** What a large thumbnail slot shows when there is no image: the start of the node's own text. */
export interface SheetContent {
  text: string;
  /** E-mails: sender and subject above the first lines. */
  from?: string | null;
  subject?: string | null;
}

/**
 * A node's thumbnail (first PDF page or scaled image), requested only when the server says one
 * exists. Without an image, a `sheet` renders the first lines of the text as a small paper page;
 * the type icon stands in only when there is no text either.
 */
export function Thumb({
  id,
  type,
  kind,
  available,
  className = '',
  sheet,
}: {
  id: string;
  type: string;
  kind?: string | null;
  available: boolean;
  className?: string;
  sheet?: SheetContent | null;
}) {
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading');
  const Icon = iconFor(type, kind);
  const show = available && state !== 'failed';
  const text = sheet?.text.trim() ? sheet : null;
  const useSheet = !!text && !show;
  return (
    <span className={`thumb type-${type} ${className} ${show && state === 'ok' ? 'has-img' : ''} ${useSheet ? 'has-sheet' : ''}`}>
      {useSheet ? (
        <span className="thumb-sheet" aria-hidden="true">
          {(text.from || text.subject) && (
            <span className="sheet-head">
              {text.from && <b>{text.from}</b>}
              {text.subject && <span>{text.subject}</span>}
            </span>
          )}
          <span className="sheet-text">{firstLines(text.text, 12)}</span>
        </span>
      ) : (
        (!show || state !== 'ok') && <Icon className="thumb-ico" />
      )}
      {show && <img src={`/api/nodes/${id}/thumb`} alt="" loading="lazy" onLoad={() => setState('ok')} onError={() => setState('failed')} />}
    </span>
  );
}

/** The first `n` non-empty lines, each capped, so a long page stays a cheap render. */
function firstLines(text: string, n: number): string {
  return text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, n)
    .map((l) => (l.length > 160 ? `${l.slice(0, 160)}…` : l))
    .join('\n');
}
