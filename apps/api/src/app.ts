import Fastify, { type FastifyInstance, type FastifyServerOptions } from 'fastify';
import cookie from '@fastify/cookie';
import helmet from '@fastify/helmet';
import { sql } from 'drizzle-orm';
import { InvalidTransitionError, LIMITS } from '@askbox/shared';
import { HttpError } from './lib/errors';
import type { AppContext } from './services/context';
import { publicRoutes } from './routes/public';
import { authRoutes } from './routes/auth';
import { staffRoutes } from './routes/staff';
import { readerRoutes } from './routes/reader';
import { adminRoutes } from './routes/admin';

/**
 * ANONYMITY: request logs carry only method, path, status and timing. No IP, no headers
 * (which hold the device token), no bodies. Question text never reaches the logs.
 */
export function loggerOptions(
  level: string,
  stream?: NodeJS.WritableStream,
): FastifyServerOptions['logger'] {
  if (level === 'silent' && !stream) return false;
  return {
    level,
    ...(stream ? { stream } : {}),
    serializers: {
      req: (req: { method?: string; url?: string; id?: string }) => ({
        id: req.id,
        method: req.method,
        url: req.url?.split('?')[0],
      }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
    },
    redact: {
      paths: ['req.headers', 'req.body', 'req.remoteAddress', 'body', 'headers'],
      remove: true,
    },
  };
}

function trustProxyOption(v: string): boolean | string {
  if (v === 'true') return true;
  if (v === 'false' || v === '') return false;
  return v;
}

export async function buildApp(
  ctx: AppContext,
  opts: { logStream?: NodeJS.WritableStream } = {},
): Promise<FastifyInstance> {
  const app = Fastify({
    logger: loggerOptions(opts.logStream ? 'info' : ctx.env.LOG_LEVEL, opts.logStream),
    trustProxy: trustProxyOption(ctx.env.TRUST_PROXY),
    bodyLimit: LIMITS.maxBodyBytes,
    forceCloseConnections: true,
  });

  await app.register(cookie);
  await app.register(helmet, {
    // The API only serves JSON, images and downloads; the web app's CSP is set by Nginx.
    contentSecurityPolicy: {
      useDefaults: false,
      directives: {
        defaultSrc: ["'none'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:'],
      },
    },
    crossOriginResourcePolicy: { policy: 'same-origin' },
    hsts: ctx.env.NODE_ENV === 'production',
  });

  app.setErrorHandler((error, req, reply) => {
    const err = error as Error & { statusCode?: number };
    if (err instanceof HttpError) {
      return reply
        .code(err.statusCode)
        .headers(err.headers)
        .send({ error: err.code, message: err.message });
    }
    if (err instanceof InvalidTransitionError) {
      return reply.code(409).send({ error: 'invalid_transition', message: err.message });
    }
    const pgCode =
      (err as { code?: string; cause?: { code?: string } }).code ??
      (err as { cause?: { code?: string } }).cause?.code;
    if (pgCode === '23505') {
      return reply
        .code(409)
        .send({ error: 'duplicate', message: 'That already exists (check the slug or email).' });
    }
    const status = err.statusCode;
    if (status && status >= 400 && status < 500) {
      return reply.code(status).send({ error: 'bad_request', message: err.message });
    }
    // Log only the error, never the request body. Drizzle query errors embed the SQL
    // parameters (which can include question text) in their message, so log only the cause.
    const safe =
      err.name === 'DrizzleQueryError'
        ? { name: err.name, code: pgCode, message: (err.cause as Error | undefined)?.message }
        : { name: err.name, message: err.message, stack: err.stack };
    req.log.error({ err: safe }, 'request failed');
    return reply.code(500).send({ error: 'server_error', message: 'Something went wrong.' });
  });

  app.setNotFoundHandler((_req, reply) =>
    reply.code(404).send({ error: 'not_found', message: 'Not found' }),
  );

  // Liveness only: no database query, so keep-awake pings and platform health checks don't keep
  // a scale-to-zero database (Neon free) running all month.
  app.get('/api/ping', async () => ({ ok: true }));

  // Readiness: also checks the database.
  app.get('/api/health', async (_req, reply) => {
    try {
      await ctx.db.execute(sql`select 1`);
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  await app.register((i) => publicRoutes(i, ctx), { prefix: '/api/public' });
  await app.register((i) => authRoutes(i, ctx), { prefix: '/api/auth' });
  await app.register((i) => staffRoutes(i, ctx), { prefix: '/api/staff' });
  await app.register((i) => readerRoutes(i, ctx), { prefix: '/api/reader' });
  await app.register((i) => adminRoutes(i, ctx), { prefix: '/api/admin' });

  return app;
}
