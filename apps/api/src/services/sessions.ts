import { and, eq, ne, sql } from 'drizzle-orm';
import type { SessionDTO, SessionStatus } from '@askbox/shared';
import { auditLog, events, questions, sessions, type SessionRow } from '../db/schema';
import { randomToken, sha256 } from '../lib/crypto';
import { conflict, notFound } from '../lib/errors';
import { broadcastSession, pushScreen } from './broadcast';
import type { Actor, AppContext } from './context';
import { sessionDTO } from './dto';

export type SessionPatch = Partial<
  Pick<
    SessionRow,
    | 'title'
    | 'slug'
    | 'speakers'
    | 'startsAt'
    | 'status'
    | 'moderationEnabled'
    | 'upvotesEnabled'
    | 'allowOptionalName'
    | 'maxQuestionLength'
    | 'queueOrder'
  >
>;

function statusTimestamps(prev: SessionStatus, next: SessionStatus | undefined) {
  if (!next || next === prev) return {};
  const now = new Date();
  if (next === 'open') return { openedAt: now, closedAt: null };
  if (next === 'closed') return { closedAt: now };
  return {};
}

async function eventSlugOf(ctx: AppContext, eventId: string) {
  const [e] = await ctx.db.select({ slug: events.slug }).from(events).where(eq(events.id, eventId));
  if (!e) throw notFound('Event not found');
  return e.slug;
}

export async function updateSession(
  ctx: AppContext,
  sessionId: string,
  patch: SessionPatch,
  actor: Actor,
): Promise<SessionDTO> {
  const [prev] = await ctx.db.select().from(sessions).where(eq(sessions.id, sessionId));
  if (!prev) throw notFound('Session not found');
  const [row] = await ctx.db
    .update(sessions)
    .set({ ...patch, ...statusTimestamps(prev.status, patch.status) })
    .where(eq(sessions.id, sessionId))
    .returning();
  const changedKeys = Object.keys(patch).filter(
    (k) => patch[k as keyof SessionPatch] !== prev[k as keyof SessionRow],
  );
  if (changedKeys.length) {
    await ctx.db.insert(auditLog).values({
      actorUserId: actor.userId,
      actorLabel: actor.label,
      action: 'session:update',
      sessionId,
      details: Object.fromEntries(changedKeys.map((k) => [k, patch[k as keyof SessionPatch]])),
    });
  }
  const slug = await eventSlugOf(ctx, row!.eventId);
  await broadcastSession(ctx, row!, slug);
  if (patch.status && patch.status !== prev.status) await pushScreen(ctx, row!.eventId);
  return sessionDTO(row!, slug, ctx.env.PUBLIC_BASE_URL);
}

/**
 * Deletes a session and (by cascade) its questions, upvotes and session audit entries.
 * An open session must be closed first so nobody is mid-question when it disappears.
 * A summary audit entry is kept at event level so the deletion itself stays on record.
 */
export async function deleteSession(ctx: AppContext, sessionId: string, actor: Actor) {
  const [prev] = await ctx.db.select().from(sessions).where(eq(sessions.id, sessionId));
  if (!prev) throw notFound('Session not found');
  if (prev.status === 'open')
    throw conflict('Close this session before deleting it.', 'session_open');
  const [{ n } = { n: 0 }] = await ctx.db
    .select({ n: sql<number>`count(*)::int` })
    .from(questions)
    .where(eq(questions.sessionId, sessionId));
  const slug = await eventSlugOf(ctx, prev.eventId);

  await ctx.db.transaction(async (tx) => {
    await tx.delete(sessions).where(eq(sessions.id, sessionId));
    await tx.insert(auditLog).values({
      actorUserId: actor.userId,
      actorLabel: actor.label,
      action: 'session:delete',
      details: { sessionId, title: prev.title, slug: prev.slug, questions: n },
    });
  });

  // Anyone still on the session page sees it as closed; screens refresh.
  await broadcastSession(ctx, { ...prev, status: 'closed' }, slug);
  await pushScreen(ctx, prev.eventId);
  return { ok: true as const, deletedQuestions: n };
}

/**
 * "Switch the active session": opens this session and closes any other open session in
 * the same event, so the single event QR now routes here.
 */
export async function goLive(
  ctx: AppContext,
  sessionId: string,
  actor: Actor,
): Promise<SessionDTO> {
  const [target] = await ctx.db.select().from(sessions).where(eq(sessions.id, sessionId));
  if (!target) throw notFound('Session not found');
  const now = new Date();
  const { closed, opened } = await ctx.db.transaction(async (tx) => {
    const closed = await tx
      .update(sessions)
      .set({ status: 'closed', closedAt: now })
      .where(
        and(
          eq(sessions.eventId, target.eventId),
          eq(sessions.status, 'open'),
          ne(sessions.id, sessionId),
        ),
      )
      .returning();
    const [opened] = await tx
      .update(sessions)
      .set({ status: 'open', openedAt: now, closedAt: null })
      .where(eq(sessions.id, sessionId))
      .returning();
    await tx.insert(auditLog).values({
      actorUserId: actor.userId,
      actorLabel: actor.label,
      action: 'session:go-live',
      sessionId,
      details: { closed: closed.map((c) => c.id) },
    });
    return { closed, opened: opened! };
  });
  const slug = await eventSlugOf(ctx, target.eventId);
  for (const s of closed) await broadcastSession(ctx, s, slug);
  await broadcastSession(ctx, opened, slug);
  await pushScreen(ctx, target.eventId);
  return sessionDTO(opened, slug, ctx.env.PUBLIC_BASE_URL);
}

/** Creates a new secret reader link (old one stops working). Only the hash is stored. */
export async function rotateReaderLink(
  ctx: AppContext,
  sessionId: string,
  actor: Actor,
): Promise<{ url: string }> {
  const token = randomToken(32);
  const [row] = await ctx.db
    .update(sessions)
    .set({ readerTokenHash: sha256(token) })
    .where(eq(sessions.id, sessionId))
    .returning({ id: sessions.id });
  if (!row) throw notFound('Session not found');
  await ctx.db.insert(auditLog).values({
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: 'reader-link:rotate',
    sessionId,
  });
  // The token lives in the URL fragment, so it never reaches server or proxy logs.
  return { url: `${ctx.env.PUBLIC_BASE_URL}/read#${token}` };
}

export async function revokeReaderLink(ctx: AppContext, sessionId: string, actor: Actor) {
  await ctx.db.update(sessions).set({ readerTokenHash: null }).where(eq(sessions.id, sessionId));
  await ctx.db.insert(auditLog).values({
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action: 'reader-link:revoke',
    sessionId,
  });
}

export async function sessionByReaderToken(ctx: AppContext, token: string) {
  if (!token || token.length < 20 || token.length > 200) return null;
  const [s] = await ctx.db
    .select()
    .from(sessions)
    .where(eq(sessions.readerTokenHash, sha256(token)));
  return s ?? null;
}
