import { useQueryClient } from '@tanstack/react-query';
import { useMemo } from 'react';
import { api, type DropLinkKind } from '../api';
import { intlLocale, useT } from '../i18n';
import { dayDropKind, useDropTarget, type DragNode, type DropSpec } from '../lib/dnd';
import { parseYmd } from '../lib/calendar';
import { useToast } from './ui';
import { friendlyError } from './useMe';

const isTag = (type: string) => type === 'tag' || type === 'topic';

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
    const ok = (message: string, undo?: () => Promise<unknown>) => {
      // Every drop that can be taken back offers "Rückgängig" in its toast (no confirmations).
      toast(
        message,
        undo
          ? {
              label: t('dnd.undo'),
              run: () =>
                void undo().then(() => {
                  toast(t('dnd.toast.undone'));
                  void qc.invalidateQueries();
                }, fail),
            }
          : undefined,
      );
      void qc.invalidateQueries();
    };
    const fail = (e: unknown) => toast(friendlyError(e) ?? t('common.error', { message: (e as Error).message }));
    const name = (n: { title: string | null }) => n.title ?? t('common.untitled');

    const upload = (files: File[], target: Parameters<typeof api.uploadTo>[1], what: string) =>
      api.uploadTo(files, target).then(() => ok(t('dnd.toast.uploaded', { count: files.length, what })), fail);
    const link = (src: DragNode, dst: TargetNode, kind: string) =>
      api.addEdge(src.id, dst.id, kind).then((r) => ok(t('dnd.toast.linked', { a: name(src), b: name(dst) }), r.created ? () => api.removeEdge(r.id) : undefined), fail);
    const setDomain = (node: DragNode, key: string, title: string) =>
      api.setDomain(node.id, key).then((r) => ok(t('dnd.toast.domainSet', { title: name(node), domain: title, count: r.reclassified })), fail);
    const reschedule = (task: DragNode, due: string, when: string) =>
      api.updateTask(task.id, { due }).then(
        () => ok(t('dnd.toast.moved', { title: name(task), when }), task.due !== undefined ? () => api.updateTask(task.id, { due: task.due ?? null }) : undefined),
        fail,
      );
    /** A document, mail or note dropped on a day or bucket gets a follow-up task due then. */
    const followUp = (node: DragNode, due: string, when: string) =>
      api.createTask({ title: t('dnd.followUpTitle', { title: name(node) }), due, forNode: node.id }).then(
        (r) => ok(t('dnd.toast.followUp', { title: name(node), when }), () => api.updateTask(r.id, { dismissed: true })),
        fail,
      );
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
                run: () =>
                  api.addCaseMember(target.id, n.id).then((r) => ok(t('cases.toast.added', { a: name(n), b: title }), r.created && r.edgeId ? () => api.removeEdge(r.edgeId!) : undefined), fail),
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
          // A tag dropped on a tag nests under it (an explicit user action, invariant 14).
          if (isTag(n.type) && isTag(target.type))
            return {
              label: t('dnd.nestTag', { title }),
              run: () => api.updateTag(n.id, { parentId: target.id }).then((r) => ok(t('dnd.toast.nested', { a: name(n), b: title, count: r.members }), () => api.updateTag(n.id, { parentId: null })), fail),
            };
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

    return { upload, link, setDomain, reschedule, followUp, complete, ontoNode, ontoCase, ontoDomain, ontoTagName };
  }, [qc, toast, t]);
}

/** Drop target for a whole day: tasks move there, documents, mails and notes get a follow-up, files are uploaded. */
export function useDayDrop(day: string) {
  const t = useT();
  const actions = useDropActions();
  const label = new Intl.DateTimeFormat(intlLocale(), { weekday: 'short', day: 'numeric', month: 'short' }).format(parseYmd(day));
  return useDropTarget({
    files: { label: t('dnd.uploadInbox'), run: (files) => actions.upload(files, {}, t('dnd.uploadInbox')) },
    node: (n) => {
      const kind = dayDropKind(n);
      if (kind === 'move') return { label: t('dnd.moveTo', { date: label }), run: () => actions.reschedule(n, day, label) };
      if (kind === 'followUp') return { label: t('dnd.followUpOn', { date: label }), run: () => actions.followUp(n, day, label) };
      return null;
    },
  });
}

