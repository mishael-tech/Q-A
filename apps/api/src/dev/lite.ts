/**
 * Zero-setup local mode: the real API on an embedded Postgres (PGlite) stored in
 * apps/api/.pglite. No Docker, no Postgres install. For trying things out and demos only;
 * production always uses real Postgres.
 *
 *   pnpm dev:lite      (from the repo root; also starts the web app)
 */
import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import { buildApp } from '../app';
import { createContext } from '../context';
import type { Db } from '../db/client';
import * as schema from '../db/schema';
import { seed, SAMPLE_EVENT_SLUG } from '../db/seed';
import { parseEnv } from '../env';
import { MemoryRateLimitStore } from '../lib/rateLimit';

const dataDir = process.env.PGLITE_DIR ?? './.pglite';
const pg = new PGlite(dataDir);
await migrate(drizzle(pg), { migrationsFolder: process.env.MIGRATIONS_DIR ?? './drizzle' });
const db = drizzle(pg, { schema }) as unknown as Db;

const env = parseEnv({
  NODE_ENV: 'development',
  LOG_LEVEL: process.env.LOG_LEVEL ?? 'info',
  PORT: process.env.PORT ?? '4000',
  HOST: process.env.HOST ?? '127.0.0.1',
  DATABASE_URL: 'postgres://pglite/local',
  JWT_SECRET: process.env.JWT_SECRET ?? 'dev-lite-secret-not-for-production-0123456789',
  PUBLIC_BASE_URL: process.env.PUBLIC_BASE_URL ?? 'http://localhost:5173',
  COOKIE_SECURE: 'false',
});

const adminEmail = process.env.SEED_ADMIN_EMAIL ?? 'admin@askbox.local';
const adminPassword = process.env.SEED_ADMIN_PASSWORD || 'admin-password-123';
const seeded = await seed(db, { adminEmail, adminPassword });

const ctx = createContext({ db, env, rateStore: new MemoryRateLimitStore() });
const app = await buildApp(ctx);
ctx.rt.attach(app.server);
app.addHook('preClose', async () => ctx.rt.close());
app.addHook('onClose', async () => {
  await ctx.limiter.close();
  await pg.close();
});
for (const sig of ['SIGINT', 'SIGTERM'] as const) {
  process.once(sig, () => void app.close().then(() => process.exit(0)));
}

await app.listen({ host: env.HOST, port: env.PORT });
console.log(`
  AskBox (lite mode, data in ${dataDir})
  Audience:  ${env.PUBLIC_BASE_URL}/${SAMPLE_EVENT_SLUG}
  Staff:     ${env.PUBLIC_BASE_URL}/staff   (${adminEmail} / ${seeded.adminPassword ?? '(existing password)'})
`);
