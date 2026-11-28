// Writes docs/version.json: a fingerprint of every website file plus the list
// of files. The website checks it so phones load a new version right away.
// Run after changing anything in docs/:  node tools/stamp-version.mjs
// (With --check it only reports whether version.json is up to date.)
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const docs = fileURLToPath(new URL('../docs/', import.meta.url));
const walk = (dir) =>
  readdirSync(dir).sort().flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
const files = walk(docs)
  .map((p) => relative(docs, p).split('\\').join('/'))
  .filter((f) => f !== 'version.json' && /\.(html|js|css)$/.test(f));
const hash = createHash('sha256');
for (const f of files) hash.update(f + '\0').update(readFileSync(join(docs, f)));
const out = JSON.stringify({ version: hash.digest('hex').slice(0, 12), files }, null, 1) + '\n';

const target = join(docs, 'version.json');
let current = '';
try { current = readFileSync(target, 'utf8'); } catch {}
if (process.argv.includes('--check')) {
  if (current !== out) {
    console.error('docs/version.json is out of date. Run: node tools/stamp-version.mjs');
    process.exit(1);
  }
} else if (current !== out) {
  writeFileSync(target, out);
  console.log('docs/version.json updated');
}
