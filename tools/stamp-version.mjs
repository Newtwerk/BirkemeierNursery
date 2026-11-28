// Stamps a version on the website so phones always load the newest copy.
// - Works out a fingerprint of every .html/.js/.css file in docs/.
// - Adds ?v=<fingerprint> to every script, stylesheet and module import, so a new
//   version has new web addresses and nothing old can come from a phone's cache.
// - Writes docs/version.json, which open pages check to reload themselves.
// Run after changing anything in docs/:  node tools/stamp-version.mjs
// (With --check it only reports whether everything is stamped and up to date.)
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

// Module imports: from './x.js' / import './x.js' / import('./x.js'); and in HTML: src/href of local js/css.
const JS_IMPORT = /((?:\bfrom|\bimport)\s*\(?\s*)(['"])(\.{1,2}\/[^'"?]+\.js)(?:\?v=[0-9a-f]+)?\2/g;
const HTML_REF = /\b(src|href)="((?:js|css)\/[^"?]+\.(?:js|css))(?:\?v=[0-9a-f]+)?"/g;
const stamp = (f, text, v) =>
  f.endsWith('.js')
    ? text.replace(JS_IMPORT, (_, pre, q, path) => `${pre}${q}${path}${v ? `?v=${v}` : ''}${q}`)
    : f.endsWith('.html')
      ? text.replace(HTML_REF, (_, attr, path) => `${attr}="${path}${v ? `?v=${v}` : ''}"`)
      : text;

const original = Object.fromEntries(files.map((f) => [f, readFileSync(join(docs, f), 'utf8')]));
const hash = createHash('sha256');
for (const f of files) hash.update(f + '\0').update(stamp(f, original[f], ''));
const version = hash.digest('hex').slice(0, 12);
const stamped = Object.fromEntries(files.map((f) => [f, stamp(f, original[f], version)]));
const versionJson = JSON.stringify({ version, files }, null, 1) + '\n';
const target = join(docs, 'version.json');
let current = '';
try { current = readFileSync(target, 'utf8'); } catch {}

const changed = files.filter((f) => stamped[f] !== original[f]);
if (process.argv.includes('--check')) {
  if (current !== versionJson || changed.length) {
    console.error('The website version stamp is out of date. Run: node tools/stamp-version.mjs');
    process.exit(1);
  }
} else {
  for (const f of changed) writeFileSync(join(docs, f), stamped[f]);
  if (current !== versionJson) writeFileSync(target, versionJson);
  if (changed.length || current !== versionJson) console.log(`Website version ${version}`);
}
