import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useT } from '../../i18n';

/** The summary, editable in place; a user edit is never overwritten by the pipeline (summarySource). */
export function SummaryEditor({ id, summary }: { id: string; summary: string }) {
  const t = useT();
  const qc = useQueryClient();
  const [value, setValue] = useState(summary);
  useEffect(() => setValue(summary), [summary]);
  const save = useMutation({ mutationFn: () => api.updateNode(id, { summary: value.trim() }), onSuccess: () => qc.invalidateQueries({ queryKey: ['node', id] }) });
  return (
    <div className="summary-box ed-summary">
      <Sparkles size={16} />
      <textarea
        value={value}
        rows={Math.max(1, Math.ceil(value.length / 90))}
        placeholder={t('editor.summaryPlaceholder')}
        aria-label={t('editor.summary')}
        onChange={(e) => setValue(e.target.value)}
        onBlur={() => value.trim() !== summary && save.mutate()}
      />
    </div>
  );
}
