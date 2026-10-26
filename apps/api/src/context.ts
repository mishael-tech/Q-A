import { eq } from 'drizzle-orm';
import type { Db } from './db/client';
import { questions } from './db/schema';
import type { Env } from './env';
import { TokenService } from './lib/auth';
import { sha256 } from './lib/crypto';
import { KeyHasher, RateLimiter, type RateLimitStore } from './lib/rateLimit';
import { Realtime } from './realtime/realtime';
import type { AppContext } from './services/context';
import { FilterStore } from './services/filterStore';

export function createContext(opts: {
  db: Db;
  env: Env;
  rateStore: RateLimitStore;
  voteDebounceMs?: number;
  onError?: (err: unknown) => void;
}): AppContext {
  const tokens = new TokenService(opts.env.JWT_SECRET);
  const rt = new Realtime({
    tokens,
    voteDebounceMs: opts.voteDebounceMs ?? 1000,
    allowedOrigins: opts.env.CORS_ORIGINS.length
      ? [new URL(opts.env.PUBLIC_BASE_URL).origin, ...opts.env.CORS_ORIGINS]
      : [],
    onError: opts.onError,
    readVotes: async (id) => {
      const [q] = await opts.db
        .select({ sessionId: questions.sessionId, upvoteCount: questions.upvoteCount })
        .from(questions)
        .where(eq(questions.id, id));
      return q ?? null;
    },
  });
  return {
    db: opts.db,
    env: opts.env,
    rt,
    tokens,
    // Shared secret so several API instances derive the same (hourly-rotating) keys.
    limiter: new RateLimiter(
      opts.rateStore,
      new KeyHasher(sha256(`ratelimit:${opts.env.JWT_SECRET}`)),
    ),
    filters: new FilterStore(opts.db),
  };
}
