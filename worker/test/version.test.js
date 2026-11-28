// The website's version.json must match its files, or phones won't pick up changes.
import { test } from 'node:test';
import { execFileSync } from 'node:child_process';

test('docs/version.json is up to date', () => {
  execFileSync('node', [new URL('../../tools/stamp-version.mjs', import.meta.url).pathname, '--check'], { stdio: 'pipe' });
});
