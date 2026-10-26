import type { FastifyInstance, FastifyReply } from 'fastify';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  DEFAULT_BLOCKED_TERMS,
  eventInput,
  eventPatch,
  filterSettingsInput,
  LIMITS,
  logoInput,
  reorderInput,
  sessionInput,
  sessionPatch,
  staffInput,
  staffPatch,
  uuid,
} from '@askbox/shared';
import { auditLog, events, refreshTokens, sessions, staffUsers, type EventRow } from '../db/schema';
import { hashPassword, type StaffClaims } from '../lib/auth';
import { randomToken, tempPassword } from '../lib/crypto';
import { badRequest, notFound, parse } from '../lib/errors';
import { actorOf, requireStaff } from '../lib/http';
import type { AppContext } from '../services/context';
import { eventDTO, sessionDTO, staffUserDTO } from '../services/dto';
import {
  eventStats,
  exportRows,
  qrPng,
  qrSvg,
  questionsPdf,
  tableCardsPdf,
  toCsv,
  type ExportScope,
} from '../services/exports';
import { deleteSession, updateSession, type SessionPatch } from '../services/sessions';

const idParams = z.object({ id: uuid });
const sessionQuery = z.object({ session: uuid.optional() });

function download(reply: FastifyReply, filename: string, type: string, body: Buffer | string) {
  return reply
    .header('content-disposition', `attachment; filename="${filename.replace(/[^\w.-]/g, '_')}"`)
    .header('cache-control', 'no-store')
    .type(type)
    .send(body);
}

