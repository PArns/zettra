import { useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, type DropLinkKind } from '../api';
import { useT } from '../i18n';
import type { DragNode, DropSpec } from '../lib/dnd';
import { useToast } from './ui';
import { friendlyError } from './useMe';

export interface TargetNode {
  id: string;
  type: string;
  title: string | null;
}

/**
 * The actions behind every drop target, each with its toast and a cache refresh. Targets build
 * their `DropSpec` from these, so a given gesture does the same thing everywhere.
 */
export function useDropActions() {
  const qc = useQueryClient();
  const toast = useToast();
  const t = useT();
  return useMemo(() => {
    const ok = (message: string) => {
      toast(message);
      void qc.invalidateQueries();
    };
    const fail = (e: unknown) => toast(friendlyError(e) ?? t('common.error', { message: (e as Error).message }));
    const name = (n: { title: string | null }) => n.title ?? t('common.untitled');

    const upload = (files: File[], target: Parameters<typeof api.uploadTo>[1], what: string) =>
      api.uploadTo(files, target).then(() => ok(t('dnd.toast.uploaded', { count: files.length, what })), fail);
    const link = (src: DragNode, dst: TargetNode, kind: string) =>
      api.addEdge(src.id, dst.id, kind).then(() => ok(t('dnd.toast.linked', { a: name(src), b: name(dst) })), fail);
    const setDomain = (node: DragNode, key: string, title: string) =>
      api.setDomain(node.id, key).then((r) => ok(t('dnd.toast.domainSet', { title: name(node), domain: title, count: r.reclassified })), fail);
    const reschedule = (task: DragNode, due: string, when: string) =>
      api.updateTask(task.id, { due }).then(() => ok(t('dnd.toast.moved', { title: name(task), when })), fail);
    const complete = (task: DragNode) => api.updateTask(task.id, { done: true }).then(() => ok(t('zia.feed.doneToast')), fail);

    /** Drop onto a case: files become members (`in_case`), nodes are added as confirmed members. */
    const ontoCase = (target: TargetNode): DropSpec => {
      const title = name(target);
      return {
        files: {
          label: t('cases.drop.upload', { title }),
          run: (files) => upload(files, { linkTo: target.id, linkKind: 'in_case' }, t('cases.drop.upload', { title })),
        },
        node: (n) =>
          n.id === target.id || n.caseId === target.id || n.type === 'case'
            ? null
            : {
                label: t('cases.drop.add', { title }),
                run: () => api.addCaseMember(target.id, n.id).then(() => ok(t('cases.toast.added', { a: name(n), b: title })), fail),
              },
      };
    };

    /** Drop onto a node (page, card, map node): files are uploaded and linked, nodes are linked. */
    const ontoNode = (target: TargetNode): DropSpec => {
      if (target.type === 'case') return ontoCase(target);
      const title = name(target);
      const kind: DropLinkKind = target.type === 'event' ? 'notes_of' : target.type === 'topic' ? 'about_topic' : target.type === 'tag' ? 'tagged_with' : 'related';
      // Files dropped on a note become its attachments, like files captured with a quick note.
      const fileKind: DropLinkKind = target.type === 'note' ? 'attachment_of' : kind;
      const filesLabel =
        fileKind === 'attachment_of'
          ? t('dnd.uploadAttach', { title })
          : kind === 'notes_of'
          ? t('dnd.uploadNotes', { title })
          : kind === 'about_topic'
            ? t('dnd.uploadTopic', { title })
            : kind === 'tagged_with'
              ? t('dnd.uploadTag', { title })
              : t('dnd.uploadLink', { title });
      return {
        files: { label: filesLabel, run: (files) => upload(files, { linkTo: target.id, linkKind: fileKind }, filesLabel) },
        node: (n) => {
          if (n.id === target.id) return null;
          const label =
            kind === 'notes_of'
              ? t('dnd.linkNotes', { title })
              : kind === 'about_topic'
                ? t('dnd.linkTopic', { title })
                : kind === 'tagged_with'
                  ? t('dnd.linkTag', { title })
                  : t('dnd.link', { title });
          return { label, run: () => link(n, target, kind) };
        },
      };
    };

    /** Drop onto a domain chip: files land in that domain, nodes move into it. */
    const ontoDomain = (key: string, title: string): DropSpec => ({
      files: { label: t('dnd.uploadDomain', { domain: title }), run: (files) => upload(files, { domain: key }, t('dnd.uploadDomain', { domain: title })) },
      node: (n) => ({ label: t('dnd.setDomain', { domain: title }), run: () => setDomain(n, key, title) }),
    });

    /** Drop onto a tag name (a tag pill): files are uploaded with the tag, nodes get tagged. */
    const ontoTagName = (tag: string): DropSpec => ({
      files: { label: t('dnd.uploadTag', { title: tag }), run: (files) => upload(files, { tag }, t('dnd.uploadTag', { title: tag })) },
      node: (n) => ({
        label: t('dnd.linkTag', { title: tag }),
        run: () => api.tagNode(n.id, tag).then(() => ok(t('dnd.toast.tagged', { title: name(n), tag })), fail),
      }),
    });

    return { upload, link, setDomain, reschedule, complete, ontoNode, ontoCase, ontoDomain, ontoTagName };
  }, [qc, toast, t]);
}
