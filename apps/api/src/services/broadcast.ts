import { and, desc, eq, isNull } from 'drizzle-orm';
import { rooms, WS, type ScreenSnapshot } from '@askbox/shared';
import { events, questions, sessions, type QuestionRow, type SessionRow } from '../db/schema';
import type { AppContext } from './context';
import {
  eventDTO,
  isPubliclyVisible,
  publicQuestionDTO,
  sessionDTO,
  staffQuestionDTO,
} from './dto';

type PrevState = Pick<QuestionRow, 'status' | 'mergedIntoId'> | null;

/**
 * Sends a question change to the right rooms. Public rooms only ever receive public
 * statuses; if a question stops being public (e.g. un-approved) public clients get a removal.
 */
export async function broadcastQuestion(
  ctx: AppContext,
  q: QuestionRow,
  prev: PrevState,
  eventId: string,
): Promise<void> {
  ctx.rt.emit(rooms.sessionStaff(q.sessionId), WS.questionUpsert, staffQuestionDTO(q));
  const nowPublic = isPubliclyVisible(q);
  const wasPublic = prev ? isPubliclyVisible(prev) : false;
  if (nowPublic) {
    ctx.rt.emit(rooms.sessionPublic(q.sessionId), WS.questionUpsert, publicQuestionDTO(q));
  } else if (wasPublic) {
    ctx.rt.emit(rooms.sessionPublic(q.sessionId), WS.questionRemove, {
      id: q.id,
      sessionId: q.sessionId,
    });
  }
  if (q.status === 'answering' || prev?.status === 'answering') await pushScreen(ctx, eventId);
}

export async function broadcastSession(ctx: AppContext, s: SessionRow, eventSlug: string) {
  const dto = sessionDTO(s, eventSlug, ctx.env.PUBLIC_BASE_URL);
  ctx.rt.emit(
    [
      rooms.sessionPublic(s.id),
      rooms.sessionStaff(s.id),
      rooms.eventPublic(s.eventId),
      rooms.eventScreen(s.eventId),
    ],
    WS.sessionUpdate,
    dto,
  );
}

/**
 * What the projector shows: the question currently being answered anywhere in the event,
 * otherwise the most recently opened session (for the QR idle state).
 */
export async function getScreenSnapshot(
  ctx: AppContext,
  eventId: string,
): Promise<ScreenSnapshot | null> {
  const [event] = await ctx.db.select().from(events).where(eq(events.id, eventId));
  if (!event) return null;
  const base = ctx.env.PUBLIC_BASE_URL;

  const [current] = await ctx.db
    .select({ q: questions, s: sessions })
    .from(questions)
    .innerJoin(sessions, eq(sessions.id, questions.sessionId))
    .where(
      and(
        eq(sessions.eventId, eventId),
        eq(questions.status, 'answering'),
        isNull(questions.mergedIntoId),
      ),
    )
    .orderBy(desc(questions.answeringAt))
    .limit(1);

  let session: SessionRow | undefined = current?.s;
  if (!session) {
    [session] = await ctx.db
      .select()
      .from(sessions)
      .where(and(eq(sessions.eventId, eventId), eq(sessions.status, 'open')))
      .orderBy(desc(sessions.openedAt))
      .limit(1);
  }

  return {
    event: eventDTO(event, base),
    session: session ? sessionDTO(session, event.slug, base) : null,
    current: current ? publicQuestionDTO(current.q) : null,
  };
}

export async function pushScreen(ctx: AppContext, eventId: string) {
  const snap = await getScreenSnapshot(ctx, eventId);
  if (snap) ctx.rt.emit(rooms.eventScreen(eventId), WS.screenUpdate, snap);
}
