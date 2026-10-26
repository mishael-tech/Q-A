// Runs before the Vercel build. Makes sure the two places that name the API host agree:
//  - vercel.json's /api rewrite (HTTP calls, proxied so cookies stay first-party)
//  - VITE_API_ORIGIN (the realtime connection, which Vercel can't proxy)
// A mismatch would give a site where pages load but live updates silently fail.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const config = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8'));
const rewrite = config.rewrites?.find((r) => r.source === '/api/:path*');
const fail = (msg) => {
  console.error(`\n✗ Vercel config: ${msg}\n  See DEPLOY.md → "Vercel + Render + Neon".\n`);
  process.exit(1);
};

if (!rewrite) fail('vercel.json has no "/api/:path*" rewrite.');
const proxied = new URL(rewrite.destination).origin;
const envOrigin = (process.env.VITE_API_ORIGIN ?? '').replace(/\/+$/, '');

if (!envOrigin) fail('set the VITE_API_ORIGIN environment variable in the Vercel project.');
let parsed;
try {
  parsed = new URL(envOrigin);
} catch {
  fail(`VITE_API_ORIGIN "${envOrigin}" is not a valid URL.`);
}
if (parsed.origin !== envOrigin)
  fail(`VITE_API_ORIGIN must be an origin only (no path), e.g. ${parsed.origin}`);
if (parsed.protocol !== 'https:') fail('VITE_API_ORIGIN must use https.');
if (proxied !== envOrigin)
  fail(
    `vercel.json proxies /api to ${proxied} but VITE_API_ORIGIN is ${envOrigin}. ` +
      'Edit the rewrite destination in apps/web/vercel.json so they match.',
  );

console.log(`✓ Vercel config OK — API at ${envOrigin}`);
