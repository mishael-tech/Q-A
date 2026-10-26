import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, eq, gt, isNull } from 'drizzle-orm';
import { changePasswordInput, loginInput, REFRESH_COOKIE } from '@askbox/shared';
import { refreshTokens, staffUsers, type StaffUserRow } from '../db/schema';
import { burnPasswordCheck, hashPassword, REFRESH_TTL_SEC, verifyPassword } from '../lib/auth';
import { randomToken, sha256 } from '../lib/crypto';
import { badRequest, parse, unauthorized } from '../lib/errors';
import { assertCsrf, clearAuthCookies, enforce, requireStaff, setAuthCookies } from '../lib/http';
import { RULES } from '../lib/rateLimit';
import type { AppContext } from '../services/context';
import { staffUserDTO } from '../services/dto';

export async function authRoutes(app: FastifyInstance, ctx: AppContext) {
  async function issue(user: StaffUserRow, reply: FastifyReply) {
    const refresh = randomToken(32);
    await ctx.db.insert(refreshTokens).values({
      userId: user.id,
      tokenHash: sha256(refresh),
      expiresAt: new Date(Date.now() + REFRESH_TTL_SEC * 1000),
    });
    setAuthCookies(ctx, reply, refresh, randomToken(18));
    const accessToken = await ctx.tokens.sign({ sub: user.id, role: user.role, name: user.name });
    return { accessToken, user: staffUserDTO(user) };
  }

  app.post('/login', async (req, reply) => {
    const { email, password } = parse(loginInput, req.body);
    await enforce(ctx, [
      { rule: RULES.loginIp, kind: 'ip', value: req.ip },
      { rule: RULES.loginEmail, kind: 'em', value: email },
    ]);
    const [user] = await ctx.db.select().from(staffUsers).where(eq(staffUsers.email, email));
    if (!user || !user.active) {
      await burnPasswordCheck(password);
      throw unauthorized('Wrong email or password.');
    }
    if (!(await verifyPassword(user.passwordHash, password))) {
      throw unauthorized('Wrong email or password.');
    }
    return issue(user, reply);
  });

  /** Rotates the refresh token. Cookie route → CSRF protected. */
  app.post('/refresh', async (req, reply) => {
    assertCsrf(req);
    const raw = req.cookies[REFRESH_COOKIE];
    if (!raw) throw unauthorized();
    const now = new Date();
    const [row] = await ctx.db
      .update(refreshTokens)
      .set({ revokedAt: now })
      .where(
        and(
          eq(refreshTokens.tokenHash, sha256(raw)),
          isNull(refreshTokens.revokedAt),
          gt(refreshTokens.expiresAt, now),
        ),
      )
      .returning();
    if (!row) {
      clearAuthCookies(reply);
      throw unauthorized('Session expired. Please sign in again.');
    }
    const [user] = await ctx.db.select().from(staffUsers).where(eq(staffUsers.id, row.userId));
    if (!user || !user.active) {
      clearAuthCookies(reply);
      throw unauthorized();
    }
    return issue(user, reply);
  });

  app.post('/logout', async (req, reply) => {
    assertCsrf(req);
    const raw = req.cookies[REFRESH_COOKIE];
    if (raw) {
      await ctx.db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(eq(refreshTokens.tokenHash, sha256(raw)));
    }
    clearAuthCookies(reply);
    return { ok: true };
  });

  app.get('/me', async (req) => {
    const claims = await requireStaff(ctx, req, ['admin', 'moderator', 'reader']);
    const [user] = await ctx.db.select().from(staffUsers).where(eq(staffUsers.id, claims.sub));
    if (!user || !user.active) throw unauthorized();
    return staffUserDTO(user);
  });

  app.post('/change-password', async (req) => {
    const claims = await requireStaff(ctx, req, ['admin', 'moderator', 'reader']);
    const input = parse(changePasswordInput, req.body);
    await enforce(ctx, [{ rule: RULES.loginIp, kind: 'ip', value: req.ip }]);
    const [user] = await ctx.db.select().from(staffUsers).where(eq(staffUsers.id, claims.sub));
    if (!user || !(await verifyPassword(user.passwordHash, input.currentPassword))) {
      throw badRequest('Current password is wrong.', 'wrong_password');
    }
    await ctx.db
      .update(staffUsers)
      .set({ passwordHash: await hashPassword(input.newPassword), mustChangePassword: false })
      .where(eq(staffUsers.id, user.id));
    return { ok: true };
  });
}
