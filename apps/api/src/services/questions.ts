import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import {
  analyseText,
  assertTransition,
  canTransition,
  initialStatus,
  PUBLIC_STATUSES,
  rooms,
  type MyQuestionDTO,
  type PublicQuestionDTO,
  type QuestionStatus,
  type StaffQuestionDTO,
  type SubmitQuestionInput,
} from '@askbox/shared';
import { randomUUID } from 'node:crypto';
import {
  auditLog,
  events,
  questions,
  sessions,
  upvotes,
  type EventRow,
  type QuestionRow,
  type SessionRow,
} from '../db/schema';
import type { Db } from '../db/client';
import { anonHash } from '../lib/crypto';
import { badRequest, conflict, forbidden, notFound } from '../lib/errors';
import { broadcastQuestion } from './broadcast';
import type { Actor, AppContext } from './context';
import { myQuestionDTO, publicQuestionDTO, staffQuestionDTO } from './dto';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export async function loadSessionWithEvent(
  db: Db,
  sessionId: string,
): Promise<{ session: SessionRow; event: EventRow } | null> {
  const [row] = await db
    .select({ session: sessions, event: events })
    .from(sessions)
    .innerJoin(events, eq(events.id, sessions.eventId))
    .where(eq(sessions.id, sessionId))
    .limit(1);
  return row ?? null;
}

/** Public endpoints only work for published events. */
export function assertPublicEvent(event: EventRow) {
  if (event.status === 'draft') throw notFound('Event not found');
}

// ---------------------------------------------------------------------------------------
// Audience
// ---------------------------------------------------------------------------------------

export async function submitQuestion(
  ctx: AppContext,
  sessionId: string,
  deviceToken: string,
  input: SubmitQuestionInput,
): Promise<MyQuestionDTO> {
  const found = await loadSessionWithEvent(ctx.db, sessionId);
  if (!found) throw notFound('Session not found');
  const { session, event } = found;
  assertPublicEvent(event);
  if (event.status !== 'live' || session.status !== 'open') {
    throw conflict('Questions are closed for this session.', 'session_closed');
  }

  // Honeypot: pretend it worked, store nothing.
  if (input.website) {
    return {
      id: randomUUID(),
      clientRef: input.clientRef,
      body: input.body,
      status: 'pending',
      createdAt: new Date().toISOString(),
    };
  }

  if (input.body.length > session.maxQuestionLength) {
    throw badRequest(
      `Questions can be at most ${session.maxQuestionLength} characters.`,
      'too_long',
    );
  }
  const displayName = session.allowOptionalName ? input.displayName?.trim() || null : null;

  const filter = await ctx.filters.get();
  const result = analyseText([displayName, input.body].filter(Boolean).join('\n'), filter);
  const status = initialStatus({
    moderationEnabled: session.moderationEnabled,
    flagged: result.flagged,
  });
  const submitterHash = anonHash(event.anonSalt, deviceToken);
  const now = new Date();

  const [inserted] = await ctx.db
    .insert(questions)
    .values({
      sessionId,
      submitterHash,
      clientRef: input.clientRef,
      body: input.body,
      displayName,
      status,
      flags: result.flags,
      flagMatches: result.matches,
      approvedAt: status === 'approved' ? now : null,
    })
    .onConflictDoNothing({ target: [questions.sessionId, questions.clientRef] })
    .returning();

  if (!inserted) {
    // A retry of something we already stored (offline queue). Return the original.
    const [existing] = await ctx.db
      .select()
      .from(questions)
      .where(
        and(
          eq(questions.sessionId, sessionId),
          eq(questions.clientRef, input.clientRef),
          eq(questions.submitterHash, submitterHash),
        ),
      );
    if (!existing) throw conflict('Duplicate submission', 'duplicate');
    return myQuestionDTO(existing);
  }

  await broadcastQuestion(ctx, inserted, null, event.id);
  return myQuestionDTO(inserted);
}

export async function listPublicQuestions(db: Db, sessionId: string): Promise<PublicQuestionDTO[]> {
  const rows = await db
    .select()
    .from(questions)
    .where(
      and(
        eq(questions.sessionId, sessionId),
        inArray(questions.status, [...PUBLIC_STATUSES]),
        isNull(questions.mergedIntoId),
      ),
    )
    .orderBy(asc(questions.createdAt));
  return rows.map(publicQuestionDTO);
}

