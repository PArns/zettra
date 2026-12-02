/**
 * PostCSS plugin (used by vite.config.ts): makes every `@media (prefers-color-scheme: …)` block
 * follow the theme switch instead of only the OS. Each block becomes
 *   (a) the same rules, unconditional, scoped to `<html data-theme="dark">` (or "light"), and
 *   (b) the original media block, scoped to `<html data-theme="system">`.
 * Scoping uses `:where()`, so specificity — and with it the cascade — stays as written.
 */
const QUERY = /\(\s*prefers-color-scheme\s*:\s*(dark|light)\s*\)/;

interface Rule {
  selectors: string[];
  parent?: { type: string; name?: string };
}
interface Media {
  params: string;
  nodes?: unknown[];
  clone(): Media;
  walkRules(cb: (rule: Rule) => void): void;
  before(nodes: unknown): void;
}
interface Root {
  walkAtRules(name: string, cb: (media: Media) => void): void;
}

/** `sel` applies only under `<html data-theme="theme">`, with unchanged specificity. */
export function scopeSelector(sel: string, theme: string): string {
  const guard = `[data-theme="${theme}"]`;
  const head = /^(:root|html)(?![\w-])/.exec(sel)?.[1];
  return head ? `${head}:where(${guard})${sel.slice(head.length)}` : `:where(:root${guard}) ${sel}`;
}

function scope(block: Media, theme: string) {
  block.walkRules((rule) => {
    if (rule.parent?.type === 'atrule' && /keyframes$/.test(rule.parent.name ?? '')) return;
    rule.selectors = rule.selectors.map((s) => scopeSelector(s, theme));
  });
}

export function themeMedia() {
  return {
    postcssPlugin: 'zettra-theme-media',
    Once(root: Root) {
      const blocks: Media[] = [];
      root.walkAtRules('media', (m) => void (QUERY.test(m.params) && blocks.push(m)));
      for (const media of blocks) {
        if (media.params.includes(',')) throw new Error(`theme-media: media query lists are not supported: @media ${media.params}`);
        const theme = QUERY.exec(media.params)![1]!;
        // What is left once the colour-scheme condition is gone, e.g. "(min-width: 701px)".
        const rest = media.params
          .replace(QUERY, ' ')
          .replace(/\band\s+and\b/, 'and')
          .replace(/^\s*and\b|\band\s*$/g, '')
          .trim();
        const forced = media.clone();
        scope(forced, theme);
        if (rest) {
          forced.params = rest;
          media.before(forced);
        } else media.before([...(forced.nodes ?? [])]);
        scope(media, 'system');
      }
    },
  };
}
themeMedia.postcss = true;
