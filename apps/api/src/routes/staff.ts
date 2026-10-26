import type { FastifyInstance } from 'fastify';
import { asc, desc, eq } from 'drizzle-orm';
import { z } from 'zod';
import {
  bulkInput,
  editQuestionInput,
  mergeInput,
  pinInput,
  QUEUE_ORDERS,
  SESSION_STATUSES,
  setStatusInput,
  uuid,
} from '@askbox/shared';
import { events, sessions } from '../db/schema';
import { notFound, parse } from '../lib/errors';
import { actorOf, requireStaff } from '../lib/http';
import type { AppContext } from '../services/context';
import { eventDTO, sessionDTO } from '../services/dto';
import {
  bulkStatus,
  changeStatus,
  editQuestion,
  listStaffQuestions,
  loadSessionWithEvent,
  mergeQuestion,
  pinQuestion,
} from '../services/questions';
import { goLive, revokeReaderLink, rotateReaderLink, updateSession } from '../services/sessions';

const idParams = z.object({ id: uuid });

/** Session controls a moderator may change during the event. */
const sessionControls = z
  .object({
    status: z.enum(SESSION_STATUSES),
    moderationEnabled: z.boolean(),
    upvotesEnabled: z.boolean(),
    allowOptionalName: z.boolean(),
    queueOrder: z.enum(QUEUE_ORDERS),
  })
  .partial();

/** Moderator console API (admin + moderator roles). */
export async function staffRoutes(app: FastifyInstance, ctx: AppContext) {
  const base = ctx.env.PUBLIC_BASE_URL;
  const staff = (req: Parameters<typeof requireStaff>[1]) =>
    requireStaff(ctx, req, ['admin', 'moderator']);

  const anyStaff = (req: Parameters<typeof requireStaff>[1]) =>
    requireStaff(ctx, req, ['admin', 'moderator', 'reader']);

  // Event/session lists are also open to the reader role, so readers can find their session.
  app.get('/events', async (req) => {
    await anyStaff(req);
    const rows = await ctx.db.select().from(events).orderBy(desc(events.date));
    return rows.map((e) => eventDTO(e, base));
  });

  app.get('/events/:id', async (req) => {
    await anyStaff(req);
    const { id } = parse(idParams, req.params);
    const [event] = await ctx.db.select().from(events).where(eq(events.id, id));
    if (!event) throw notFound('Event not found');
    const rows = await ctx.db
      .select()
      .from(sessions)
      .where(eq(sessions.eventId, id))
      .orderBy(asc(sessions.position), asc(sessions.createdAt));
    return {
      event: eventDTO(event, base),
      sessions: rows.map((s) => sessionDTO(s, event.slug, base)),
    };
  });

  app.get('/sessions/:id', async (req) => {
    await staff(req);
    const { id } = parse(idParams, req.params);
    const found = await loadSessionWithEvent(ctx.db, id);
    if (!found) throw notFound('Session not found');
    return {
      event: eventDTO(found.event, base),
      session: sessionDTO(found.session, found.event.slug, base),
      readerLinkActive: !!found.session.readerTokenHash,
      questions: await listStaffQuestions(ctx.db, id),
    };
  });

  app.patch('/sessions/:id', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    return updateSession(ctx, id, parse(sessionControls, req.body), actorOf(claims));
  });

  app.post('/sessions/:id/go-live', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    return goLive(ctx, id, actorOf(claims));
  });

  app.post('/sessions/:id/reader-link', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    return rotateReaderLink(ctx, id, actorOf(claims));
  });

  app.delete('/sessions/:id/reader-link', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    await revokeReaderLink(ctx, id, actorOf(claims));
    return { ok: true };
  });

  app.post('/sessions/:id/bulk', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    const { ids, status } = parse(bulkInput, req.body);
    return bulkStatus(ctx, id, ids, status, actorOf(claims));
  });

  app.post('/questions/:id/status', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    const { status } = parse(setStatusInput, req.body);
    return changeStatus(ctx, id, status, actorOf(claims));
  });

  app.patch('/questions/:id', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    const { editedBody } = parse(editQuestionInput, req.body);
    return editQuestion(ctx, id, editedBody, actorOf(claims));
  });

  app.post('/questions/:id/pin', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    const { pinned } = parse(pinInput, req.body);
    return pinQuestion(ctx, id, pinned, actorOf(claims));
  });

  app.post('/questions/:id/merge', async (req) => {
    const claims = await staff(req);
    const { id } = parse(idParams, req.params);
    const { targetId } = parse(mergeInput, req.body);
    return mergeQuestion(ctx, id, targetId, actorOf(claims));
  });
}