export async function listMine(
  ctx: AppContext,
  sessionId: string,
  deviceToken: string,
): Promise<{ questions: MyQuestionDTO[]; upvotedIds: string[] }> {
  const found = await loadSessionWithEvent(ctx.db, sessionId);
  if (!found) throw notFound('Session not found');
  assertPublicEvent(found.event);
  const hash = anonHash(found.event.anonSalt, deviceToken);

  const mine = await ctx.db
    .select()
    .from(questions)
    .where(and(eq(questions.sessionId, sessionId), eq(questions.submitterHash, hash)))
    .orderBy(asc(questions.createdAt));

  // A merged question takes the status of the question it was merged into.
  const targetIds = [...new Set(mine.map((q) => q.mergedIntoId).filter((x): x is string => !!x))];
  const targets = targetIds.length
    ? await ctx.db
        .select({ id: questions.id, status: questions.status })
        .from(questions)
        .where(inArray(questions.id, targetIds))
    : [];
  const statusOf = new Map(targets.map((t) => [t.id, t.status]));

  const voted = await ctx.db
    .select({ id: upvotes.questionId })
    .from(upvotes)
    .innerJoin(questions, eq(questions.id, upvotes.questionId))
    .where(and(eq(questions.sessionId, sessionId), eq(upvotes.voterHash, hash)));

  return {
    questions: mine.map((q) =>
      myQuestionDTO(q, q.mergedIntoId ? (statusOf.get(q.mergedIntoId) ?? q.status) : q.status),
    ),
    upvotedIds: voted.map((v) => v.id),
  };
}

export async function setUpvote(
  ctx: AppContext,
  questionId: string,
  deviceToken: string,
  upvoted: boolean,
): Promise<{ upvoted: boolean; upvoteCount: number }> {
  const [row] = await ctx.db
    .select({ q: questions, s: sessions, e: events })
    .from(questions)
    .innerJoin(sessions, eq(sessions.id, questions.sessionId))
    .innerJoin(events, eq(events.id, sessions.eventId))
    .where(eq(questions.id, questionId));
  if (
    !row ||
    row.e.status === 'draft' ||
    row.q.mergedIntoId ||
    !PUBLIC_STATUSES.includes(row.q.status)
  ) {
    throw notFound('Question not found');
  }
  if (!row.s.upvotesEnabled)
    throw conflict('Upvotes are turned off for this session.', 'upvotes_off');
  if (row.e.status !== 'live') throw conflict('This event has ended.', 'event_closed');

  const voterHash = anonHash(row.e.anonSalt, deviceToken);
  const count = await ctx.db.transaction(async (tx) => {
    if (upvoted) {
      const ins = await tx
        .insert(upvotes)
        .values({ questionId, voterHash })
        .onConflictDoNothing()
        .returning({ id: upvotes.questionId });
      if (ins.length) {
        const [u] = await tx
          .update(questions)
          .set({ upvoteCount: sql`${questions.upvoteCount} + 1` })
          .where(eq(questions.id, questionId))
          .returning({ c: questions.upvoteCount });
        return u!.c;
      }
    } else {
      const del = await tx
        .delete(upvotes)
        .where(and(eq(upvotes.questionId, questionId), eq(upvotes.voterHash, voterHash)))
        .returning({ id: upvotes.questionId });
      if (del.length) {
        const [u] = await tx
          .update(questions)
          .set({ upvoteCount: sql`greatest(${questions.upvoteCount} - 1, 0)` })
          .where(eq(questions.id, questionId))
          .returning({ c: questions.upvoteCount });
        return u!.c;
      }
    }
    return null; // No change (idempotent repeat).
  });

  if (count === null) return { upvoted, upvoteCount: row.q.upvoteCount };
  ctx.rt.scheduleVotes(questionId, [
    rooms.sessionPublic(row.q.sessionId),
    rooms.sessionStaff(row.q.sessionId),
  ]);
  return { upvoted, upvoteCount: count };
}

// ---------------------------------------------------------------------------------------
// Staff / reader
// ---------------------------------------------------------------------------------------

export async function listStaffQuestions(db: Db, sessionId: string): Promise<StaffQuestionDTO[]> {
  const rows = await db
    .select()
    .from(questions)
    .where(and(eq(questions.sessionId, sessionId), isNull(questions.mergedIntoId)))
    .orderBy(asc(questions.createdAt));
  return rows.map(staffQuestionDTO);
}

interface Changed {
  row: QuestionRow;
  prev: Pick<QuestionRow, 'status' | 'mergedIntoId'> | null;
}

