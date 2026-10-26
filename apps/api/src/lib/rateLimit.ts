import type { Redis } from 'ioredis';
import { createHmac, randomBytes } from 'node:crypto';

/**
 * Ephemeral rate limiting.
 *
 * ANONYMITY: counters live only in process memory or Redis, with a TTL equal to the window
 * (IP-keyed windows are ≤ 10 minutes). Keys are HMACs with a secret that rotates every hour,
 * so a stored key cannot be linked back to an IP address or token, even by someone with
 * the Redis dump. Nothing here is ever written to Postgres.
 */
export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSec: number;
}

export interface RateLimitStore {
  /** Increments `key` in a fixed window and reports whether the limit is exceeded. */
  hit(key: string, limit: number, windowSec: number): Promise<RateLimitResult>;
  close(): Promise<void>;
}

export class MemoryRateLimitStore implements RateLimitStore {
  private buckets = new Map<string, { count: number; resetAt: number }>();
  private sweeper: NodeJS.Timeout;

  constructor() {
    this.sweeper = setInterval(() => this.sweep(), 30_000);
    this.sweeper.unref();
  }

  async hit(key: string, limit: number, windowSec: number): Promise<RateLimitResult> {
    const now = Date.now();
    let b = this.buckets.get(key);
    if (!b || b.resetAt <= now) {
      b = { count: 0, resetAt: now + windowSec * 1000 };
      this.buckets.set(key, b);
    }
    b.count += 1;
    return {
      allowed: b.count <= limit,
      remaining: Math.max(0, limit - b.count),
      retryAfterSec: Math.max(1, Math.ceil((b.resetAt - now) / 1000)),
    };
  }

  private sweep() {
    const now = Date.now();
    for (const [k, b] of this.buckets) if (b.resetAt <= now) this.buckets.delete(k);
  }

  async close() {
    clearInterval(this.sweeper);
    this.buckets.clear();
  }
}

export class RedisRateLimitStore implements RateLimitStore {
  constructor(private redis: Redis) {}

  async hit(key: string, limit: number, windowSec: number): Promise<RateLimitResult> {
    const k = `askbox:rl:${key}`;
    const res = await this.redis.multi().incr(k).expire(k, windowSec, 'NX').ttl(k).exec();
    const count = Number(res?.[0]?.[1] ?? 0);
    const ttl = Number(res?.[2]?.[1] ?? windowSec);
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      retryAfterSec: Math.max(1, ttl),
    };
  }

  async close() {
    /* connection owned by caller */
  }
}

/**
 * Turns an identifier (IP or token) into an unlinkable key. The secret rotates every hour;
 * with multiple API instances they share `baseSecret` so they agree on keys.
 */
export class KeyHasher {
  constructor(private baseSecret: string = randomBytes(32).toString('hex')) {}

  key(kind: string, value: string): string {
    const hour = Math.floor(Date.now() / 3_600_000);
    return `${kind}:${createHmac('sha256', `${this.baseSecret}:${hour}`).update(value).digest('base64url').slice(0, 22)}`;
  }
}

export interface RateRule {
  name: string;
  limit: number;
  windowSec: number;
}

export class RateLimiter {
  constructor(
    private store: RateLimitStore,
    private hasher: KeyHasher,
  ) {}

  /** Checks every rule; returns the longest retry-after if any is exceeded. */
  async check(checks: { rule: RateRule; kind: string; value: string }[]): Promise<RateLimitResult> {
    let blocked: RateLimitResult | null = null;
    for (const c of checks) {
      const r = await this.store.hit(
        `${c.rule.name}:${this.hasher.key(c.kind, c.value)}`,
        c.rule.limit,
        c.rule.windowSec,
      );
      if (!r.allowed && (!blocked || r.retryAfterSec > blocked.retryAfterSec)) blocked = r;
    }
    return blocked ?? { allowed: true, remaining: 1, retryAfterSec: 0 };
  }

  close() {
    return this.store.close();
  }
}

/** Limits. IP limits are generous on purpose: a whole venue can share one Wi-Fi IP. */
export const RULES = {
  submitTokenMinute: { name: 'sub-t-m', limit: 5, windowSec: 60 },
  submitTokenHour: { name: 'sub-t-h', limit: 30, windowSec: 3600 },
  submitIpMinute: { name: 'sub-ip-m', limit: 600, windowSec: 60 },
  upvoteTokenMinute: { name: 'up-t-m', limit: 60, windowSec: 60 },
  upvoteIpMinute: { name: 'up-ip-m', limit: 3000, windowSec: 60 },
  loginIp: { name: 'login-ip', limit: 30, windowSec: 600 },
  loginEmail: { name: 'login-em', limit: 10, windowSec: 600 },
  readerIp: { name: 'reader-ip', limit: 300, windowSec: 60 },
} satisfies Record<string, RateRule>;
