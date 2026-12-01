import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { t } from '../i18n';
import { useToast } from './ui';

/** Shared Briefkasten upload: used by the global drop overlay, the dashboard and the inbox page. */
export function useUpload() {
  const qc = useQueryClient();
  const toast = useToast();
  return useMutation({
    mutationFn: (files: File[]) => api.upload(files),
    onSuccess: (r) => {
      const fresh = r.results.filter((x) => !x.duplicate).length;
      const dup = r.results.length - fresh;
      toast(t('upload.sorting', { stored: t('upload.stored', { count: fresh }), duplicates: dup ? t('upload.duplicates', { count: dup }) : '' }));
      void qc.invalidateQueries();
    },
    onError: (err) => toast(t('upload.failed', { message: (err as Error).message })),
  });
}