async function lockQuestion(tx: Tx, id: string, expectSessionId?: string) {
  const [q] = await tx.select().from(questions).where(eq(questions.id, id)).for('update');
  if (!q || q.mergedIntoId) throw notFound('Question not found');
  if (expectSessionId && q.sessionId !== expectSessionId) throw forbidden();
  const [s] = await tx
    .select({ eventId: sessions.eventId })
    .from(sessions)
    .where(eq(sessions.id, q.sessionId));
  return { q, eventId: s!.eventId };
}

function audit(
  tx: Tx,
  actor: Actor,
  action: string,
  q: Pick<QuestionRow, 'id' | 'sessionId'>,
  details: Record<string, unknown> = {},
) {
  return tx.insert(auditLog).values({
    actorUserId: actor.userId,
    actorLabel: actor.label,
    action,
    sessionId: q.sessionId,
    questionId: q.id,
    details,
  });
}

async function applyStatus(
  tx: Tx,
  q: QuestionRow,
  to: QuestionStatus,
  actor: Actor,
): Promise<Changed[]> {
  assertTransition(q.status, to);
  const now = new Date();
  const changed: Changed[] = [];

  if (to === 'answering') {
    // Only one question is read aloud at a time; the previous one counts as answered.
    const others = await tx
      .update(questions)
      .set({ status: 'answered', answeredAt: now })
      .where(
        and(
          eq(questions.sessionId, q.sessionId),
          eq(questions.status, 'answering'),
          ne(questions.id, q.id),
        ),
      )
      .returning();
    for (const o of others) {
      changed.push({ row: o, prev: { status: 'answering', mergedIntoId: o.mergedIntoId } });
      await audit(tx, actor, 'status:answered', o, { from: 'answering', auto: true });
    }
  }

  const patch: Partial<typeof questions.$inferInsert> = { status: to };
  if (to === 'approved') {
    if (!q.approvedAt) patch.approvedAt = now;
    if (q.status === 'answering') patch.skippedAt = now;
    if (q.status === 'answered') patch.answeredAt = null;
  } else if (to === 'answering') {
    patch.answeringAt = now;
    patch.skippedAt = null;
  } else if (to === 'answered') {
    patch.answeredAt = now;
    if (!q.approvedAt) patch.approvedAt = now;
  }

  const [row] = await tx.update(questions).set(patch).where(eq(questions.id, q.id)).returning();
  await audit(tx, actor, `status:${to}`, q, { from: q.status });
  changed.push({ row: row!, prev: q });
  return changed;
}

async function publish(ctx: AppContext, eventId: string, changed: Changed[]) {
  for (const c of changed) await broadcastQuestion(ctx, c.row, c.prev, eventId);
}

export async function changeStatus(
  ctx: AppContext,
  questionId: string,
  to: QuestionStatus,
  actor: Actor,
  expectSessionId?: string,
): Promise<StaffQuestionDTO> {
  const { changed, eventId } = await ctx.db.transaction(async (tx) => {
    const { q, eventId } = await lockQuestion(tx, questionId, expectSessionId);
    return { changed: await applyStatus(tx, q, to, actor), eventId };
  });
  await publish(ctx, eventId, changed);
  return staffQuestionDTO(changed[changed.length - 1]!.row);
}

/** Reader "Skip": put the question back in the queue, after the not-yet-skipped ones. */
export async function skipQuestion(
  ctx: AppContext,
  questionId: string,
  actor: Actor,
  expectSessionId?: string,
): Promise<StaffQuestionDTO> {
  const { changed, eventId } = await ctx.db.transaction(async (tx) => {
    const { q, eventId } = await lockQuestion(tx, questionId, expectSessionId);
    if (q.status === 'answering')
      return { changed: await applyStatus(tx, q, 'approved', actor), eventId };
    if (q.status !== 'approved') throw conflict('Only queued questions can be skipped.');
    const [row] = await tx
      .update(questions)
      .set({ skippedAt: new Date() })
      .where(eq(questions.id, q.id))
      .returning();
    await audit(tx, actor, 'skip', q);
    return { changed: [{ row: row!, prev: q }], eventId };
  });
  await publish(ctx, eventId, changed);
  return staffQuestionDTO(changed[changed.length - 1]!.row);
}

