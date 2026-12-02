import { preprocessCSS, resolveConfig } from 'vite';
import { describe, expect, it } from 'vitest';
import { scopeSelector, themeMedia } from './themeMedia';

async function run(css: string): Promise<string> {
  const config = await resolveConfig({ configFile: false, logLevel: 'silent', css: { postcss: { plugins: [themeMedia()] } } }, 'serve');
  const out = await preprocessCSS(css, '/x.css', config);
  return out.code.replace(/\s+/g, ' ').trim();
}

describe('themeMedia', () => {
  it('scopes selectors without changing specificity', () => {
    expect(scopeSelector(':root', 'dark')).toBe(':root:where([data-theme="dark"])');
    expect(scopeSelector('html.x', 'dark')).toBe('html:where([data-theme="dark"]).x');
    expect(scopeSelector('.a > .b::before', 'system')).toBe(':where(:root[data-theme="system"]) .a > .b::before');
    expect(scopeSelector('.htmlish', 'dark')).toBe(':where(:root[data-theme="dark"]) .htmlish');
  });

  it('forces a dark block on data-theme=dark and keeps the media block for system', async () => {
    const out = await run('@media (prefers-color-scheme: dark) { :root { --bg: black; } .a, .b { color: white; } }');
    expect(out).toBe(
      ':root:where([data-theme="dark"]) { --bg: black; } :where(:root[data-theme="dark"]) .a, :where(:root[data-theme="dark"]) .b { color: white; } ' +
        '@media (prefers-color-scheme: dark) { :root:where([data-theme="system"]) { --bg: black; } :where(:root[data-theme="system"]) .a, :where(:root[data-theme="system"]) .b { color: white; } }',
    );
  });

  it('keeps the other conditions of a combined query', async () => {
    const out = await run('@media (min-width: 701px) and (prefers-color-scheme: dark) { .p { color: red; } }');
    expect(out).toBe(
      '@media (min-width: 701px) { :where(:root[data-theme="dark"]) .p { color: red; } } ' +
        '@media (min-width: 701px) and (prefers-color-scheme: dark) { :where(:root[data-theme="system"]) .p { color: red; } }',
    );
  });

  it('maps light blocks to data-theme=light and leaves other media alone', async () => {
    const out = await run('@media (prefers-color-scheme: light) and (hover: hover) { .l { color: blue; } } @media (max-width: 9px) { .m { color: red; } }');
    expect(out).toBe(
      '@media (hover: hover) { :where(:root[data-theme="light"]) .l { color: blue; } } ' +
        '@media (prefers-color-scheme: light) and (hover: hover) { :where(:root[data-theme="system"]) .l { color: blue; } } @media (max-width: 9px) { .m { color: red; } }',
    );
  });
});
