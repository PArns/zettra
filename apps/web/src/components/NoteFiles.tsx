import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, FileText, ShieldAlert, StickyNote, X } from 'lucide-react';
import { useCallback, useEffect, useReducer, useRef } from 'react';
import { Link } from 'react-router-dom';
import { api, uploadFile, type EdgeView, type NodeDetail } from '../api';
import { useT } from '../i18n';
import type { CaptureFile } from '../lib/capture';
import { Thumb } from './Thumb';
import { useToast } from './ui';

type Item = CaptureFile & { preview?: string; /** Share uploaded, 0–1 (XHR progress). */ progress?: number };

/**
 * Files picked for a quick note. Each one goes into the Briefkasten right away (own node, own
 * pipeline and virus scan) so progress and errors show while the user is still typing; saving
 * then only links them. A file removed before saving is deleted again unless it already existed.
 */
export function useCaptureFiles() {
  const store = useRef<Item[]>([]);
  const jobs = useRef(new Map<string, Promise<void>>());
  const dropped = useRef(new Set<string>());
  const seq = useRef(0);
  const [, render] = useReducer((n: number) => n + 1, 0);
  const set = useCallback((next: Item[]) => {
    store.current = next;
    render();
  }, []);
  const patch = useCallback((key: string, p: Partial<Item>) => set(store.current.map((f) => (f.key === key ? { ...f, ...p } : f))), [set]);

  const add = useCallback(
    (files: File[]) => {
      for (const file of files) {
        const key = `f${seq.current++}`;
        const preview = file.type.startsWith('image/') ? URL.createObjectURL(file) : undefined;
        set([...store.current, { key, name: file.name || 'image', state: 'uploading', ...(preview ? { preview } : {}) }]);
        const job = uploadFile(file, (share) => patch(key, { progress: share })).then(
          (r) => {
            // Removed while it was still uploading: take the fresh copy out again.
            if (dropped.current.has(key)) return void (!r.duplicate && api.deleteNode(r.nodeId).catch(() => {}));
            patch(key, { state: 'done', nodeId: r.nodeId, duplicate: r.duplicate });
          },
          (e: Error) => patch(key, { state: 'error', error: e.message }),
        );
        jobs.current.set(key, job);
      }
    },
    [patch, set],
  );

  const remove = useCallback(
    (key: string) => {
      const f = store.current.find((x) => x.key === key);
      if (!f) return;
      if (f.preview) URL.revokeObjectURL(f.preview);
      dropped.current.add(key);
      jobs.current.delete(key);
      if (f.state === 'done' && f.nodeId && !f.duplicate) void api.deleteNode(f.nodeId).catch(() => {});
      set(store.current.filter((x) => x.key !== key));
    },
    [set],
  );

  /** Waits for every upload still running, then returns the final list. */
  const settled = useCallback(async () => {
    await Promise.all(jobs.current.values());
    return store.current;
  }, []);

  useEffect(() => () => store.current.forEach((f) => f.preview && URL.revokeObjectURL(f.preview)), []);
  return { files: store.current, add, remove, settled };
}

