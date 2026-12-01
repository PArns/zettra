import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router-dom';
import { api } from '../api';
import { useT } from '../i18n';
import { useToast } from './ui';

/**
 * Deletes a node at once and offers "Rückgängig" in the toast (`POST /api/nodes/:id/restore`).
 * `returnTo` is where to go after deleting from the node's own page; undo goes back to the node.
 */
export function useDeleteNode(opts: { returnTo?: string; onMutate?: (id: string) => void; onError?: (id: string) => void } = {}) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  return useMutation({
    mutationFn: (id: string) => api.deleteNode(id),
    onMutate: (id) => opts.onMutate?.(id),
    onSuccess: (_r, id) => {
      void qc.invalidateQueries();
      if (opts.returnTo) navigate(opts.returnTo);
      toast(t('node.deleted'), {
        label: t('node.undo'),
        run: () =>
          void api.restoreNode(id).then(
            () => {
              toast(t('node.restored'));
              void qc.invalidateQueries();
              if (opts.returnTo) navigate(`/n/${id}`);
            },
            (e: Error) => toast(t('common.error', { message: e.message })),
          ),
      });
    },
    onError: (e, id) => {
      opts.onError?.(id);
      toast(t('common.error', { message: (e as Error).message }));
    },
  });
}
