import { PGlite } from '@electric-sql/pglite';
import { drizzle } from 'drizzle-orm/pglite';
import { migrate } from 'drizzle-orm/pglite/migrator';
import type { FastifyInstance } from 'fastify';
import { randomBytes, randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { ANON_TOKEN_HEADER } from '@askbox/shared';
import { buildApp } from '../src/app';
import { createContext } from '../src/context';
import type { Db } from '../src/db/client';
import * as schema from '../src/db/schema';
import { seed } from '../src/db/seed';
import { parseEnv } from '../src/env';
import { MemoryRateLimitStore } from '../src/lib/rateLimit';
import type { AppContext } from '../src/services/context';

export const ADMIN = { email: 'admin@test.local', password: 'correct-horse-battery' };

export interface TestApp {
  app: FastifyInstance;
  ctx: AppContext;
  db: Db;
  pg: PGlite;
  eventId: string;
  close: (keepDb?: boolean) => Promise<void>;
}

/** Full API on an in-process Postgres (PGlite), migrated and seeded. */
export async function createTestApp(
  opts: {
    listen?: boolean;
    voteDebounceMs?: number;
    logStream?: NodeJS.WritableStream;
    pg?: PGlite;
    env?: Record<string, string>;
  } = {},
): Promise<TestApp> {
  const pg = opts.pg ?? new PGlite();
  const db = drizzle(pg, { schema }) as unknown as Db;
  await migrate(drizzle(pg), {
    migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)),
  });
  const env = parseEnv({
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: 'postgres://unused/test',
    JWT_SECRET: 'test-secret-test-secret-test-secret-123',
    PUBLIC_BASE_URL: 'https://ask.test',
    ...opts.env,
  });
  const ctx = createContext({
    db,
    env,
    rateStore: new MemoryRateLimitStore(),
    voteDebounceMs: opts.voteDebounceMs ?? 50,
  });
  const { eventId } = await seed(db, { adminEmail: ADMIN.email, adminPassword: ADMIN.password });
  const app = await buildApp(ctx, { logStream: opts.logStream });
  ctx.rt.attach(app.server);
  app.addHook('preClose', async () => ctx.rt.close());
  if (opts.listen) await app.listen({ port: 0, host: '127.0.0.1' });
  else await app.ready();
  return {
    app,
    ctx,
    db,
    pg,
    eventId,
    close: async (keepDb = false) => {
      await app.close();
      await ctx.limiter.close();
      if (!keepDb) await pg.close();
    },
  };
}

export const newDeviceToken = () => randomBytes(24).toString('base64url');

export function audience(token: string) {
  return { [ANON_TOKEN_HEADER]: token };
}

export async function login(app: FastifyInstance, email = ADMIN.email, password = ADMIN.password) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { email, password },
  });
  if (res.statusCode !== 200) throw new Error(`login failed: ${res.body}`);
  return { authorization: `Bearer ${res.json<{ accessToken: string }>().accessToken}` };
}

export async function sessionIds(t: TestApp) {
  const res = await t.app.inject({ method: 'GET', url: '/api/public/events/love-and-money-2026' });
  return res.json<{ sessions: { id: string; slug: string }[] }>().sessions;
}

export async function submit(
  app: FastifyInstance,
  sessionId: string,
  token: string,
  body: string,
  extra: Record<string, unknown> = {},
  headers: Record<string, string> = {},
) {
  return app.inject({
    method: 'POST',
    url: `/api/public/sessions/${sessionId}/questions`,
    headers: { ...audience(token), ...headers },
    payload: { body, clientRef: randomUUID(), ...extra },
  });
}
