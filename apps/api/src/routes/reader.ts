import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { uuid } from '@askbox/shared';
import { forbidden, notFound, parse, unauthorized } from '../lib/errors';
import { actorOf, bearer, enforce } from '../lib/http';
import { RULES } from '../lib/rateLimit';
import type { Actor, AppContext } from '../services/context';
import { eventDTO, sessionDTO } from '../services/dto';
import {
  changeStatus,
  listPublicQuestions,
  loadSessionWithEvent,
  skipQuestion,
} from '../services/questions';
import { sessionByReaderToken } from '../services/sessions';

const READER_HEADER = 'x-reader-token';

/**
 * Reader / speaker API. Works with a staff login (any role) or with a per-session secret
 * reader link (no account). Readers only ever see public (approved+) questions.
 */
export async function readerRoutes(app: FastifyInstance, ctx: AppContext) {
  async function authorise(req: FastifyRequest, sessionId: string): Promise<Actor> {
    const jwt = bearer(req);
    if (jwt) {
      const claims = await ctx.tokens.verify(jwt);
      if (!claims) throw unauthorized();
      return actorOf(claims);
    }
    const token = req.headers[READER_HEADER];
    if (typeof token !== 'string') throw unauthorized('Reader link missing.');
    await enforce(ctx, [{ rule: RULES.readerIp, kind: 'ip', value: req.ip }]);
    const s = await sessionByReaderToken(ctx, token);
    if (!s) throw unauthorized('This reader link is no longer valid.');
    if (s.id !== sessionId) throw forbidden();
    return { userId: null, label: 'Reader link' };
  }

  /** Resolves a reader link to its session. */
  app.get('/whoami', async (req) => {
    const token = req.headers[READER_HEADER];
    if (typeof token !== 'string') throw unauthorized('Reader link missing.');
    await enforce(ctx, [{ rule: RULES.readerIp, kind: 'ip', value: req.ip }]);
    const s = await sessionByReaderToken(ctx, token);
    if (!s) throw unauthorized('This reader link is no longer valid.');
    return { sessionId: s.id };
  });

  app.get('/sessions/:id', async (req) => {
    const { id } = parse(z.object({ id: uuid }), req.params);
    await authorise(req, id);
    const found = await loadSessionWithEvent(ctx.db, id);
    if (!found) throw notFound('Session not found');
    const base = ctx.env.PUBLIC_BASE_URL;
    return {
      event: eventDTO(found.event, base),
      session: sessionDTO(found.session, found.event.slug, base),
      questions: await listPublicQuestions(ctx.db, id),
    };
  });

  const actionParams = z.object({
    id: uuid,
    qid: uuid,
    action: z.enum(['answering', 'answered', 'skip']),
  });

  app.post('/sessions/:id/questions/:qid/:action', async (req) => {
    const p = parse(actionParams, req.params);
    const actor = await authorise(req, p.id);
    const q =
      p.action === 'skip'
        ? await skipQuestion(ctx, p.qid, actor, p.id)
        : await changeStatus(ctx, p.qid, p.action, actor, p.id);
    return { id: q.id, status: q.status };
  });
}
