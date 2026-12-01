import { useMutation, useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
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
      toast(`${fresh} im Briefkasten${dup ? `, ${dup} bereits vorhanden` : ''} — Jarvis sortiert …`);
      void qc.invalidateQueries();
    },
    onError: (err) => toast(`Upload fehlgeschlagen: ${(err as Error).message}`),
  });
}