/** Organizer API (admin role only). */
export async function adminRoutes(app: FastifyInstance, ctx: AppContext) {
  const base = ctx.env.PUBLIC_BASE_URL;

  app.addHook('preHandler', async (req) => {
    req.staffClaims = await requireStaff(ctx, req, ['admin']);
  });
  const actor = (req: { staffClaims?: Awaited<ReturnType<typeof requireStaff>> }) =>
    actorOf(req.staffClaims!);

  async function getEvent(id: string): Promise<EventRow> {
    const [e] = await ctx.db.select().from(events).where(eq(events.id, id));
    if (!e) throw notFound('Event not found');
    return e;
  }

  async function sessionsOf(eventId: string) {
    return ctx.db
      .select()
      .from(sessions)
      .where(eq(sessions.eventId, eventId))
      .orderBy(asc(sessions.position), asc(sessions.createdAt));
  }

  /** Resolves the URL for an event QR, or for one session's direct link. */
  async function target(event: EventRow, sessionId?: string) {
    if (!sessionId) return { url: `${base}/${event.slug}`, label: event.slug, subtitle: undefined };
    const [s] = await ctx.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.id, sessionId), eq(sessions.eventId, event.id)));
    if (!s) throw notFound('Session not found');
    return {
      url: `${base}/${event.slug}/s/${s.slug}`,
      label: `${event.slug}-${s.slug}`,
      subtitle: s.title,
    };
  }

  // ---------- Events ----------

  app.get('/events', async () => {
    const rows = await ctx.db.select().from(events).orderBy(desc(events.date));
    return rows.map((e) => eventDTO(e, base));
  });

  app.get('/events/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const event = await getEvent(id);
    return {
      event: eventDTO(event, base),
      sessions: (await sessionsOf(id)).map((s) => sessionDTO(s, event.slug, base)),
    };
  });

  app.post('/events', async (req, reply) => {
    const input = parse(eventInput, req.body);
    const [row] = await ctx.db
      .insert(events)
      .values({ ...input, anonSalt: randomToken(32) })
      .returning();
    return reply.code(201).send(eventDTO(row!, base));
  });

  app.patch('/events/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const input = parse(eventPatch, req.body);
    const [row] = await ctx.db
      .update(events)
      .set({ ...input, updatedAt: new Date() })
      .where(eq(events.id, id))
      .returning();
    if (!row) throw notFound('Event not found');
    return eventDTO(row, base);
  });

  app.delete('/events/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    await ctx.db.delete(events).where(eq(events.id, id));
    return { ok: true };
  });

  app.put(
    '/events/:id/logo',
    { bodyLimit: Math.ceil((LIMITS.maxLogoBytes * 4) / 3) + 1024 },
    async (req) => {
      const { id } = parse(idParams, req.params);
      const { dataUrl } = parse(logoInput, req.body);
      const [row] = await ctx.db
        .update(events)
        .set({ logoDataUrl: dataUrl, updatedAt: new Date() })
        .where(eq(events.id, id))
        .returning();
      if (!row) throw notFound('Event not found');
      return eventDTO(row, base);
    },
  );

  /** New salt: existing device links ("my questions", upvote dedupe) are forgotten. */
  app.post('/events/:id/rotate-salt', async (req) => {
    const { id } = parse(idParams, req.params);
    await getEvent(id);
    await ctx.db
      .update(events)
      .set({ anonSalt: randomToken(32) })
      .where(eq(events.id, id));
    await ctx.db.insert(auditLog).values({ ...actorCols(actor(req)), action: 'event:rotate-salt' });
    return { ok: true };
  });

  // ---------- Sessions ----------

  app.post('/events/:id/sessions', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const event = await getEvent(id);
    const input = parse(sessionInput, req.body);
    const [{ max } = { max: -1 }] = await ctx.db
      .select({ max: sql<number>`coalesce(max(${sessions.position}), -1)::int` })
      .from(sessions)
      .where(eq(sessions.eventId, id));
    const [row] = await ctx.db
      .insert(sessions)
      .values({
        ...input,
        eventId: id,
        startsAt: input.startsAt ? new Date(input.startsAt) : null,
        position: max + 1,
      })
      .returning();
    return reply.code(201).send(sessionDTO(row!, event.slug, base));
  });

  app.patch('/sessions/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const input = parse(sessionPatch, req.body);
    const patch: SessionPatch = {
      ...input,
      startsAt:
        input.startsAt === undefined ? undefined : input.startsAt ? new Date(input.startsAt) : null,
    };
    for (const k of Object.keys(patch) as (keyof SessionPatch)[])
      if (patch[k] === undefined) delete patch[k];
    return updateSession(ctx, id, patch, actor(req));
  });

  app.delete('/sessions/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    return deleteSession(ctx, id, actor(req));
  });

  app.post('/events/:id/sessions/reorder', async (req) => {
    const { id } = parse(idParams, req.params);
    const { sessionIds } = parse(reorderInput, req.body);
    const event = await getEvent(id);
    await ctx.db.transaction(async (tx) => {
      for (const [position, sid] of sessionIds.entries()) {
        await tx
          .update(sessions)
          .set({ position })
          .where(and(eq(sessions.id, sid), eq(sessions.eventId, id)));
      }
    });
    return (await sessionsOf(id)).map((s) => sessionDTO(s, event.slug, base));
  });

  // ---------- Staff ----------

  app.get('/staff', async () => {
    const rows = await ctx.db.select().from(staffUsers).orderBy(asc(staffUsers.name));
    return rows.map(staffUserDTO);
  });

  /** Invite: creates the account with a temporary password shown once to the admin. */
  app.post('/staff', async (req, reply) => {
    const input = parse(staffInput, req.body);
    const password = tempPassword();
    const [row] = await ctx.db
      .insert(staffUsers)
      .values({ ...input, passwordHash: await hashPassword(password), mustChangePassword: true })
      .returning();
    return reply.code(201).send({ user: staffUserDTO(row!), temporaryPassword: password });
  });

  app.patch('/staff/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    const input = parse(staffPatch, req.body);
    if (
      id === req.staffClaims!.sub &&
      (input.active === false || (input.role && input.role !== 'admin'))
    ) {
      throw badRequest("You can't deactivate or demote yourself.");
    }
    const [row] = await ctx.db
      .update(staffUsers)
      .set(input)
      .where(eq(staffUsers.id, id))
      .returning();
    if (!row) throw notFound('User not found');
    if (input.active === false || input.role) {
      // Force re-login so the new role / deactivation applies within one access-token lifetime.
      await ctx.db
        .update(refreshTokens)
        .set({ revokedAt: new Date() })
        .where(eq(refreshTokens.userId, id));
    }
    return staffUserDTO(row);
  });

  app.post('/staff/:id/reset-password', async (req) => {
    const { id } = parse(idParams, req.params);
    const password = tempPassword();
    const [row] = await ctx.db
      .update(staffUsers)
      .set({ passwordHash: await hashPassword(password), mustChangePassword: true })
      .where(eq(staffUsers.id, id))
      .returning();
    if (!row) throw notFound('User not found');
    await ctx.db
      .update(refreshTokens)
      .set({ revokedAt: new Date() })
      .where(eq(refreshTokens.userId, id));
    return { user: staffUserDTO(row), temporaryPassword: password };
  });

  // ---------- Settings ----------

  app.get('/settings/filter', async () => ({
    terms: await ctx.filters.getTerms(),
    defaults: DEFAULT_BLOCKED_TERMS,
  }));

  app.put('/settings/filter', { bodyLimit: 128 * 1024 }, async (req) => {
    const { terms } = parse(filterSettingsInput, req.body);
    await ctx.filters.setTerms(terms);
    return { terms: await ctx.filters.getTerms() };
  });

  // ---------- QR, table cards, exports, stats ----------

  app.get('/events/:id/qr.:format', async (req, reply) => {
    const p = parse(z.object({ id: uuid, format: z.enum(['png', 'svg']) }), req.params);
    const { session } = parse(sessionQuery, req.query);
    const t = await target(await getEvent(p.id), session);
    return p.format === 'png'
      ? download(reply, `qr-${t.label}.png`, 'image/png', await qrPng(t.url, 2048))
      : download(reply, `qr-${t.label}.svg`, 'image/svg+xml', await qrSvg(t.url));
  });

  app.get('/events/:id/table-cards.pdf', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const q = parse(
      sessionQuery.extend({ copies: z.coerce.number().int().min(1).max(50).optional() }),
      req.query,
    );
    const event = await getEvent(id);
    const t = await target(event, q.session);
    const pdf = await tableCardsPdf({ event, url: t.url, subtitle: t.subtitle, copies: q.copies });
    return download(reply, `table-cards-${t.label}.pdf`, 'application/pdf', pdf);
  });

  const exportQuery = sessionQuery.extend({
    scope: z.enum(['public', 'answered', 'all']).default('public'),
  });

  app.get('/events/:id/export.:format', async (req, reply) => {
    const p = parse(z.object({ id: uuid, format: z.enum(['csv', 'pdf']) }), req.params);
    const q = parse(exportQuery, req.query);
    const event = await getEvent(p.id);
    const t = await target(event, q.session);
    const rows = await exportRows(ctx.db, event.id, {
      sessionId: q.session,
      scope: q.scope as ExportScope,
    });
    const name = `questions-${t.label}-${q.scope}`;
    if (p.format === 'csv')
      return download(reply, `${name}.csv`, 'text/csv; charset=utf-8', toCsv(rows));
    const title = `${t.subtitle ?? 'All sessions'} — ${q.scope === 'all' ? 'all questions' : q.scope === 'answered' ? 'answered questions' : 'approved questions'}`;
    return download(
      reply,
      `${name}.pdf`,
      'application/pdf',
      await questionsPdf(event, rows, title),
    );
  });

  app.get('/events/:id/stats', async (req) => {
    const { id } = parse(idParams, req.params);
    await getEvent(id);
    return eventStats(ctx.db, id, await sessionsOf(id));
  });

  app.get('/sessions/:id/audit', async (req) => {
    const { id } = parse(idParams, req.params);
    const rows = await ctx.db
      .select()
      .from(auditLog)
      .where(eq(auditLog.sessionId, id))
      .orderBy(desc(auditLog.createdAt))
      .limit(500);
    return rows.map((r) => ({
      id: r.id,
      actor: r.actorLabel,
      action: r.action,
      questionId: r.questionId,
      details: r.details,
      createdAt: r.createdAt.toISOString(),
    }));
  });
}

function actorCols(a: { userId: string | null; label: string }) {
  return { actorUserId: a.userId, actorLabel: a.label };
}

declare module 'fastify' {
  interface FastifyRequest {
    staffClaims?: StaffClaims;
  }
}
