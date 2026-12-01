import type { ReactNode } from 'react';
import type { SearchMeta } from '../api';
import { useT } from '../i18n';
import { nodeDragProps } from '../lib/dnd';
import { formatDate, formatMoney, typeLabel } from '../lib/format';
import { domainColor } from './domain';
import { MailClassChip, SecurityChip } from './MailSecurity';
import { Thumb } from './Thumb';
import { Highlighted } from './ui';
import { CaseChip } from './cases';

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
  meta,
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
  meta?: SearchMeta | null;
}) {
  const t = useT();
  return (
    <div
      className={`result type-${type} ${selected ? 'selected' : ''}`}
      role="option"
      aria-selected={selected}
      onMouseEnter={onHover}
      onClick={onOpen}
      {...(draggable ? nodeDragProps({ id, type, title }) : {})}
    >
      <Thumb id={id} type={type} kind={kind ?? meta?.contentKind} available={!!meta?.thumb} className="result-plate" />
      <div className="result-body">
        <div className="result-title">{title}</div>
        <div className="result-sub">
          <span>{typeLabel(type)}</span>
          {meta?.from?.title && <span className="sub-from">{meta.from.title}</span>}
          {date && <span>{formatDate(date)}</span>}
          {meta?.amount != null && <span className="sub-fact">{formatMoney(meta.amount)}</span>}
          {meta?.due && <span className="sub-due">{t('search.due', { date: formatDate(meta.due) })}</span>}
          {meta?.connections ? <span>{t('palette.links', { count: meta.connections })}</span> : null}
          {facts}
        </div>
        {(meta?.domain || meta?.case || meta?.mailClass === 'spam' || meta?.mailClass === 'bulk' || meta?.security === 'quarantined' || meta?.security === 'suspicious') && (
          <div className="result-chips">
            {meta?.case && <CaseChip id={meta.case.id} title={meta.case.title} />}
            {meta?.domain && (
              <span className="domain-chip" style={{ background: domainColor(meta.domain.key) }}>
                {meta.domain.title}
              </span>
            )}
            <MailClassChip cls={meta?.mailClass ?? null} />
            <SecurityChip security={meta?.security ?? null} />
          </div>
        )}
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
