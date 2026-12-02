import type { JSONContent } from '@tiptap/core';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { Placeholder } from '@tiptap/extensions';
import { EditorContent, useEditor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { useMemo, useRef } from 'react';
import { useT } from '../../i18n';
import { DateChip, Embed, Highlight } from './blocks';
import { mentions, slashCommand } from './extensions';
import { quickText, textDoc } from './quickText';
import { SLASH } from './slash';
import './editor.css';

/** What a quick capture needs from "/": to-dos first, no tables or layout. */
const QUICK_KEYS = ['todo', 'bullet', 'numbered', 'h2', 'date', 'mention', 'embed', 'upload'];
const QUICK_SLASH = QUICK_KEYS.map((k) => SLASH.find((s) => s.key === k)!);

export interface QuickContent {
  doc: JSONContent;
  /** Plain text (Markdown-like): the note's file and the duplicate check. */
  text: string;
}

/**
 * The quick note's text field: a small editor with the page editor's "@" (entries, people, date
 * chips) and a short "/" menu. Loaded lazily, so the "+" button never carries the editor.
 * ⌘↵ saves; Escape closes an open menu first, then the sheet; pasted or dropped files go to
 * `onFiles` (the note's attachments).
 */
export default function QuickEditor({
  initialText,
  placeholder,
  label,
  onChange,
  onSubmit,
  onFiles,
  onPickFiles,
}: {
  initialText?: string | undefined;
  placeholder: string;
  label: string;
  onChange: (c: QuickContent) => void;
  onSubmit: () => void;
  onFiles: (files: File[]) => void;
  onPickFiles: () => void;
}) {
  const t = useT();
  // Callbacks change every render; the editor is built once.
  const cb = useRef({ onChange, onSubmit, onFiles, onPickFiles });
  cb.current = { onChange, onSubmit, onFiles, onPickFiles };
  const extensions = useMemo(
    () => [
      StarterKit.configure({ heading: { levels: [2, 3] }, link: { openOnClick: false, autolink: true, defaultProtocol: 'https' } }),
      TaskList,
      TaskItem.configure({ nested: true, a11y: { checkboxLabel: (_n, checked) => t(checked ? 'editor.todoDone' : 'editor.todoOpen') } }),
      Placeholder.configure({ placeholder }),
      DateChip,
      Highlight,
      Embed,
      mentions(t),
      slashCommand(t, { pickFiles: () => cb.current.onPickFiles() }, QUICK_SLASH),
    ],
    [t, placeholder],
  );
  const editor = useEditor({
    extensions,
    ...(initialText ? { content: textDoc(initialText) } : {}),
    autofocus: 'end',
    editorProps: {
      attributes: { class: 'ed-content qn-editor', 'aria-label': label, 'aria-multiline': 'true', role: 'textbox' },
      handleKeyDown: (_view, e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          cb.current.onSubmit();
          return true;
        }
        // An open "/" or "@" menu takes the Escape; the sheet stays.
        if (e.key === 'Escape' && document.querySelector('.ed-menu')) e.stopPropagation();
        return false;
      },
      handlePaste: (_view, e) => {
        const files = [...(e.clipboardData?.files ?? [])];
        if (!files.length) return false;
        cb.current.onFiles(files);
        return true;
      },
      handleDrop: (_view, e, _slice, moved) => {
        const files = [...(e.dataTransfer?.files ?? [])];
        if (moved || !files.length) return false;
        e.preventDefault();
        e.stopPropagation(); // the sheet's own drop zone would add them again
        cb.current.onFiles(files);
        return true;
      },
    },
    onCreate: ({ editor: ed }) => {
      const doc = ed.getJSON();
      cb.current.onChange({ doc, text: quickText(doc) });
    },
    onUpdate: ({ editor: ed }) => {
      const doc = ed.getJSON();
      cb.current.onChange({ doc, text: quickText(doc) });
    },
  });
  return <EditorContent editor={editor} className="qn-field" />;
}
