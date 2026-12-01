// Fails the build when the minified CSS lost the unprefixed `backdrop-filter` (Chrome needs it).
import { readdirSync, readFileSync } from 'node:fs';

const dir = new URL('../dist/assets/', import.meta.url);
const css = readdirSync(dir).filter((f) => f.endsWith('.css')).map((f) => readFileSync(new URL(f, dir), 'utf8')).join('\n');
const count = css.match(/[^-]backdrop-filter/g)?.length ?? 0;
if (count === 0) {
  console.error('check:css: no unprefixed backdrop-filter in dist/assets/*.css');
  process.exit(1);
}
console.log(`check:css: ${count} unprefixed backdrop-filter declarations`);
