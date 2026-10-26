import type { FastifyInstance } from 'fastify';
import { and, asc, eq } from 'drizzle-orm';
import { z } from 'zod';
import { submitQuestionInput, uuid, type PublicEventSnapshot } from '@askbox/shared';
import { events, sessions } from '../db/schema';
import { notFound, parse } from '../lib/errors';
import { deviceToken, enforce } from '../lib/http';
import { RULES } from '../lib/rateLimit';
import type { AppContext } from '../services/context';
import { eventDTO, sessionDTO } from '../services/dto';
import { getScreenSnapshot } from '../services/broadcast';
import { qrSvg } from '../services/exports';
import {
  assertPublicEvent,
  listMine,
  listPublicQuestions,
  loadSessionWithEvent,
  setUpvote,
  submitQuestion,
} from '../services/questions';

const idParams = z.object({ id: uuid });
const slugParams = z.object({ slug: z.string().min(1).max(80) });

export async function publicRoutes(app: FastifyInstance, ctx: AppContext) {
  const base = ctx.env.PUBLIC_BASE_URL;

  app.addHook('onSend', async (_req, reply) => {
    if (!reply.hasHeader('cache-control')) reply.header('cache-control', 'no-store');
  });

  async function eventBySlug(slug: string) {
    const [event] = await ctx.db.select().from(events).where(eq(events.slug, slug));
    if (!event) throw notFound('Event not found');
    assertPublicEvent(event);
    return event;
  }

  /** Event + its schedule. The client routes to the open session from here. */
  app.get('/events/:slug', async (req): Promise<PublicEventSnapshot> => {
    const { slug } = parse(slugParams, req.params);
    const event = await eventBySlug(slug);
    const rows = await ctx.db
      .select()
      .from(sessions)
      .where(eq(sessions.eventId, event.id))
      .orderBy(asc(sessions.position), asc(sessions.createdAt));
    return {
      event: eventDTO(event, base),
      sessions: rows.map((s) => sessionDTO(s, event.slug, base)),
    };
  });

  app.get('/events/:slug/logo', async (req, reply) => {
    const { slug } = parse(slugParams, req.params);
    const event = await eventBySlug(slug);
    const m = /^data:(image\/[a-z+]+);base64,(.+)$/.exec(event.logoDataUrl ?? '');
    if (!m) throw notFound('No logo');
    return reply
      .header('cache-control', 'public, max-age=600')
      .header('content-security-policy', "default-src 'none'; style-src 'unsafe-inline'")
      .type(m[1]!)
      .send(Buffer.from(m[2]!, 'base64'));
  });

  app.get('/events/:slug/qr.svg', async (req, reply) => {
    const { slug } = parse(slugParams, req.params);
    const event = await eventBySlug(slug);
    return reply
      .header('cache-control', 'public, max-age=300')
      .type('image/svg+xml')
      .send(await qrSvg(`${base}/${event.slug}`));
  });

  app.get('/events/:slug/screen', async (req) => {
    const { slug } = parse(slugParams, req.params);
    const event = await eventBySlug(slug);
    return getScreenSnapshot(ctx, event.id);
  });

  async function sessionSnapshot(sessionId: string) {
    const found = await loadSessionWithEvent(ctx.db, sessionId);
    if (!found) throw notFound('Session not found');
    assertPublicEvent(found.event);
    return {
      event: eventDTO(found.event, base),
      session: sessionDTO(found.session, found.event.slug, base),
      questions: await listPublicQuestions(ctx.db, sessionId),
    };
  }

  app.get('/events/:slug/sessions/:sessionSlug', async (req) => {
    const p = parse(
      z.object({ slug: z.string().max(80), sessionSlug: z.string().max(80) }),
      req.params,
    );
    const event = await eventBySlug(p.slug);
    const [s] = await ctx.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(and(eq(sessions.eventId, event.id), eq(sessions.slug, p.sessionSlug)));
    if (!s) throw notFound('Session not found');
    return sessionSnapshot(s.id);
  });

  app.get('/sessions/:id', async (req) => {
    const { id } = parse(idParams, req.params);
    return sessionSnapshot(id);
  });

  app.post('/sessions/:id/questions', async (req, reply) => {
    const { id } = parse(idParams, req.params);
    const token = deviceToken(req);
    const input = parse(submitQuestionInput, req.body);
    await enforce(ctx, [
      { rule: RULES.submitTokenMinute, kind: 't', value: token },
      { rule: RULES.submitTokenHour, kind: 't', value: token },
      { rule: RULES.submitIpMinute, kind: 'ip', value: req.ip },
    ]);
    const q = await submitQuestion(ctx, id, token, input);
    return reply.code(201).send(q);
  });

  app.get('/sessions/:id/mine', async (req) => {
    const { id } = parse(idParams, req.params);
    return listMine(ctx, id, deviceToken(req));
  });

  app.post('/questions/:id/upvote', async (req) => {
    const { id } = parse(idParams, req.params);
    const token = deviceToken(req);
    const { upvoted } = parse(z.object({ upvoted: z.boolean() }), req.body);
    await enforce(ctx, [
      { rule: RULES.upvoteTokenMinute, kind: 't', value: token },
      { rule: RULES.upvoteIpMinute, kind: 'ip', value: req.ip },
    ]);
    return setUpvote(ctx, id, token, upvoted);
  });
}
