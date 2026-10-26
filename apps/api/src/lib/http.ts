import type { FastifyReply, FastifyRequest } from 'fastify';
import {
  ANON_TOKEN_HEADER,
  anonToken,
  CSRF_COOKIE,
  CSRF_HEADER,
  REFRESH_COOKIE,
  type StaffRole,
} from '@askbox/shared';
import type { AppContext } from '../services/context';
import type { Actor } from '../services/context';
import { REFRESH_TTL_SEC, type StaffClaims } from './auth';
import { safeEqual } from './crypto';
import { badRequest, forbidden, tooMany, unauthorized } from './errors';
import type { RateRule } from './rateLimit';

export function bearer(req: FastifyRequest): string | null {
  const h = req.headers.authorization;
  return h?.startsWith('Bearer ') ? h.slice(7).trim() : null;
}

export async function requireStaff(
  ctx: AppContext,
  req: FastifyRequest,
  roles: readonly StaffRole[] = ['admin', 'moderator'],
): Promise<StaffClaims> {
  const token = bearer(req);
  const claims = token ? await ctx.tokens.verify(token) : null;
  if (!claims) throw unauthorized();
  if (!roles.includes(claims.role)) throw forbidden('Your role cannot do this.');
  return claims;
}

export const actorOf = (c: StaffClaims): Actor => ({ userId: c.sub, label: c.name || 'Staff' });

/** The audience device token. Required for submit / my questions / upvotes. */
export function deviceToken(req: FastifyRequest): string {
  const raw = req.headers[ANON_TOKEN_HEADER];
  const parsed = anonToken.safeParse(Array.isArray(raw) ? raw[0] : raw);
  if (!parsed.success) throw badRequest('Missing device token', 'no_token');
  return parsed.data;
}

export async function enforce(
  ctx: AppContext,
  checks: { rule: RateRule; kind: string; value: string }[],
) {
  const r = await ctx.limiter.check(checks);
  if (!r.allowed) throw tooMany(r.retryAfterSec);
}

// ---------- Cookies & CSRF (double-submit) ----------

export function setAuthCookies(
  ctx: AppContext,
  reply: FastifyReply,
  refreshToken: string,
  csrfToken: string,
) {
  const secure = ctx.env.COOKIE_SECURE;
  reply.setCookie(REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    secure,
    sameSite: 'strict',
    path: '/api/auth',
    maxAge: REFRESH_TTL_SEC,
  });
  // Readable by JS so the client can echo it in a header; useless to other origins.
  reply.setCookie(CSRF_COOKIE, csrfToken, {
    httpOnly: false,
    secure,
    sameSite: 'strict',
    path: '/',
    maxAge: REFRESH_TTL_SEC,
  });
}

export function clearAuthCookies(reply: FastifyReply) {
  reply.clearCookie(REFRESH_COOKIE, { path: '/api/auth' });
  reply.clearCookie(CSRF_COOKIE, { path: '/' });
}

export function assertCsrf(req: FastifyRequest) {
  const cookie = req.cookies[CSRF_COOKIE];
  const header = req.headers[CSRF_HEADER];
  if (!cookie || typeof header !== 'string' || !safeEqual(cookie, header)) {
    throw forbidden('CSRF check failed');
  }
}
