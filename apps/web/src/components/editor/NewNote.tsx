import { useQueryClient } from '@tanstack/react-query';
import { NotebookPen } from 'lucide-react';
import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useT } from '../../i18n';
import { useToast } from '../ui';
import { pageApi } from './pageApi';

/**
 * Creates an empty note and opens it straight in the editor — the one way to start a note, from
 * the "+", the `n` key, the command palette, the notes page and the dashboard.
 */
export function useNewNote(): { create: () => void; busy: boolean } {
  const navigate = useNavigate();
  const toast = useToast();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const create = useCallback(() => {
    setBusy(true);
    pageApi
      .createNote()
      .then(({ nodeId }) => {
        void qc.invalidateQueries({ queryKey: ['notes'] });
        navigate(`/n/${nodeId}`);
      })
      .catch((e: Error) => toast(e.message))
      .finally(() => setBusy(false));
  }, [navigate, qc, toast]);
  return { create, busy };
}

export function NewNoteButton({ className = 'btn ghost' }: { className?: string }) {
  const t = useT();
  const { create, busy } = useNewNote();
  return (
    <button type="button" className={className} disabled={busy} onClick={create}>
      <NotebookPen /> {t('editor.newNote')}
    </button>
  );
}
