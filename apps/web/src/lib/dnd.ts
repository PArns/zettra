import { useRef, useState, useSyncExternalStore, type DragEvent } from 'react';

/**
 * Native HTML5 drag & drop, shared by every source and target in the app.
 *
 * A dragged node carries `{id, type, title}` under `NODE_MIME`. Browsers hide `getData` until the
 * drop, so the payload is also kept in module state while the drag runs: that lets a target decide
 * during `dragover` whether it accepts the node and what it would do ("Bereich: Arbeit"). The label
 * of the target under the pointer goes to a small store that the shell shows as a hint pill.
 */

export const NODE_MIME = 'application/x-zettra-node';

export interface DragNode {
  id: string;
  type: string;
  title: string | null;
  /** Set for tasks dragged out of the Zia feed. */
  bucket?: string;
  /** Set for a member dragged out of a case's timeline. */
  caseId?: string;
  /** A task's due date before the drag (YYYY-MM-DD or null), so a move can be undone. */
  due?: string | null;
}

export type DragMode = 'files' | 'node' | 'task' | 'member' | null;

interface DragState {
  mode: DragMode;
  hint: string | null;
}

let state: DragState = { mode: null, hint: null };
let dragging: DragNode | null = null;
const listeners = new Set<() => void>();

function emit(next: Partial<DragState>) {
  const merged = { ...state, ...next };
  if (merged.mode === state.mode && merged.hint === state.hint) return;
  state = merged;
  if (typeof document !== 'undefined') {
    if (state.mode) document.body.dataset.drag = state.mode;
    else delete document.body.dataset.drag;
  }
  for (const l of listeners) l();
}

/** Mode and hint of the drag in progress, for the shell's banner and the "done" zone. */
export function useDragState(): DragState {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => state,
  );
}

export function setDragMode(mode: DragMode) {
  emit(mode ? { mode } : { mode: null, hint: null });
}

export function setDropHint(hint: string | null) {
  emit({ hint });
}

export function draggedNode(): DragNode | null {
  return dragging;
}

/** Touch screens keep native scrolling and long-press; dragging is offered on fine pointers. */
export function canDrag(): boolean {
  try {
    return typeof window !== 'undefined' && window.matchMedia('(pointer: fine)').matches;
  } catch {
    return true;
  }
}

/** Props that make an element a drag source for `node`. */
export function nodeDragProps(node: DragNode) {
  if (!canDrag()) return {};
  return {
    draggable: true,
    onDragStart: (e: DragEvent) => {
      e.stopPropagation();
      e.dataTransfer.setData(NODE_MIME, JSON.stringify(node));
      e.dataTransfer.setData('text/plain', node.title ?? node.id);
      e.dataTransfer.effectAllowed = 'copyLink';
      dragging = node;
      setDragMode(node.bucket ? 'task' : node.caseId ? 'member' : 'node');
    },
    onDragEnd: () => {
      dragging = null;
      setDragMode(null);
    },
  };
}

export interface DropAction {
  /** What will happen, shown while hovering ("Als Notiz an Termin hängen"). */
  label: string;
  run: () => unknown;
}

export interface DropSpec {
  /** Files from the OS. Their names are hidden until the drop, so the label is fixed. */
  files?: { label: string; run: (files: File[]) => unknown };
  node?: (node: DragNode) => DropAction | null;
}

function hasFiles(e: DragEvent): boolean {
  return [...(e.dataTransfer?.types ?? [])].includes('Files');
}

/**
 * Makes an element a drop target. Returns props to spread and whether something acceptable is
 * over it. A target that accepts stops the event, so the global "into the inbox" drop and outer
 * targets stay out of it; one that does not lets it bubble on.
 */
export function useDropTarget(spec: DropSpec | null) {
  const [over, setOver] = useState(false);
  const specRef = useRef(spec);
  specRef.current = spec;

  const preview = (e: DragEvent): string | null => {
    const s = specRef.current;
    if (!s) return null;
    if (hasFiles(e)) return s.files?.label ?? null;
    if ([...(e.dataTransfer?.types ?? [])].includes(NODE_MIME) && dragging && s.node) return s.node(dragging)?.label ?? null;
    return null;
  };

  const props = {
    onDragEnter: (e: DragEvent) => {
      const label = preview(e);
      if (!label) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(true);
      setDropHint(label);
    },
    onDragOver: (e: DragEvent) => {
      const label = preview(e);
      if (!label) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer.dropEffect = hasFiles(e) ? 'copy' : 'link';
      if (state.hint !== label) setDropHint(label);
    },
    onDragLeave: (e: DragEvent) => {
      if (e.currentTarget.contains(e.relatedTarget as Node | null)) return;
      if (!over) return;
      setOver(false);
      setDropHint(null);
    },
    onDrop: (e: DragEvent) => {
      // Something inside already took the drop (files dropped into a note's text).
      if (e.defaultPrevented) {
        e.stopPropagation();
        setOver(false);
        setDragMode(null);
        return;
      }
      const s = specRef.current;
      if (!s || !preview(e)) return;
      e.preventDefault();
      e.stopPropagation();
      setOver(false);
      let action: DropAction | null = null;
      if (hasFiles(e)) {
        const files = [...e.dataTransfer.files];
        const f = s.files;
        if (files.length && f) action = { label: f.label, run: () => f.run(files) };
      } else {
        const raw = e.dataTransfer.getData(NODE_MIME);
        let node = dragging;
        try {
          if (raw) node = JSON.parse(raw) as DragNode;
        } catch {
          /* keep the module copy */
        }
        if (node && s.node) action = s.node(node);
      }
      dragging = null;
      setDragMode(null);
      void action?.run();
    },
  };
  return { over, props };
}

/**
 * What a drop on a calendar day or a "Zu erledigen" bucket does with a node: a task moves (its due
 * date), an entry with content gets a follow-up task, the rest (people, topics, events) nothing.
 */
export function canFollowUp(n: Pick<DragNode, 'type' | 'bucket' | 'caseId'>): boolean {
  return !n.bucket && !n.caseId && ['document', 'email', 'note', 'transcript', 'case'].includes(n.type);
}

export function dayDropKind(n: Pick<DragNode, 'type' | 'bucket' | 'caseId'>): 'move' | 'followUp' | null {
  if (n.bucket || n.type === 'task') return 'move';
  return canFollowUp(n) ? 'followUp' : null;
}

/** Local calendar date as YYYY-MM-DD, `offset` days from today. */
export function isoDay(offset = 0): string {
  const d = new Date();
  d.setDate(d.getDate() + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** The due dates a task gets when it is dropped on a feed bucket; `soonDays` is the reminder horizon. */
export function dueForBucket(bucket: 'today' | 'week' | 'later', soonDays = 7): string {
  if (bucket === 'today') return isoDay(0);
  // Past the horizon, or the task would land in "soon" again.
  if (bucket === 'later') return isoDay(Math.max(14, soonDays + 1));
  // End of this week (Sunday), but inside the horizon; on a Sunday, tomorrow, so the task leaves "today".
  const dow = new Date().getDay();
  return isoDay(Math.min(dow === 0 ? 1 : 7 - dow, soonDays));
}