export async function editQuestion(
  ctx: AppContext,
  questionId: string,
  editedBody: string | null,
  actor: Actor,
): Promise<StaffQuestionDTO> {
  const { changed, eventId } = await ctx.db.transaction(async (tx) => {
    const { q, eventId } = await lockQuestion(tx, questionId);
    const next = editedBody === null || editedBody === q.body ? null : editedBody;
    const [row] = await tx
      .update(questions)
      .set({ editedBody: next })
      .where(eq(questions.id, q.id))
      .returning();
    await audit(tx, actor, next === null ? 'edit:revert' : 'edit', q, {
      before: q.editedBody ?? q.body,
      after: next ?? q.body,
    });
    return { changed: [{ row: row!, prev: q }], eventId };
  });
  await publish(ctx, eventId, changed);
  return staffQuestionDTO(changed[0]!.row);
}

export async function pinQuestion(
  ctx: AppContext,
  questionId: string,
  pinned: boolean,
  actor: Actor,
): Promise<StaffQuestionDTO> {
  const { changed, eventId } = await ctx.db.transaction(async (tx) => {
    const { q, eventId } = await lockQuestion(tx, questionId);
    const [row] = await tx
      .update(questions)
      .set({ pinned })
      .where(eq(questions.id, q.id))
      .returning();
    await audit(tx, actor, pinned ? 'pin' : 'unpin', q);
    return { changed: [{ row: row!, prev: q }], eventId };
  });
  await publish(ctx, eventId, changed);
  return staffQuestionDTO(changed[0]!.row);
}

/**
 * Merges a duplicate (`sourceId`) into `targetId`. Upvotes are combined (one per device),
 * the source disappears from all lists and its asker sees the target's status.
 */
export async function mergeQuestion(
  ctx: AppContext,
  sourceId: string,
  targetId: string,
  actor: Actor,
): Promise<StaffQuestionDTO> {
  if (sourceId === targetId) throw badRequest('Cannot merge a question into itself.');
  const { changed, eventId } = await ctx.db.transaction(async (tx) => {
    const { q: source, eventId } = await lockQuestion(tx, sourceId);
    const { q: target } = await lockQuestion(tx, targetId);
    if (source.sessionId !== target.sessionId)
      throw badRequest('Questions are in different sessions.');
    if (source.status === 'answering') throw conflict('This question is being answered right now.');
    if (target.status === 'rejected') throw conflict('Cannot merge into a rejected question.');

    await tx.execute(sql`
      insert into ${upvotes} (question_id, voter_hash, created_at)
      select ${target.id}, voter_hash, created_at from ${upvotes} where question_id = ${source.id}
      on conflict do nothing`);
    await tx.delete(upvotes).where(eq(upvotes.questionId, source.id));
    // Anything previously merged into the source now points at the target.
    await tx
      .update(questions)
      .set({ mergedIntoId: target.id })
      .where(eq(questions.mergedIntoId, source.id));
    const [src] = await tx
      .update(questions)
      .set({ mergedIntoId: target.id, status: 'rejected', pinned: false, upvoteCount: 0 })
      .where(eq(questions.id, source.id))
      .returning();
    const [tgt] = await tx
      .update(questions)
      .set({
        upvoteCount: sql`(select count(*)::int from ${upvotes} where question_id = ${target.id})`,
        pinned: target.pinned || source.pinned,
      })
      .where(eq(questions.id, target.id))
      .returning();
    await audit(tx, actor, 'merge', source, { into: target.id });
    return {
      changed: [
        { row: src!, prev: source },
        { row: tgt!, prev: target },
      ],
      eventId,
    };
  });
  // Staff clients drop merged questions on upsert when mergedIntoId is set.
  await publish(ctx, eventId, changed);
  return staffQuestionDTO(changed[1]!.row);
}

export async function bulkStatus(
  ctx: AppContext,
  sessionId: string,
  ids: string[],
  to: 'approved' | 'rejected',
  actor: Actor,
): Promise<{ updated: number; skipped: number }> {
  const result = await ctx.db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(questions)
      .where(
        and(
          eq(questions.sessionId, sessionId),
          inArray(questions.id, ids),
          isNull(questions.mergedIntoId),
        ),
      )
      .for('update');
    const changed: Changed[] = [];
    for (const q of rows) {
      if (canTransition(q.status, to)) changed.push(...(await applyStatus(tx, q, to, actor)));
    }
    const [s] = await tx
      .select({ eventId: sessions.eventId })
      .from(sessions)
      .where(eq(sessions.id, sessionId));
    return { changed, eventId: s?.eventId };
  });
  if (result.eventId) await publish(ctx, result.eventId, result.changed);
  return { updated: result.changed.length, skipped: ids.length - result.changed.length };
}
