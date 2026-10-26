import { Redis } from 'ioredis';
import { buildApp } from './app';
import { createContext } from './context';
import { createPgDb } from './db/client';
import { loadEnv } from './env';
import { MemoryRateLimitStore, RedisRateLimitStore } from './lib/rateLimit';

async function main() {
  const env = loadEnv();
  const { db, close: closeDb } = createPgDb(env.DATABASE_URL, env.DATABASE_POOL_MAX);

  let redis: { main: Redis; pub: Redis; sub: Redis } | null = null;
  if (env.REDIS_URL) {
    const main = new Redis(env.REDIS_URL, { maxRetriesPerRequest: 2 });
    redis = { main, pub: main.duplicate(), sub: main.duplicate() };
  }

  const ctx = createContext({
    db,
    env,
    rateStore: redis ? new RedisRateLimitStore(redis.main) : new MemoryRateLimitStore(),
  });
  const app = await buildApp(ctx);
  ctx.rt.attach(app.server, redis ? { pub: redis.pub, sub: redis.sub } : undefined);

  app.addHook('preClose', async () => {
    await ctx.rt.close();
  });
  app.addHook('onClose', async () => {
    await ctx.limiter.close();
    await closeDb();
    if (redis) await Promise.all([redis.main.quit(), redis.pub.quit(), redis.sub.quit()]);
  });

  let shuttingDown = false;
  for (const signal of ['SIGINT', 'SIGTERM'] as const) {
    process.on(signal, () => {
      if (shuttingDown) return;
      shuttingDown = true;
      app.log.info(`${signal} received, shutting down`);
      app
        .close()
        .then(() => process.exit(0))
        .catch(() => process.exit(1));
      setTimeout(() => process.exit(1), 10_000).unref();
    });
  }

  await app.listen({ host: env.HOST, port: env.PORT });
  app.log.info(
    `AskBox API ready (${redis ? 'Redis adapter' : 'single-instance mode'}) — public URL ${env.PUBLIC_BASE_URL}`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
