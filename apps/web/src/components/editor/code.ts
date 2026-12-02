import { Extension } from '@tiptap/core';
import type { Node as PmNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/** The highlighter's tree (hast), as far as we read it. */
interface HNode {
  type: string;
  value?: string;
  properties?: { className?: string[] };
  children?: HNode[];
}
interface Lowlight {
  highlight: (lang: string, code: string) => HNode;
  highlightAuto: (code: string) => HNode;
  registered: (lang: string) => boolean;
}
type Span = [from: number, to: number, cls: string];

let lowlight: Lowlight | null = null;
let loading: Promise<void> | null = null;
/** Highlighting per (language, text): typing elsewhere never re-highlights a code block. */
const cache = new Map<string, Span[]>();
const key = new PluginKey<DecorationSet>('codeHighlight');
const MAX_CODE = 20_000;

function spans(tree: HNode): Span[] {
  const out: Span[] = [];
  let at = 0;
  const walk = (n: HNode, cls: string) => {
    if (n.type === 'text') {
      const len = n.value?.length ?? 0;
      if (cls && len) out.push([at, at + len, cls]);
      at += len;
      return;
    }
    const own = n.properties?.className?.join(' ') ?? '';
    for (const c of n.children ?? []) walk(c, own ? `${cls} ${own}`.trim() : cls);
  };
  walk(tree, '');
  return out;
}

function highlight(lang: string, text: string): Span[] {
  const k = `${lang}\0${text}`;
  let hit = cache.get(k);
  if (!hit) {
    hit = spans(lang && lowlight!.registered(lang) ? lowlight!.highlight(lang, text) : lowlight!.highlightAuto(text));
    if (cache.size > 300) cache.clear();
    cache.set(k, hit);
  }
  return hit;
}

function decorate(doc: PmNode): DecorationSet {
  if (!lowlight) return DecorationSet.empty;
  const decos: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name !== 'codeBlock') return node.isBlock;
    const text = node.textContent;
    if (text && text.length <= MAX_CODE)
      for (const [from, to, cls] of highlight(String(node.attrs.language ?? ''), text)) decos.push(Decoration.inline(pos + 1 + from, pos + 1 + to, { class: cls }));
    return false;
  });
  return DecorationSet.create(doc, decos);
}

const hasCode = (doc: PmNode) => {
  let found = false;
  doc.descendants((n) => !found && (n.type.name === 'codeBlock' ? ((found = true), false) : n.isBlock));
  return found;
};

/**
 * Syntax colours for code blocks. The highlighter (lowlight, ~common languages) is loaded only once
 * a page actually has a code block, so ordinary notes never download it.
 */
export const CodeHighlight = Extension.create({
  name: 'codeHighlight',
  addProseMirrorPlugins: () => [
    new Plugin({
      key,
      state: {
        init: (_, state) => decorate(state.doc),
        apply: (tr, old, _prev, state) => (tr.docChanged || tr.getMeta(key) ? decorate(state.doc) : old.map(tr.mapping, tr.doc)),
      },
      props: { decorations: (state) => key.getState(state) },
      view: (view) => {
        let asked = false;
        const ensure = () => {
          if (asked || lowlight || !hasCode(view.state.doc)) return;
          asked = true;
          loading ??= import('lowlight').then(({ common, createLowlight }) => {
            lowlight = createLowlight(common) as unknown as Lowlight;
          });
          void loading.then(() => !view.isDestroyed && view.dispatch(view.state.tr.setMeta(key, true)));
        };
        ensure();
        return { update: ensure };
      },
    }),
  ],
});
