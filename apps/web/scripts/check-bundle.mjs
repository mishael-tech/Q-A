// Checks the audience performance budget: JS needed to render /{eventSlug} must stay under
// 120 KB gzipped. Walks the Vite manifest from index.html through its static imports only
// (lazy staff/reader/projector chunks are excluded, since phones never load them).
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const BUDGET = 120 * 1024;
const dist = join(dirname(fileURLToPath(import.meta.url)), '..', 'dist');
const manifest = JSON.parse(readFileSync(join(dist, '.vite', 'manifest.json'), 'utf8'));

const seen = new Set();
function walk(key) {
  if (seen.has(key)) return;
  seen.add(key);
  for (const imp of manifest[key]?.imports ?? []) walk(imp);
}
walk('index.html');

let total = 0;
const rows = [];
for (const key of seen) {
  const file = manifest[key].file;
  if (!file.endsWith('.js')) continue;
  const gz = gzipSync(readFileSync(join(dist, file)), { level: 9 }).length;
  total += gz;
  rows.push([file, gz]);
}
const css = (manifest['index.html'].css ?? []).reduce(
  (n, f) => n + gzipSync(readFileSync(join(dist, f)), { level: 9 }).length,
  0,
);

for (const [f, gz] of rows.sort((a, b) => b[1] - a[1]))
  console.log(`${(gz / 1024).toFixed(1).padStart(7)} KB  ${f}`);
console.log(`\nAudience JS (gzip): ${(total / 1024).toFixed(1)} KB / budget ${BUDGET / 1024} KB`);
console.log(`Audience CSS (gzip): ${(css / 1024).toFixed(1)} KB`);
if (total > BUDGET) {
  console.error('Over budget!');
  process.exit(1);
}
