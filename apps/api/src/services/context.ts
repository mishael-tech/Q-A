import type { Db } from '../db/client';
import type { Env } from '../env';
import type { TokenService } from '../lib/auth';
import type { RateLimiter } from '../lib/rateLimit';
import type { Realtime } from '../realtime/realtime';
import type { FilterStore } from './filterStore';

export interface AppContext {
  db: Db;
  env: Env;
  rt: Realtime;
  tokens: TokenService;
  limiter: RateLimiter;
  filters: FilterStore;
}

/** Who performed a staff action, for the audit log. */
export interface Actor {
  userId: string | null;
  label: string;
}
