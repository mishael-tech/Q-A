import { z } from 'zod';

const bool = z
  .enum(['true', 'false', '1', '0', ''])
  .optional()
  .transform((v) => (v === undefined || v === '' ? undefined : v === 'true' || v === '1'));

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
    HOST: z.string().default('0.0.0.0'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    DATABASE_URL: z.string().url(),
    DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(20),
    /** Optional. When set, Socket.IO and rate limits are shared across API instances. */
    REDIS_URL: z
      .string()
      .url()
      .optional()
      .or(z.literal('').transform(() => undefined)),
    JWT_SECRET: z.string().min(32, 'JWT_SECRET must be at least 32 characters'),
    /** Public origin of the app, e.g. https://ask.example.com — used in QR codes and links. */
    PUBLIC_BASE_URL: z
      .string()
      .url()
      .transform((u) => u.replace(/\/+$/, '')),
    /**
     * Extra web origins allowed to open the realtime connection cross-origin, comma-separated.
     * Only needed when the web app is hosted separately (e.g. Vercel + Render). Leave empty for
     * same-origin deployments (Docker + Nginx, PM2).
     */
    CORS_ORIGINS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((o) => o.trim().replace(/\/+$/, ''))
          .filter(Boolean),
      )
      .pipe(z.array(z.string().url())),
    /** Which proxies to trust for X-Forwarded-For (proxy-addr syntax). */
    TRUST_PROXY: z.string().default('loopback,linklocal,uniquelocal'),
    COOKIE_SECURE: bool,
    MIGRATIONS_DIR: z.string().default('./drizzle'),
  })
  .transform((e) => ({
    ...e,
    COOKIE_SECURE: e.COOKIE_SECURE ?? e.NODE_ENV === 'production',
  }));

export type Env = z.infer<typeof envSchema>;

/** Validates environment variables at boot and exits with a readable message if any are wrong. */
export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  const parsed = envSchema.safeParse(source);
  if (!parsed.success) {
    const lines = parsed.error.issues.map((i) => `  - ${i.path.join('.')}: ${i.message}`);
    console.error(`Invalid environment configuration:\n${lines.join('\n')}`);
    process.exit(1);
  }
  return parsed.data;
}

export function parseEnv(source: Record<string, string | undefined>): Env {
  return envSchema.parse(source);
}