/** Upload state, virus-scan result and remove button for each file of a capture in progress. */
export function CaptureList({ files, onRemove }: { files: Item[]; onRemove: (key: string) => void }) {
  const t = useT();
  const ids = files.flatMap((f) => (f.nodeId ? [f.nodeId] : []));
  // Polled only while something is still being scanned/processed.
  const live = useQuery({
    queryKey: ['capture-files', ids],
    queryFn: () => Promise.all(ids.map((id) => api.node(id))),
    enabled: ids.length > 0,
    refetchInterval: (q) => (q.state.data?.some((d) => d.node.status === 'ingesting') ? 1200 : false),
  });
  if (files.length === 0) return null;
  return (
    <ul className="qn-files" aria-label={t('fab.attachments')}>
      {files.map((f) => {
        const node = live.data?.find((d) => d.node.id === f.nodeId)?.node;
        const quarantined = node?.security === 'quarantined';
        return (
          <li key={f.key} className={`qn-file ${f.state} ${quarantined ? 'quarantined' : ''}`}>
            <span className="qn-thumb" aria-hidden="true">
              {f.preview && !quarantined ? <img src={f.preview} alt="" /> : quarantined ? <ShieldAlert /> : <FileText />}
            </span>
            <span className="qn-file-text">
              <span className="qn-file-name" title={f.name}>
                {f.name}
              </span>
              <small role={f.state === 'error' ? 'alert' : undefined}>
                {f.state === 'uploading'
                  ? t('fab.uploadingPct', { pct: Math.round((f.progress ?? 0) * 100) })
                  : f.state === 'error'
                    ? t('fab.uploadFailed', { message: f.error ?? '' })
                    : quarantined
                      ? t('security.state.quarantined')
                      : f.duplicate
                        ? t('fab.duplicate')
                        : node?.status === 'ingesting'
                          ? t('fab.checking')
                          : t('fab.ready')}
              </small>
            </span>
            <button type="button" className="icon-btn" aria-label={t('fab.removeFile', { name: f.name })} title={t('fab.removeFile', { name: f.name })} onClick={() => onRemove(f.key)}>
              <X />
            </button>
            {f.state === 'uploading' && (
              <span className="qn-file-progress" aria-hidden="true">
                <span style={{ transform: `scaleX(${f.progress ?? 0})` }} />
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
}

const attachmentsOf = (d: NodeDetail) => d.edges.filter((e) => e.kind === 'attachment_of' && e.direction === 'in' && e.review !== 'rejected');

/** A note's files: thumbnail, name, quarantine state; open with a click, remove with the ×. */
export function NoteAttachments({ d }: { d: NodeDetail }) {
  const t = useT();
  const qc = useQueryClient();
  const toast = useToast();
  // Removing keeps the edge as rejected (invariant 4) — the file itself stays in the Briefkasten.
  const remove = useMutation({
    mutationFn: (e: EdgeView) => api.reviewEdge(e.id, 'rejected'),
    onSuccess: (_r, e) => {
      toast(t('fab.detached', { name: e.other_title ?? t('common.untitled') }));
      void qc.invalidateQueries({ queryKey: ['node', d.node.id] });
    },
    onError: (err) => toast(t('common.error', { message: (err as Error).message })),
  });
  const files = attachmentsOf(d);
  if (files.length === 0) return null;
  return (
    <ul className="note-files" aria-label={t('fab.attachments')}>
      {files.map((e) => {
        const quarantined = e.other_security === 'quarantined';
        return (
          <li key={e.id} className={`note-file ${quarantined ? 'quarantined' : ''}`}>
            <Link to={quarantined ? `/quarantine?id=${e.other_id}` : `/n/${e.other_id}`} className="note-file-open" title={e.other_title ?? undefined}>
              <Thumb id={e.other_id} type={e.other_type} kind={e.other_kind ?? null} available={!!e.other_thumb} className="note-file-thumb" />
              <span className="note-file-text">
                <span className="note-file-name">{e.other_title ?? t('common.untitled')}</span>
                {quarantined && (
                  <small>
                    <ShieldAlert size={12} /> {t('security.state.quarantined')}
                  </small>
                )}
              </span>
            </Link>
            <button type="button" className="icon-btn" disabled={remove.isPending} aria-label={t('fab.detach', { name: e.other_title ?? '' })} title={t('fab.detach', { name: e.other_title ?? '' })} onClick={() => remove.mutate(e)}>
              <X />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** "aus Notiz …": a file captured with a note links back to it. */
export function FromNoteBanner({ d }: { d: NodeDetail }) {
  const t = useT();
  const notes = d.edges.filter((e) => e.kind === 'attachment_of' && e.direction === 'out' && e.other_type === 'note' && e.review !== 'rejected');
  if (notes.length === 0) return null;
  return (
    <div className="case-banners">
      {notes.map((e) => (
        <Link key={e.id} to={`/n/${e.other_id}`} className="case-banner">
          <StickyNote />
          <span>
            {t('fab.fromNote')} <b>{e.other_title ?? t('common.untitled')}</b>
          </span>
          <ChevronRight className="cb-arrow" />
        </Link>
      ))}
    </div>
  );
}
