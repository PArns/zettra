import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { api } from '../../api';
import { useT } from '../../i18n';

/** The summary, editable in place; a user edit is never overwritten by the pipeline (summarySource). */
export function SummaryEditor({ id, summary }: { id: string; summary: string }) {
  const t = useT();
  const qc = useQueryClient();
  const [value, setValue] = useState(summary);
  useEffect(() => setValue(summary), [summary]);
  // Grows with its text instead of a resize handle.
  const box = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      el.style.height = 'auto';
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => ro.disconnect();
  }, [value]);
  const save = useMutation({ mutationFn: () => api.updateNode(id, { summary: value.trim() }), onSuccess: () => qc.invalidateQueries({ queryKey: ['node', id] }) });
  return (
    <div className="summary-box ed-summary">
      <Sparkles size={16} />
      <textarea
        ref={box}
        value={value}
        rows={1}
        placeholder={t('editor.summaryPlaceholder')}
        aria-label={t('editor.summary')}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => value.trim() !== summary && save.mutate()}
      />
    </div>
  );
}
