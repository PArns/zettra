import { useQueryClient } from '@tanstack/react-query';
import { NotebookPen } from 'lucide-react';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useT } from '../../i18n';
import { useToast } from '../ui';
import { pageApi } from './pageApi';

/** "New note": creates an empty note and opens it straight in the editor. */
export function NewNoteButton({ className = 'btn ghost' }: { className?: string }) {
  const t = useT();
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  return (
    <button
      type="button"
      className={className}
      disabled={busy}
      onClick={() => {
        setBusy(true);
        pageApi
          .createNote()
          .then(({ nodeId }) => {
            void qc.invalidateQueries({ queryKey: ['nodes'] });
            navigate(`/n/${nodeId}`);
          })
          .catch((e: Error) => toast(e.message))
          .finally(() => setBusy(false));
      }}
    >
      <NotebookPen /> {t('editor.newNote')}
    </button>
  );
}
