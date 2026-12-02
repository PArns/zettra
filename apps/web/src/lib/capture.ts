/** A file picked for a quick note: uploaded right away, linked to the note when it is saved. */
export interface CaptureFile {
  key: string;
  name: string;
  state: 'uploading' | 'done' | 'error';
  nodeId?: string;
  /** The same bytes were already stored: the existing entry is attached, never deleted on remove. */
  duplicate?: boolean;
  error?: string;
}

/** What saving a capture needs to know: still uploading, failed, and the node ids to attach. */
export function captureState(text: string, files: CaptureFile[]) {
  const pending = files.filter((f) => f.state === 'uploading').length;
  const failed = files.filter((f) => f.state === 'error').length;
  const ids = [...new Set(files.flatMap((f) => (f.state === 'done' && f.nodeId ? [f.nodeId] : [])))];
  // Text or files are enough on their own; a failed file must be removed first, so nothing is lost silently.
  const canSave = (text.trim().length > 0 || files.length > 0) && failed === 0;
  return { pending, failed, ids, canSave };
}

