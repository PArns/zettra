import type { ReactNode } from 'react';
import { nodeDragProps } from '../lib/dnd';
import { formatDate, typeLabel } from '../lib/format';
import { Highlighted, iconFor } from './ui';

/**
 * A search result as an index card line: a type plate, the title, a subline (type · date · extra
 * facts) and the snippet with highlights. Used by the quick search and the search page.
 */
export function ResultRow({
  id,
  type,
  kind,
  title,
  snippet,
  date,
  facts,
  selected = false,
  onOpen,
  onHover,
  draggable = true,
  aside,
}: {
  id: string;
  type: string;
  kind?: string | null;
  title: string;
  snippet?: string | null;
  date?: string | null;
  facts?: ReactNode;
  selected?: boolean;
  onOpen: () => void;
  onHover?: () => void;
  draggable?: boolean;
  aside?: ReactNode;
}) {
  const Icon = iconFor(type, kind);
  return (
    <div
      className={`result type-${type} ${selected ? 'selected' : ''}`}
      role="option"
      aria-selected={selected}
      onMouseEnter={onHover}
      onClick={onOpen}
      {...(draggable ? nodeDragProps({ id, type, title }) : {})}
    >
      <span className="result-plate">
        <Icon />
      </span>
      <div className="result-body">
        <div className="result-title">{title}</div>
        <div className="result-sub">
          <span>{typeLabel(type)}</span>
          {date && <span>{formatDate(date)}</span>}
          {facts}
        </div>
        {snippet && (
          <div className="result-snippet">
            <Highlighted text={snippet} />
          </div>
        )}
      </div>
      {aside && <div className="result-aside">{aside}</div>}
    </div>
  );
}
