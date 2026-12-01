import { useState } from 'react';
import { iconFor } from './ui';

/**
 * A node's thumbnail (first PDF page or scaled image), requested only when the server says one
 * exists; until it loads, or if it fails, the type icon stands in.
 */
export function Thumb({ id, type, kind, available, className = '' }: { id: string; type: string; kind?: string | null; available: boolean; className?: string }) {
  const [state, setState] = useState<'loading' | 'ok' | 'failed'>('loading');
  const Icon = iconFor(type, kind);
  const show = available && state !== 'failed';
  return (
    <span className={`thumb type-${type} ${className} ${show && state === 'ok' ? 'has-img' : ''}`}>
      {(!show || state !== 'ok') && <Icon className="thumb-ico" />}
      {show && <img src={`/api/nodes/${id}/thumb`} alt="" loading="lazy" onLoad={() => setState('ok')} onError={() => setState('failed')} />}
    </span>
  );
}
